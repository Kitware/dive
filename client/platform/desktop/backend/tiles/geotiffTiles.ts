/**
 * Serve large image (GeoTIFF) tiles using geotiff.js.
 * Compatible with LargeImageAnnotator's getTiles/getTileURL expectations.
 *
 * Inspired by https://github.com/rowanwins/geotiff-server:
 * - Uses image-space (pixel) window for readRasters, not bbox.
 * - Normalizes 16-bit/float data to 0-255 by clamping (no per-dataset min/max stretch).
 * - Handles single-band (grayscale) by replicating to R=G=B.
 * - Converts YCbCr (common in JPEG-compressed imagery) to RGB.
 *
 * Geospatial metadata in the file is not used for tiling.
 */

import fs from 'fs-extra';
import { fromArrayBuffer, fromFile } from 'geotiff';
import type { Settings } from 'platform/desktop/constants';
import { getLargeImagePath } from '../native/common';
import { normalizeToU8, encodePngRgba } from '../media/displayProcessing';

const TILE_SIZE = 256;
/** TIFF PhotometricInterpretation value for YCbCr. */
const PHOTOMETRIC_YCBCR = 6;

export interface TileRange {
  level: number;
  maxX: number;
  maxY: number;
}

export interface TilesMetadata {
  sizeX: number;
  sizeY: number;
  sourceSizeX?: number;
  sourceSizeY?: number;
  tileWidth: number;
  tileHeight: number;
  levels: number;
  sourceLevels?: number;
  preconversionRequired?: boolean;
  error?: string;
  /** Valid tile indices per level: for each level, x in [0, maxX], y in [0, maxY]. */
  tileRanges: TileRange[];
}

/**
 * Compute valid tile index ranges from image dimensions and level count.
 * Uses geoJS convention: level 0 = overview (scale 2^maxLevel), level maxLevel = full res (scale 1).
 * At geoJS level L, scale = 2^(maxLevel - L); valid x in [0, maxX], y in [0, maxY].
 */
export function getValidTileRanges(
  sizeX: number,
  sizeY: number,
  levels: number,
): TileRange[] {
  const ranges: TileRange[] = [];
  const maxLevel = Math.max(0, levels);
  for (let level = 0; level <= maxLevel; level += 1) {
    const scale = 2 ** (maxLevel - level);
    const maxX = Math.max(0, Math.ceil(sizeX / (TILE_SIZE * scale)) - 1);
    const maxY = Math.max(0, Math.ceil(sizeY / (TILE_SIZE * scale)) - 1);
    ranges.push({ level, maxX, maxY });
  }
  return ranges;
}

const LOG_PREFIX = '[tiles]';
const MAX_TILE_CACHE_ENTRIES = 256;
const TIFF_STAT_REFRESH_MS = 1000;
const DEFAULT_MAX_IN_MEMORY_TIFF_MB = 5120;
const PATH_CACHE_TTL_MS = 5000;
/** Tiles built by averaging finer ones, kept as raw RGBA (256 KB each) for the next level up. */
const MAX_REDUCED_TILES = 64;
/** Most a single read shrinks the last overview by, which bounds one read to 1024x1024 pixels. */
const MAX_DIRECT_REDUCTION = 4;
type RasterArray = Uint8Array | Uint16Array | Float32Array | Float64Array;

interface GeoTiffReadableImage {
  getWidth(): number;
  getHeight(): number;
  getSamplesPerPixel(): number;
  readRasters(options: Record<string, unknown>): Promise<unknown>;
  readRGB(options: Record<string, unknown>): Promise<unknown>;
  fileDirectory: { getValue(tag: string): unknown };
}

interface GeoTiffReadable {
  getImage(index: number): Promise<GeoTiffReadableImage>;
  getImageCount?: () => Promise<number> | number;
}

interface TiffImageSource {
  index: number;
  image: GeoTiffReadableImage;
  width: number;
  height: number;
  overviewLevel: number;
  scaleX: number;
  scaleY: number;
  scale: number;
}

interface RawTiffImageEntry {
  index: number;
  image: GeoTiffReadableImage;
  width: number;
  height: number;
}

interface TileWindow {
  levelClamped: number;
  scale: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  outputWidth: number;
  outputHeight: number;
}

interface TilePixels {
  rgba: Uint8Array;
  width: number;
  height: number;
}

