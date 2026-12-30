import { AnnotationSchema } from 'dive-common/apispec';

const MaxListedTracks = 10;

/**
 * Warn about detections that VIAME CSV and COCO exports leave out because they have
 * no box to write. Pass only the tracks being exported. Null features hold no data,
 * so leaving them out loses nothing and they are not counted.
 */
export default function skippedDetectionsWarnings(tracks: AnnotationSchema['tracks']): string[] {
  let skipped = 0;
  const trackIds: number[] = [];
  Object.values(tracks).forEach((track) => {
    const count = track.features.filter((feature) => feature && !feature.bounds).length;
    if (count) {
      skipped += count;
      trackIds.push(track.id);
    }
  });
  if (!skipped) return [];
  const listed = trackIds.slice(0, MaxListedTracks).join(', ');
  const more = trackIds.length - MaxListedTracks;
  return [
    `Skipped ${skipped} ${skipped === 1 ? 'detection' : 'detections'} without a box, `
    + `including any attributes or notes on ${skipped === 1 ? 'it' : 'them'}. `
    + `${trackIds.length === 1 ? 'Track' : 'Tracks'}: ${listed}${more > 0 ? ` and ${more} more` : ''}.`,
  ];
}
