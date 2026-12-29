/**
 * Browser upload: read the header of each picked TIFF so the server can decide which TIFFs
 * become image frames (`validate_files`). Classifications are cached per File object, so
 * revalidating a row doesn't read the files again.
 */
import {
  classifyMany, classifyTiffBlob, isTiffName, TiffClassification, TiffMode,
} from './tiffKind';

export interface TiffValidationArgs {
  tiffs: Record<string, TiffClassification>;
  tiffMode: TiffMode;
}

const cache = new WeakMap<Blob, Promise<TiffClassification>>();

function classifyCached(file: File): Promise<TiffClassification> {
  let pending = cache.get(file);
  if (!pending) {
    pending = classifyTiffBlob(file);
    cache.set(file, pending);
  }
  return pending;
}

export function hasTiffFiles(files: Pick<File, 'name'>[]): boolean {
  return files.some((file) => isTiffName(file.name));
}

/** Undefined when there are no TIFFs, so the request keeps its old shape. */
export async function tiffValidationArgs(
  files: File[],
  tiffMode: TiffMode = 'auto',
): Promise<TiffValidationArgs | undefined> {
  const tiffFiles = files.filter((file) => isTiffName(file.name));
  if (!tiffFiles.length) {
    return undefined;
  }
  const tiffs = await classifyMany(tiffFiles, (file) => file.name, classifyCached);
  return { tiffs, tiffMode };
}

export const TiffModeOptions: { title: string; value: TiffMode; subtitle: string }[] = [
  {
    title: 'Detect automatically',
    value: 'auto',
    subtitle: 'Plain TIFFs become frames; GeoTIFFs, pyramids and 16-bit TIFF-only sets stay tiled',
  },
  {
    title: 'Image frames',
    value: 'frames',
    subtitle: 'Convert every TIFF to an 8-bit PNG frame (originals are kept)',
  },
  {
    title: 'Tiled images',
    value: 'tiled',
    subtitle: 'Open every TIFF in the large-image viewer',
  },
];