interface TiffContext {
  path: string;
  size: number;
  mtimeMs: number;
  inMemory: boolean;
  tiff: unknown;
  image: GeoTiffReadableImage;
  imageSources: TiffImageSource[];
  width: number;
  height: number;
  /** Same as geoJS pixelCoordinateParams: the image fits in one tile at level 0. */
  maxLevel: number;
  /** Tiles coarser than the file's last overview, built from finer tiles. */
  reducedTiles: Map<string, Promise<TilePixels | null>>;
  preconversionRequired: boolean;
  preconversionError: string | null;
}

let tiffContext: TiffContext | null = null;
let tiffContextPromise: Promise<TiffContext> | null = null;
let tiffContextPromisePath: string | null = null;
let tiffContextStatCheckedAtMs = 0;
const datasetPathCache = new Map<string, { path: string | null; expiresAtMs: number }>();
const datasetPathPromiseCache = new Map<string, Promise<string | null>>();

const tilePngCache = new Map<string, Buffer>();

function touchTileCacheEntry(key: string, value: Buffer): void {
  if (tilePngCache.has(key)) {
    tilePngCache.delete(key);
  }
  tilePngCache.set(key, value);
  if (tilePngCache.size > MAX_TILE_CACHE_ENTRIES) {
    const oldestKey = tilePngCache.keys().next().value as string | undefined;
    if (oldestKey) {
      tilePngCache.delete(oldestKey);
    }
  }
}

function getTileCacheKey(path: string, level: number, x: number, y: number): string {
  return `${path}::${level}/${x}/${y}`;
}

function resetTileCacheForPath(path: string): void {
  const prefix = `${path}::`;
  const keys = Array.from(tilePngCache.keys());
  keys.forEach((key) => {
    if (key.startsWith(prefix)) {
      tilePngCache.delete(key);
    }
  });
}

function getCachedDatasetPath(datasetId: string): string | null | undefined {
  const now = Date.now();
  const hit = datasetPathCache.get(datasetId);
  if (!hit) return undefined;
  if (hit.expiresAtMs <= now) {
    datasetPathCache.delete(datasetId);
    return undefined;
  }
  return hit.path;
}

function setCachedDatasetPath(datasetId: string, path: string | null): void {
  datasetPathCache.set(datasetId, {
    path,
    expiresAtMs: Date.now() + PATH_CACHE_TTL_MS,
  });
}

function getMaxInMemoryTiffBytes(): number {
  const raw = process.env.MAX_IN_MEMORY_TIFF_MB;
  if (!raw || raw.trim() === '') {
    return DEFAULT_MAX_IN_MEMORY_TIFF_MB * 1024 * 1024;
  }
  const mb = Number(raw);
  if (!Number.isFinite(mb) || mb <= 0) {
    return 0;
  }
  return Math.floor(mb * 1024 * 1024);
}

function shouldLoadTiffInMemory(sizeBytes: number): boolean {
  if (process.env.TILES_FORCE_FILE_BACKED?.trim() === '1') {
    return false;
  }
  if (process.env.TILES_FORCE_IN_MEMORY?.trim() === '1') {
    return true;
  }
  return sizeBytes <= getMaxInMemoryTiffBytes();
}

