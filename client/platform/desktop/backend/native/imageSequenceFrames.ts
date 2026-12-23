/**
 * Which file each frame of an image sequence shows.
 *
 * `transcodedImageFiles` holds the PNG copies made at import for images the browser can't
 * show (TIFF, BMP, PGM, ...). Older projects transcoded every image as soon as one needed
 * it, so the list matched `originalImageFiles` one to one. Newer imports only transcode the
 * images that need it, so the list may be shorter. Frame order is always the order of
 * `originalImageFiles`.
 */
import npath from 'path';
import mime from 'mime-types';
import { otherImageTypes } from 'dive-common/constants';

export interface SequenceFrame {
  /** Absolute path of the file the viewer loads. */
  path: string;
  /** Name the viewer shows for the frame (the PNG name when transcoded). */
  filename: string;
}

/** True for image types the browser can't show, which are converted to PNG at import. */
export function needsImageTranscode(name: string): boolean {
  const mimetype = mime.lookup(name);
  return !!mimetype && otherImageTypes.includes(mimetype);
}

function stem(name: string): string {
  const base = npath.basename(name);
  return base.slice(0, base.length - npath.extname(base).length);
}

/**
 * Resolve every frame to the transcoded PNG or the original file.
 *
 * - No transcoded files: every frame is its original.
 * - As many transcoded files as originals (projects from before per-file transcoding,
 *   or a folder of only TIFFs): the transcoded list is used as-is, like before.
 * - Fewer: an original that needs transcoding uses the PNG with its stem; every other
 *   original (e.g. a JPG) is shown directly.
 *
 * @param originalBasePath folder the relative `originalImageFiles` entries are in
 *   (image-list entries are absolute and ignore it)
 * @param transcodedBasePath folder the transcoded PNGs were written to
 */
export function resolveSequenceFrames(
  originalImageFiles: string[],
  transcodedImageFiles: string[] | undefined,
  originalBasePath: string,
  transcodedBasePath: string,
): SequenceFrame[] {
  const transcoded = transcodedImageFiles ?? [];
  if (transcoded.length && transcoded.length === originalImageFiles.length) {
    return transcoded.map((filename) => ({
      path: npath.join(transcodedBasePath, filename),
      filename,
    }));
  }
  const byStem = new Map(transcoded.map((name) => [stem(name), name]));
  return originalImageFiles.map((entry) => {
    const png = needsImageTranscode(entry) ? byStem.get(stem(entry)) : undefined;
    if (png) {
      return { path: npath.join(transcodedBasePath, png), filename: png };
    }
    const path = npath.isAbsolute(entry) ? entry : npath.join(originalBasePath, entry);
    return { path, filename: npath.basename(path) };
  });
}
