/**
 * Refuse image sequences that mix regular images with TIFFs that need the tiled viewer.
 *
 * Same rule as the web upload (`decideTiffBatch` in dive-common/tiff/tiffKind.ts): plain
 * TIFFs can join JPG/PNG frames (they are transcoded to PNG), but a georeferenced, tiled,
 * multi-page or very large TIFF can't be shown as one frame of a sequence. A folder of
 * only TIFFs is left alone and imports as before.
 */
import npath from 'path';
import {
  classifyMany, classifyTiffPath, decideTiffBatch, isTiffName,
  TiffClassification, TiffReasonText,
} from 'dive-common/tiff/tiffKind';

export type ClassifyTiff = (path: string) => Promise<TiffClassification>;

/** Names the error lists in full before it shortens to "and N more". */
const MaxNamedConflicts = 10;

/**
 * Throw if `imagePaths` has regular images and any TIFF that classifies as tiled.
 * @param label optional camera name for the message
 */
export async function assertTiffsCanMix(
  imagePaths: string[],
  label?: string,
  classify: ClassifyTiff = classifyTiffPath,
): Promise<void> {
  const tiffs = imagePaths.filter((path) => isTiffName(path));
  const hasRegularImages = tiffs.length < imagePaths.length;
  if (!tiffs.length || !hasRegularImages) return;
  const classified = await classifyMany(tiffs, (path) => path, classify);
  const kinds = Object.fromEntries(
    Object.entries(classified).map(([path, result]) => [path, result.kind]),
  );
  const { conflicts } = decideTiffBatch(tiffs, true, kinds);
  if (!conflicts.length) return;
  const named = conflicts.slice(0, MaxNamedConflicts)
    .map((path) => `${npath.basename(path)} (${TiffReasonText[classified[path].reason]})`);
  if (conflicts.length > MaxNamedConflicts) {
    named.push(`and ${conflicts.length - MaxNamedConflicts} more`);
  }
  const where = label ? ` in camera "${label}"` : '';
  throw new Error([
    `These TIFFs${where} are georeferenced, tiled or multi-page and can't be mixed with regular images:`,
    `${named.join(', ')}.`,
    'Import them as a separate large-image dataset.',
  ].join(' '));
}