async function loadTiffContext(path: string): Promise<TiffContext> {
  const stat = await fs.stat(path);
  const inMemory = shouldLoadTiffInMemory(stat.size);
  const tiff = inMemory
    ? await fs.readFile(path).then((buffer) => {
      const arrayBuffer = buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      );
      return fromArrayBuffer(arrayBuffer);
    })
    // File-backed mode fetches bytes lazily and keeps process memory lower.
    : await fromFile(path);
  const tiffReadable = tiff as unknown as GeoTiffReadable;
  const imageCountRaw = tiffReadable.getImageCount ? await tiffReadable.getImageCount() : 1;
  const imageCount = Number.isFinite(imageCountRaw) ? Math.max(1, Math.floor(Number(imageCountRaw))) : 1;
  const rawImages: RawTiffImageEntry[] = [];
  for (let i = 0; i < imageCount; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const image = await tiffReadable.getImage(i);
    rawImages.push({
      index: i,
      image,
      width: image.getWidth(),
      height: image.getHeight(),
    });
  }
  // Use the largest IFD as full resolution; overviews are typically smaller.
  let fullRes = rawImages[0];
  for (let i = 1; i < rawImages.length; i += 1) {
    const candidate = rawImages[i];
    if ((candidate.width * candidate.height) > (fullRes.width * fullRes.height)) {
      fullRes = candidate;
    }
  }
  const { width, height } = fullRes;
  // The viewer derives its levels from the image size alone, so the file's own overview
  // count must not change this: a different number draws tiles at the wrong scale.
  const maxLevel = Math.max(0, Math.ceil(Math.log2(Math.max(width / TILE_SIZE, height / TILE_SIZE))));
  const imageSources = buildAlignedImageSources(rawImages, fullRes);
  const maxAvailableScale = imageSources.length > 0
    ? imageSources[imageSources.length - 1].scale
    : 1;
  const overviewCount = imageSources.reduce((count, source) => (
    source.scale > 1 ? count + 1 : count
  ), 0);
  const availableMaxLevel = Math.max(0, Math.floor(Math.log2(Math.max(1, maxAvailableScale))));
  const preconversionRequired = maxLevel > 0 && availableMaxLevel === 0;
  const preconversionError = preconversionRequired
    ? `Detected ${overviewCount} internal overview levels (need at least 1).  Need to use GDAL to pre-convert the image to a tiled pyramidal COG.`
    : null;
  return {
    path,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    inMemory,
    tiff,
    image: fullRes.image,
    imageSources,
    width,
    height,
    maxLevel,
    reducedTiles: new Map(),
    preconversionRequired,
    preconversionError,
  };
}

function buildAlignedImageSources(rawImages: RawTiffImageEntry[], fullRes: RawTiffImageEntry): TiffImageSource[] {
  /**
   * Select an IFD pyramid that behaves predictably for tile rendering:
   * 1) keep only dimensions/samples compatible with full resolution,
   * 2) snap each source to the nearest power-of-two overview level,
   * 3) keep the best candidate per level and always keep full-res fallback.
   *
   * This avoids stitching seams from non-pyramidal sidecar IFDs while still
   * making use of valid internal overviews when present.
   */
  const fullResSamples = fullRes.image.getSamplesPerPixel();
  const aligned = rawImages.filter((entry) => {
    if (entry.width <= 0 || entry.height <= 0) return false;
    if (entry.width > fullRes.width || entry.height > fullRes.height) return false;
    if (entry.image.getSamplesPerPixel() !== fullResSamples) return false;
    const scaleX = fullRes.width / entry.width;
    const scaleY = fullRes.height / entry.height;
    const aspectDelta = Math.abs(scaleX - scaleY) / Math.max(scaleX, scaleY, 1);
    return aspectDelta <= 0.03;
  });
  // Always include full-res source as a safe fallback.
  const withFallback = aligned.some((entry) => entry.index === fullRes.index)
    ? aligned
    : [...aligned, fullRes];
  const byOverviewLevel = new Map<number, TiffImageSource>();
  withFallback.forEach((entry) => {
    const rawScaleX = Math.max(1, fullRes.width / Math.max(1, entry.width));
    const rawScaleY = Math.max(1, fullRes.height / Math.max(1, entry.height));
    const rawScale = Math.max(rawScaleX, rawScaleY);
    const overviewLevel = Math.max(0, Math.round(Math.log2(rawScale)));
    const expectedScale = 2 ** overviewLevel;
    const scaleError = Math.max(
      Math.abs(rawScaleX - expectedScale) / expectedScale,
      Math.abs(rawScaleY - expectedScale) / expectedScale,
    );
    // Keep only pyramid-like levels; odd non-pyramid IFDs can cause visible tile seams.
    if (entry.index !== fullRes.index && scaleError > 0.12) {
      return;
    }
    const candidate: TiffImageSource = {
      index: entry.index,
      image: entry.image,
      width: entry.width,
      height: entry.height,
      overviewLevel,
      scaleX: rawScaleX,
      scaleY: rawScaleY,
      scale: expectedScale,
    };
    const existing = byOverviewLevel.get(overviewLevel);
    if (!existing) {
      byOverviewLevel.set(overviewLevel, candidate);
      return;
    }
    const existingError = Math.max(
      Math.abs(existing.scaleX - expectedScale) / expectedScale,
      Math.abs(existing.scaleY - expectedScale) / expectedScale,
    );
    // Prefer the source whose dimensions are closer to the expected pyramid level.
    if (scaleError < existingError) {
      byOverviewLevel.set(overviewLevel, candidate);
    }
  });
  if (!byOverviewLevel.has(0)) {
    byOverviewLevel.set(0, {
      index: fullRes.index,
      image: fullRes.image,
      width: fullRes.width,
      height: fullRes.height,
      overviewLevel: 0,
      scaleX: 1,
      scaleY: 1,
      scale: 1,
    });
  }
  return Array.from(byOverviewLevel.values()).sort((a, b) => a.overviewLevel - b.overviewLevel);
}

