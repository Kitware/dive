/**
 * The annotator's suppression rules (see `vue-media-annotator/use/suppression`) applied to
 * whole tracks, so Review statistics leave out the same detections its counts do.
 */
import Track, { TrackData } from 'vue-media-annotator/track';
import {
  createRegionSuppressionTester, hasSuppressionAttribute, isSuppressedAttributeValue,
} from 'vue-media-annotator/use/suppression';
import { FrameSpan, visibleFrames } from 'vue-media-annotator/visibleFrames';

export interface SuppressionSettings {
  /** Region type and attribute name; empty turns suppression off. */
  type?: string;
  /** Percent of a detection a region must cover. */
  threshold?: number;
}

/**
 * A track's detections by frame. A Track holds an array as long as its last frame number, which
 * is slow to build for thousands of tracks late in a video, so this one starts at the track's
 * own first frame. Only boxed features count, as in `visibleFrames`.
 */
function detections(track: TrackData): Pick<Track, 'id' | 'attributes' | 'getFeature'> {
  const boxed = track.features.filter((feature) => feature.bounds);
  const start = boxed.reduce((first, { frame }) => Math.min(first, frame), Infinity);
  const last = boxed.reduce((end, { frame }) => Math.max(end, frame), -Infinity);
  if (!boxed.length) return { id: track.id, attributes: track.attributes, getFeature: () => [null, null, null] };
  const shifted = Track.fromJSON({
    ...track, begin: 0, end: last - start, features: boxed.map((feature) => ({ ...feature, frame: feature.frame - start })),
  });
  return { id: track.id, attributes: track.attributes, getFeature: (frame) => shifted.getFeature(frame - start) };
}

/** Returns the spans a track of this camera counts on: those it is drawn on, less suppressed frames. */
export function countedFrames(
  tracks: readonly TrackData[],
  displayType: (track: TrackData) => string | undefined,
  { type, threshold }: SuppressionSettings,
): (track: TrackData) => FrameSpan[] {
  if (!type) return visibleFrames;
  const regions = tracks.filter((track) => displayType(track) === type);
  const regionIds = new Set(regions.map(({ id }) => id));
  const regionSpans = regions.flatMap(visibleFrames);
  const underRegion = createRegionSuppressionTester(
    { annotationMap: new Map(regions.map((track) => [track.id, detections(track)])) },
    type,
    threshold,
    { displayType: () => type, cacheKey: '' },
  );

  return (track) => {
    const spans = visibleFrames(track);
    if (isSuppressedAttributeValue(track.attributes?.[type])) return [];
    const flagged = track.features.some((feature) => isSuppressedAttributeValue(feature.attributes?.[type]));
    const nearby = regionIds.has(track.id) ? [] : regionSpans.filter(([begin, end]) => (
      spans.some(([first, last]) => begin <= last && first <= end)));
    if (!flagged && !nearby.length) return spans;
    const drawn = detections(track);
    const counted: FrameSpan[] = [];
    spans.forEach(([first, last]) => {
      let open: FrameSpan | null = null;
      for (let frame = first; frame <= last; frame += 1) {
        const at = frame;
        if ((flagged && hasSuppressionAttribute(drawn, at, type))
          || (nearby.some(([begin, end]) => begin <= at && at <= end) && underRegion(drawn, at))) {
          open = null;
        } else if (open) {
          open[1] = at;
        } else {
          open = [at, at];
          counted.push(open);
        }
      }
    });
    return counted;
  };
}
