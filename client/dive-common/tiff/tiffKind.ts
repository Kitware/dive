/**
 * Decide whether a TIFF is a plain image frame or needs the tiled (large-image) viewer.
 *
 * Reads TIFF tags only and never decodes pixels. The server twin is
 * `server/dive_utils/tiff_kind.py`; both are tested against `testutils/tiff` and must agree.
 * See README.md in this folder for the rules.
 */
import { fromBlob, fromFile, GeoTIFF } from 'geotiff';

export type TiffKind = 'frame' | 'deep-frame' | 'tiled';
/** The user's override for how the TIFFs of one upload are treated. */
export type TiffMode = 'auto' | 'frames' | 'tiled';

export type TiffReason = 'plain' | 'high-bit-depth' | 'georeferenced' | 'overviews'
  | 'multi-page' | 'too-large' | 'unreadable';

export interface TiffClassification {
  kind: TiffKind;
  reason: TiffReason;
}

export const MAX_FRAME_PIXELS = 8192 * 8192;
export const MAX_FRAME_SIDE = 16384;

// ModelPixelScale, ModelTiepoint, ModelTransformation, GeoKeyDirectory
const GEO_TAGS = [33550, 33922, 34264, 34735];
const NEW_SUBFILE_TYPE = 254;
const IMAGE_WIDTH = 256;
const IMAGE_LENGTH = 257;
const BITS_PER_SAMPLE = 258;
const SUB_IFDS = 330;
const SAMPLE_FORMAT = 339;
const REDUCED_RESOLUTION = 1;
const SAMPLE_FORMAT_FLOAT = 3;

export const TiffReasonText: Record<TiffReason, string> = {
  plain: 'plain image',
  'high-bit-depth': 'more than 8 bits per sample',
  georeferenced: 'georeferenced (GeoTIFF)',
  overviews: 'has overviews (tiled pyramid)',
  'multi-page': 'has several pages',
  'too-large': 'too large to show as one frame',
  unreadable: 'could not be read',
};

const TiffNameRegEx = /\.tiff?$/i;
export function isTiffName(name: string): boolean {
  return TiffNameRegEx.test(name);
}

interface Directory {
  hasTag(tag: number): boolean;
  getValue(tag: number): unknown;
}

function maxNumber(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  const list = Array.from(value as ArrayLike<number>);
  return list.length ? Math.max(...list.map(Number)) : fallback;
}

/** Classify an already opened TIFF. */
export async function classifyGeoTiff(tiff: GeoTIFF): Promise<TiffClassification> {
  const count = await tiff.getImageCount();
  const first = (await tiff.getImage(0)).fileDirectory as unknown as Directory;
  if (GEO_TAGS.some((tag) => first.hasTag(tag))) {
    return { kind: 'tiled', reason: 'georeferenced' };
  }
  if (first.hasTag(SUB_IFDS)) {
    return { kind: 'tiled', reason: 'overviews' };
  }
  let pages = 1;
  let reduced = false;
  for (let i = 1; i < count; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- IFDs are read one after another
    const dir = (await tiff.getImage(i)).fileDirectory as unknown as Directory;
    // eslint-disable-next-line no-bitwise
    if (maxNumber(dir.getValue(NEW_SUBFILE_TYPE), 0) & REDUCED_RESOLUTION) {
      reduced = true;
    } else {
      pages += 1;
    }
  }
  if (reduced) return { kind: 'tiled', reason: 'overviews' };
  if (pages > 1) return { kind: 'tiled', reason: 'multi-page' };
  const width = maxNumber(first.getValue(IMAGE_WIDTH), 0);
  const height = maxNumber(first.getValue(IMAGE_LENGTH), 0);
  if (width * height > MAX_FRAME_PIXELS || Math.max(width, height) > MAX_FRAME_SIDE) {
    return { kind: 'tiled', reason: 'too-large' };
  }
  const bits = maxNumber(first.getValue(BITS_PER_SAMPLE), 8);
  const sampleFormat = maxNumber(first.getValue(SAMPLE_FORMAT), 1);
  if (bits > 8 || sampleFormat === SAMPLE_FORMAT_FLOAT) {
    return { kind: 'deep-frame', reason: 'high-bit-depth' };
  }
  return { kind: 'frame', reason: 'plain' };
}

async function classifyWith(open: () => Promise<GeoTIFF>): Promise<TiffClassification> {
  let tiff: GeoTIFF | undefined;
  try {
    tiff = await open();
    return await classifyGeoTiff(tiff);
  } catch {
    return { kind: 'tiled', reason: 'unreadable' };
  } finally {
    tiff?.close();
  }
}

/** Browser: classify a picked file. Reads only the header slices. */
export function classifyTiffBlob(blob: Blob): Promise<TiffClassification> {
  return classifyWith(() => fromBlob(blob));
}

/** Node (desktop backend): classify a file on disk. */
export function classifyTiffPath(path: string): Promise<TiffClassification> {
  return classifyWith(() => fromFile(path));
}

/**
 * Classify many items, a few at a time. Returns kinds keyed by `key(item)`.
 */
export async function classifyMany<T>(
  items: T[],
  key: (item: T) => string,
  classify: (item: T) => Promise<TiffClassification>,
  concurrency = 8,
): Promise<Record<string, TiffClassification>> {
  const result: Record<string, TiffClassification> = {};
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      // eslint-disable-next-line no-await-in-loop -- bounded pool
      result[key(item)] = await classify(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return result;
}

export interface TiffBatchDecision {
  /** Join the image sequence (converted to PNG for display). */
  frames: string[];
  /** Stay large images. */
  tiled: string[];
  /** Tiled TIFFs that can't join the regular images they were uploaded with. */
  conflicts: string[];
}

/** Same rule as `decide_tiff_batch` on the server. */
export function decideTiffBatch(
  tiffs: string[],
  hasRegularImages: boolean,
  kinds: Record<string, TiffKind | undefined> = {},
  mode: TiffMode = 'auto',
): TiffBatchDecision {
  if (mode === 'frames') return { frames: [...tiffs], tiled: [], conflicts: [] };
  if (mode === 'tiled' || !tiffs.length) return { frames: [], tiled: [...tiffs], conflicts: [] };
  if (hasRegularImages) {
    const conflicts = tiffs.filter((name) => kinds[name] === 'tiled');
    return {
      frames: tiffs.filter((name) => kinds[name] !== 'tiled'),
      tiled: conflicts,
      conflicts,
    };
  }
  if (tiffs.every((name) => kinds[name] === 'frame')) {
    return { frames: [...tiffs], tiled: [], conflicts: [] };
  }
  return { frames: [], tiled: [...tiffs], conflicts: [] };
}