function pickImageSourceForScale(imageSources: TiffImageSource[], requestedScale: number): TiffImageSource {
  if (process.env.TILES_DISABLE_OVERVIEW_SELECTION?.trim() === '1') {
    return imageSources[0];
  }
  const target = Math.max(1, requestedScale);
  const targetOverviewLevel = Math.max(0, Math.round(Math.log2(target)));
  const exact = imageSources.find((source) => source.overviewLevel === targetOverviewLevel);
  if (exact) {
    return exact;
  }
  // Prefer finer-than-requested sources (avoid upscaling when no exact level exists).
  let best = imageSources[0];
  let bestLevel = -1;
  for (let i = 0; i < imageSources.length; i += 1) {
    const source = imageSources[i];
    if (source.overviewLevel <= targetOverviewLevel && source.overviewLevel > bestLevel) {
      best = source;
      bestLevel = source.overviewLevel;
    }
  }
  if (bestLevel >= 0) {
    return best;
  }
  // Fallback: no finer level exists, use the nearest coarser one.
  for (let i = 0; i < imageSources.length; i += 1) {
    const source = imageSources[i];
    if (source.overviewLevel > targetOverviewLevel) {
      return source;
    }
  }
  return imageSources[imageSources.length - 1];
}

async function getCachedTiffContext(path: string): Promise<TiffContext> {
  /**
   * Cache policy:
   * - Return hot context quickly within a short stat refresh interval.
   * - Re-stat and reuse context when file size/mtime match.
   * - Coalesce concurrent reloads through a single in-flight promise per path.
   */
  const now = Date.now();
  if (
    tiffContext
    && tiffContext.path === path
    && now - tiffContextStatCheckedAtMs < TIFF_STAT_REFRESH_MS
  ) {
    return tiffContext;
  }
  const stat = await fs.stat(path);
  tiffContextStatCheckedAtMs = now;
  const cacheValid = tiffContext
    && tiffContext.path === path
    && tiffContext.size === stat.size
    && tiffContext.mtimeMs === stat.mtimeMs;

  if (cacheValid && tiffContext) {
    return tiffContext;
  }

  if (!tiffContextPromise || tiffContextPromisePath !== path) {
    tiffContextPromisePath = path;
    tiffContextPromise = loadTiffContext(path).then((ctx) => {
      const pathChanged = tiffContext && tiffContext.path !== ctx.path;
      const fileChanged = tiffContext
        && tiffContext.path === ctx.path
        && (tiffContext.size !== ctx.size || tiffContext.mtimeMs !== ctx.mtimeMs);
      if (pathChanged || fileChanged) {
        resetTileCacheForPath(ctx.path);
      }
      tiffContext = ctx;
      return ctx;
    }).finally(() => {
      if (tiffContextPromisePath === path) {
        tiffContextPromise = null;
        tiffContextPromisePath = null;
      }
    });
  }

  return tiffContextPromise;
}

function isYCbCr(image: GeoTiffReadableImage): boolean {
  return image.fileDirectory.getValue('PhotometricInterpretation') === PHOTOMETRIC_YCBCR;
}

function clampToByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function createOpaqueRgba(pixelCount: number): Uint8Array {
  const rgba = new Uint8Array(pixelCount * 4);
  for (let i = 3; i < rgba.length; i += 4) {
    rgba[i] = 255;
  }
  return rgba;
}

