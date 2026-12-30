/**
 * Helpers to obtain full-resolution RGBA pixels for a camera's current frame,
 * for {@link StereoOnnxMatcher}. The matcher needs the original image pixels
 * (not the zoomed/panned GeoJS render), so we read the source image element.
 *
 * `imageElementToRgba` is the simple, correct path when you already hold the
 * frame's HTMLImageElement. `geoViewerToImageElement` is a best-effort scan of a
 * GeoJS viewer's quad/image features to find that element; GeoJS internals vary,
 * so it may need adjustment for a given annotator setup.
 */

import { percentileStretchToTileStyle } from 'vue-media-annotator/use/useImageEnhancements';
import { RgbaImage } from './image';

/**
 * Most pixels asked of the server in one tiled-frame render. The render happens
 * in a request on a server many users share, and its time and memory grow with
 * the frame: 12 megapixels takes a second or two, 48 took over ten.
 */
export const MAX_TILED_FRAME_PIXELS = 32_000_000;

/** What large_image's `item/{id}/tiles` reports that matters for reading pixels. */
export interface TiledFrameMetadata {
  sizeX: number;
  sizeY: number;
  dtype?: string;
}

const TILED_METADATA_PATH = /\/tiles\/internal_metadata\/?$/;

/**
 * Whether a frame is a tiled large image. Those carry the item's
 * `tiles/internal_metadata` endpoint, which returns JSON, where image-sequence
 * frames carry a direct image URL.
 */
export function isTiledFrameUrl(url: string): boolean {
  return TILED_METADATA_PATH.test(url.split('?')[0]);
}

/**
 * The URL that renders a whole tiled frame at native size. PNG keeps the pixels
 * lossless, as they are when an image-sequence frame is read.
 *
 * PNG output is 8-bit, and large_image gets there by dropping the low bits, so
 * 12-bit data in a 16-bit file would keep 16 levels at most. Anything deeper
 * than 8 bits is stretched over its own 1-99% range instead, the same stretch
 * the viewer offers.
 */
export function tiledFramePixelUrl(url: string, metadata: TiledFrameMetadata): string {
  const { sizeX, sizeY, dtype } = metadata;
  if (sizeX * sizeY > MAX_TILED_FRAME_PIXELS) {
    throw new Error(`This frame is too large to read in full (${sizeX} x ${sizeY} pixels; the limit is `
      + `${MAX_TILED_FRAME_PIXELS / 1e6} megapixels). Annotate the other camera by hand.`);
  }
  const [path, query] = url.split(/\?(.*)/s);
  const params = new URLSearchParams(query);
  params.set('encoding', 'PNG');
  const style = dtype && dtype !== 'uint8'
    ? percentileStretchToTileStyle({ lowPercentile: 1, highPercentile: 99 }) : undefined;
  if (style) params.set('style', style);
  return `${path.replace(/internal_metadata\/?$/, 'region')}?${params}`;
}

/** Draw an image element to an offscreen canvas and read back RGBA pixels. */
export function imageElementToRgba(
  img: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
): RgbaImage {
  const width = (img as HTMLImageElement).naturalWidth
    || (img as HTMLCanvasElement).width
    || (img as ImageBitmap).width;
  const height = (img as HTMLImageElement).naturalHeight
    || (img as HTMLCanvasElement).height
    || (img as ImageBitmap).height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get 2d canvas context');
  ctx.drawImage(img as CanvasImageSource, 0, 0, width, height);
  // ImageData's fields are prototype getters, which a spread would drop.
  const { data } = ctx.getImageData(0, 0, width, height);
  return { data, width, height };
}

/**
 * Best-effort: find the source image element backing a GeoJS viewer's image
 * quad. Returns null if none is found (the caller should then fall back to
 * another source, e.g. fetching the frame image URL directly).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function geoViewerToImageElement(geoViewer: any): HTMLImageElement | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const layers: any[] = geoViewer?.layers?.() ?? [];
    // GeoJS quadFeature stores its quads (each with an `.image`) in data().
    const quads = layers
      .flatMap((layer) => (layer.features?.() ?? []))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .flatMap((feature: any) => (feature.data?.() ?? []));
    const quad = quads.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (d: any) => d?.image instanceof HTMLImageElement && d.image.naturalWidth,
    );
    return quad ? (quad.image as HTMLImageElement) : null;
  } catch {
    return null;
  }
}