function computeTileWindow(
  width: number,
  height: number,
  maxLevel: number,
  level: number,
  x: number,
  y: number,
): TileWindow | null {
  const levelClamped = Math.max(0, Math.min(level, maxLevel));
  const scale = 2 ** (maxLevel - levelClamped);
  const left = Math.min(x * TILE_SIZE * scale, width);
  const top = Math.min(y * TILE_SIZE * scale, height);
  const right = Math.min((x + 1) * TILE_SIZE * scale, width);
  const bottom = Math.min((y + 1) * TILE_SIZE * scale, height);
  if (left >= right || top >= bottom) return null;
  return {
    levelClamped,
    scale,
    left,
    top,
    right,
    bottom,
    outputWidth: Math.max(1, Math.min(TILE_SIZE, Math.ceil((right - left) / scale))),
    outputHeight: Math.max(1, Math.min(TILE_SIZE, Math.ceil((bottom - top) / scale))),
  };
}

function computeSourceWindow(
  source: TiffImageSource,
  tileWindow: TileWindow,
): [number, number, number, number] {
  const sourceLeft = Math.min(source.width, Math.max(0, Math.floor(tileWindow.left / source.scaleX)));
  const sourceTop = Math.min(source.height, Math.max(0, Math.floor(tileWindow.top / source.scaleY)));
  const sourceRight = Math.min(
    source.width,
    Math.max(sourceLeft + 1, Math.ceil(tileWindow.right / source.scaleX)),
  );
  const sourceBottom = Math.min(
    source.height,
    Math.max(sourceTop + 1, Math.ceil(tileWindow.bottom / source.scaleY)),
  );
  return [sourceLeft, sourceTop, sourceRight, sourceBottom];
}

/** If set (e.g. DEBUG_TILE_PATH=/path/to/lake.tiff), use this path for all tile requests (for debugging). */
function getEffectiveTiffPath(
  settings: Settings,
  datasetId: string,
): Promise<string | null> {
  const debugPath = process.env.DEBUG_TILE_PATH?.trim();
  if (debugPath) {
    return fs.pathExists(debugPath).then((exists) => {
      if (exists) {
        return debugPath;
      }
      return null;
    });
  }
  const cachedPath = getCachedDatasetPath(datasetId);
  if (cachedPath !== undefined) {
    return Promise.resolve(cachedPath);
  }
  const inFlight = datasetPathPromiseCache.get(datasetId);
  if (inFlight) {
    return inFlight;
  }
  const lookupPromise = getLargeImagePath(settings, datasetId)
    .then((path) => {
      setCachedDatasetPath(datasetId, path);
      return path;
    })
    .finally(() => {
      datasetPathPromiseCache.delete(datasetId);
    });
  datasetPathPromiseCache.set(datasetId, lookupPromise);
  return lookupPromise;
}

/**
 * Get tile metadata for a large-image dataset (compatible with Girder large_image response).
 * Returns null if the file is missing or invalid (e.g. LZW decode issues).
 */
export async function getTilesMetadata(
  settings: Settings,
  datasetId: string,
): Promise<TilesMetadata | null> {
  const tiffPath = await getEffectiveTiffPath(settings, datasetId);
  if (!tiffPath) {
    console.warn(`${LOG_PREFIX} getTilesMetadata: no large-image path for dataset "${datasetId}" (not large-image or missing originalLargeImageFile in meta)`);
    return null;
  }
  try {
    const ctx = await getCachedTiffContext(tiffPath);
    const {
      width,
      height,
      maxLevel,
      preconversionRequired,
      preconversionError,
    } = ctx;
    const levelCount = maxLevel + 1;
    // geoJS pixelCoordinateParams uses maxLevel = ceil(log2(max(w/256, h/256))); level 0 = overview, maxLevel = full res.
    const tileRanges = getValidTileRanges(width, height, maxLevel);
    return {
      sizeX: width,
      sizeY: height,
      sourceSizeX: width,
      sourceSizeY: height,
      tileWidth: TILE_SIZE,
      tileHeight: TILE_SIZE,
      levels: levelCount,
      sourceLevels: levelCount,
      preconversionRequired,
      error: preconversionError ?? undefined,
      tileRanges,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      console.warn(`${LOG_PREFIX} getTilesMetadata: file does not exist for dataset "${datasetId}": ${tiffPath}`);
      return null;
    }
    console.error(`${LOG_PREFIX} getTilesMetadata: failed to read/parse GeoTIFF for dataset "${datasetId}" (${tiffPath}):`, err);
    return null;
  }
}

/** Read one tile from the overview that matches its scale. */
async function readTilePixels(ctx: TiffContext, tileWindow: TileWindow): Promise<TilePixels> {
  // Read window is in image-space pixels. We then remap the same window to the
  // selected overview IFD so geotiff.js can resample to the requested tile size.
  const source = pickImageSourceForScale(ctx.imageSources, tileWindow.scale);
  const sourceWindow = computeSourceWindow(source, tileWindow);
  const sourceImage = source.image;
  const opts = {
    window: sourceWindow,
    width: tileWindow.outputWidth,
    height: tileWindow.outputHeight,
    resampleMethod: 'bilinear' as const,
  };
  const expectedPixels = tileWindow.outputWidth * tileWindow.outputHeight;
  const sampledRgba = createOpaqueRgba(expectedPixels);

  const sampleCount = sourceImage.getSamplesPerPixel();
  try {
    if (sampleCount >= 3 && isYCbCr(sourceImage)) {
      // readRasters returns the stored Y/Cb/Cr samples; only readRGB converts them.
      const rgb = await sourceImage.readRGB({ ...opts, interleave: true }) as RasterArray;
      normalizeInterleavedRgbToRgba(rgb, sampledRgba, expectedPixels);
    } else if (sampleCount >= 3) {
      const rgbInterleaved = await sourceImage.readRasters({
        ...opts,
        samples: [0, 1, 2],
        interleave: true,
      } as Record<string, unknown>) as RasterArray;
      normalizeInterleavedRgbToRgba(rgbInterleaved, sampledRgba, expectedPixels);
    } else {
      const rasters = await sourceImage.readRasters({
        ...opts,
        samples: [0],
        interleave: false,
      } as Record<string, unknown>) as RasterArray[];
      const gray = (rasters[0] ?? new Uint8Array(0)) as RasterArray;
      normalizeGrayToRgba(gray, sampledRgba, expectedPixels);
    }
  } catch (readErr) {
    if (process.env.DEBUG_TILE_PATH) {
      console.warn(`${LOG_PREFIX} getTilePng: readRasters failed, trying readRGB:`, readErr);
    }
    try {
      const rgb = await sourceImage.readRGB(opts as Record<string, unknown>);
      fillRgbaFromReadRgbResult(rgb, sampledRgba, expectedPixels);
    } catch {
      throw readErr;
    }
  }
  return { rgba: sampledRgba, width: tileWindow.outputWidth, height: tileWindow.outputHeight };
}

/** Shrink by a whole factor, averaging the pixels that land on each output pixel. */
function averageDown(source: TilePixels, factor: number): TilePixels {
  const width = Math.ceil(source.width / factor);
  const height = Math.ceil(source.height / factor);
  const sums = new Uint32Array(width * height * 4);
  const counts = new Uint32Array(width * height);
  for (let row = 0; row < source.height; row += 1) {
    for (let col = 0; col < source.width; col += 1) {
      const pixel = Math.floor(row / factor) * width + Math.floor(col / factor);
      const from = (row * source.width + col) * 4;
      for (let band = 0; band < 4; band += 1) {
        sums[pixel * 4 + band] += source.rgba[from + band];
      }
      counts[pixel] += 1;
    }
  }
  const rgba = new Uint8Array(sums.length);
  for (let i = 0; i < sums.length; i += 1) {
    rgba[i] = Math.round(sums[i] / counts[Math.floor(i / 4)]);
  }
  return { rgba, width, height };
}

/** Build a tile from the (up to) four tiles that cover it one level finer. */
async function reduceChildTiles(
  ctx: TiffContext,
  tileWindow: TileWindow,
  x: number,
  y: number,
): Promise<TilePixels> {
  const childScale = tileWindow.scale / 2;
  const width = Math.ceil((tileWindow.right - tileWindow.left) / childScale);
  const height = Math.ceil((tileWindow.bottom - tileWindow.top) / childScale);
  const mosaic = { rgba: new Uint8Array(width * height * 4), width, height };
  // One child at a time: a deep missing pyramid would otherwise hold all of it in memory.
  for (let i = 0; i < 4; i += 1) {
    const childX = i % 2;
    const childY = Math.floor(i / 2);
    // eslint-disable-next-line no-await-in-loop
    const child = await renderTile(
      ctx,
      tileWindow.levelClamped + 1,
      x * 2 + childX,
      y * 2 + childY,
    );
    if (child) {
      for (let row = 0; row < child.height; row += 1) {
        const from = row * child.width * 4;
        const to = ((childY * TILE_SIZE + row) * width + childX * TILE_SIZE) * 4;
        mosaic.rgba.set(child.rgba.subarray(from, from + child.width * 4), to);
      }
    }
    // In-memory reads never leave the microtask queue; let the app handle other events.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setImmediate(resolve); });
  }
  return averageDown(mosaic, 2);
}

/** Build a tile that is coarser than every overview in the file. */
async function reduceTile(
  ctx: TiffContext,
  tileWindow: TileWindow,
  coarsestScale: number,
  x: number,
  y: number,
): Promise<TilePixels> {
  const factor = tileWindow.scale / coarsestScale;
  if (factor > MAX_DIRECT_REDUCTION) {
    return reduceChildTiles(ctx, tileWindow, x, y);
  }
  const pixels = await readTilePixels(ctx, {
    ...tileWindow,
    scale: coarsestScale,
    outputWidth: Math.ceil((tileWindow.right - tileWindow.left) / coarsestScale),
    outputHeight: Math.ceil((tileWindow.bottom - tileWindow.top) / coarsestScale),
  });
  return averageDown(pixels, factor);
}

/** Pixels of one tile, or null when it lies outside the image. */
async function renderTile(
  ctx: TiffContext,
  level: number,
  x: number,
  y: number,
): Promise<TilePixels | null> {
  const tileWindow = computeTileWindow(ctx.width, ctx.height, ctx.maxLevel, level, x, y);
  if (!tileWindow) return null;
  const coarsestScale = ctx.imageSources[ctx.imageSources.length - 1].scale;
  if (tileWindow.scale <= coarsestScale) {
    return readTilePixels(ctx, tileWindow);
  }
  // Share the work between concurrent requests, and between a tile and its parent.
  const { reducedTiles } = ctx;
  const key = `${level}/${x}/${y}`;
  const existing = reducedTiles.get(key);
  if (existing) return existing;
  const reduced = reduceTile(ctx, tileWindow, coarsestScale, x, y);
  reducedTiles.set(key, reduced);
  if (reducedTiles.size > MAX_REDUCED_TILES) {
    reducedTiles.delete(reducedTiles.keys().next().value as string);
  }
  try {
    return await reduced;
  } catch (err) {
    reducedTiles.delete(key);
    throw err;
  }
}

/**
 * Get a single tile as PNG buffer for level, x, y.
 * Returns null on decode errors (e.g. LZW "ran off the end of the buffer" in
 * geotiff.js for truncated or malformed GeoTIFF strips).
 */
export async function getTilePng(
  settings: Settings,
  datasetId: string,
  level: number,
  x: number,
  y: number,
): Promise<Buffer | null> {
  const tiffPath = await getEffectiveTiffPath(settings, datasetId);
  if (!tiffPath) {
    console.warn(`${LOG_PREFIX} getTilePng: no large-image path for dataset "${datasetId}" (level=${level}, x=${x}, y=${y})`);
    return null;
  }
  try {
    const ctx = await getCachedTiffContext(tiffPath);
    const {
      width,
      height,
      maxLevel,
    } = ctx;
    const tileCacheKey = getTileCacheKey(tiffPath, level, x, y);
    const cached = tilePngCache.get(tileCacheKey);
    if (cached) {
      touchTileCacheEntry(tileCacheKey, cached);
      return cached;
    }
    // geoJS uses level 0 = overview (fewest tiles), maxLevel = full res (most tiles).
    // tilesAtZoom(level): scale = 2^(maxLevel - level). Match that here.
    const tileWindow = computeTileWindow(width, height, maxLevel, level, x, y);
    if (!tileWindow) {
      const attemptedScale = 2 ** (maxLevel - Math.max(0, Math.min(level, maxLevel)));
      const attemptedLeft = Math.min(x * TILE_SIZE * attemptedScale, width);
      const attemptedTop = Math.min(y * TILE_SIZE * attemptedScale, height);
      const attemptedRight = Math.min((x + 1) * TILE_SIZE * attemptedScale, width);
      const attemptedBottom = Math.min((y + 1) * TILE_SIZE * attemptedScale, height);
      console.warn(`${LOG_PREFIX} getTilePng: tile window out of bounds for dataset "${datasetId}" level=${level} x=${x} y=${y} (image ${width}x${height}, window [${attemptedLeft},${attemptedTop},${attemptedRight},${attemptedBottom}])`);
      return null;
    }
    const pixels = await renderTile(ctx, level, x, y);
    if (!pixels) return null;
    const rgba = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
    blitRgba(pixels.rgba, pixels.width, pixels.height, rgba, TILE_SIZE, TILE_SIZE);
    const pngBuffer = encodePngRgba(TILE_SIZE, TILE_SIZE, rgba);
    touchTileCacheEntry(tileCacheKey, pngBuffer);
    return pngBuffer;
  } catch (err) {
    // LZW/geotiff decode errors (e.g. "ran off the end of the buffer before
    // finding EOI_CODE") or other tile read failures: treat as missing tile.
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      console.warn(`${LOG_PREFIX} getTilePng: file does not exist for dataset "${datasetId}" (level=${level}, x=${x}, y=${y}): ${tiffPath}`);
      return null;
    }
    console.error(`${LOG_PREFIX} getTilePng: failed to read tile for dataset "${datasetId}" level=${level} x=${x} y=${y} (${tiffPath}):`, err);
    return null;
  }
}

function normalizeInterleavedRgbToRgba(
  raw: Uint8Array | Uint16Array | Float32Array | Float64Array,
  outRgba: Uint8Array,
  pixelCount: number,
): void {
  if (pixelCount <= 0 || raw.length < 3) return;
  const out = outRgba;
  const n = Math.min(pixelCount, Math.floor(raw.length / 3));
  for (let i = 0; i < n; i += 1) {
    const src = i * 3;
    const dst = i * 4;
    const r = Number(raw[src]);
    const g = Number(raw[src + 1] ?? raw[src]);
    const b = Number(raw[src + 2] ?? raw[src]);
    out[dst] = clampToByte(r);
    out[dst + 1] = clampToByte(g);
    out[dst + 2] = clampToByte(b);
  }
}

function normalizeGrayToRgba(
  raw: Uint8Array | Uint16Array | Float32Array | Float64Array,
  outRgba: Uint8Array,
  pixelCount: number,
): void {
  if (pixelCount <= 0 || raw.length === 0) return;
  const out = outRgba;
  const n = Math.min(pixelCount, raw.length);
  if (raw instanceof Uint8Array) {
    for (let i = 0; i < n; i += 1) {
      const dst = i * 4;
      const v = raw[i];
      out[dst] = v;
      out[dst + 1] = v;
      out[dst + 2] = v;
    }
    return;
  }
  normalizeToU8(raw, outRgba, 0, 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const dst = i * 4;
    const v = out[dst];
    out[dst + 1] = v;
    out[dst + 2] = v;
  }
}

function fillRgbaFromReadRgbResult(
  rgb: unknown,
  outRgba: Uint8Array,
  pixelCount: number,
): void {
  const rgbBands = rgb as { [0]?: RasterArray; [1]?: RasterArray; [2]?: RasterArray };
  if (rgb && rgbBands[0] !== undefined && rgbBands[1] !== undefined && rgbBands[2] !== undefined) {
    normalizeToU8(rgbBands[0], outRgba, 0, 4);
    normalizeToU8(rgbBands[1], outRgba, 1, 4);
    normalizeToU8(rgbBands[2], outRgba, 2, 4);
    return;
  }
  const raw = rgb as RasterArray | undefined;
  if (!raw || raw.length === 0) return;
  if (raw.length >= pixelCount * 3) {
    normalizeInterleavedRgbToRgba(raw, outRgba, pixelCount);
  } else {
    normalizeGrayToRgba(raw, outRgba, pixelCount);
  }
}

function blitRgba(
  sourceRgba: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  targetRgba: Uint8Array,
  targetWidth: number,
  targetHeight: number,
): void {
  if (
    sourceWidth <= 0
    || sourceHeight <= 0
    || targetWidth <= 0
    || targetHeight <= 0
  ) {
    return;
  }
  const copyWidth = Math.min(sourceWidth, targetWidth);
  const copyHeight = Math.min(sourceHeight, targetHeight);
  for (let row = 0; row < copyHeight; row += 1) {
    const srcOffset = row * sourceWidth * 4;
    const dstOffset = row * targetWidth * 4;
    const rowLength = copyWidth * 4;
    targetRgba.set(sourceRgba.subarray(srcOffset, srcOffset + rowLength), dstOffset);
  }
}
