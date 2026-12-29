import type { TrackData } from './track';

/** Inclusive [first, last] frames. */
export type FrameSpan = [begin: number, end: number];

/**
 * Frame spans a track is drawn on: it is hidden between keyframes that do not interpolate.
 * Saved features may leave `keyframe` out; as in `Track.fromJSON`, that means they are keyframes.
 */
export function visibleFrames(track: Pick<TrackData, 'begin' | 'end' | 'features'>): FrameSpan[] {
  const keyframes = track.features.filter((feature) => feature.keyframe !== false && feature.bounds)
    .sort((a, b) => a.frame - b.frame);
  if (!keyframes.length) {
    const begin = Math.max(0, Number.isFinite(track.begin) ? track.begin : 0);
    return [[begin, Math.max(begin, Number.isFinite(track.end) ? track.end : begin)]];
  }
  const spans: FrameSpan[] = [];
  keyframes.forEach(({ frame }, index) => {
    const previous = keyframes[index - 1];
    if (previous && (previous.interpolate || frame <= previous.frame + 1)) {
      spans[spans.length - 1][1] = frame;
    } else {
      spans.push([frame, frame]);
    }
  });
  return spans;
}

/** One camera's part of a logical track. */
export interface PeakTrackView {
  spans: FrameSpan[];
  /** Whether the detection is left out of counts on a frame within the spans. */
  suppressed(frame: number): boolean;
}

/**
 * A frame showing the most tracks at once, or -1 when none is ever shown. Each track is a list
 * of camera views and counts once per frame. Suppression can be costly to test, so it is tested
 * only on frames whose unsuppressed count could still beat the best found.
 */
export function peakFrame(tracks: PeakTrackView[][]): number {
  const changes = new Map<number, number>();
  const change = (frame: number, by: number) => changes.set(frame, (changes.get(frame) ?? 0) + by);
  tracks.forEach((views) => {
    let end = -Infinity;
    views.flatMap((view) => view.spans).sort((a, b) => a[0] - b[0]).forEach(([first, last]) => {
      if (first > end) {
        if (end !== -Infinity) change(end, -1);
        change(first, 1);
      }
      end = Math.max(end, last + 1);
    });
    if (end !== -Infinity) change(end, -1);
  });
  const edges = [...changes].sort(([a], [b]) => a - b);
  let active = 0;
  const segments = edges.slice(0, -1).map(([begin, by], index) => {
    active += by;
    return { begin, end: edges[index + 1][0], most: active };
  }).sort((a, b) => b.most - a.most || a.begin - b.begin);

  let best = { frame: -1, count: 0 };
  segments.some(({ begin, end, most }) => {
    for (let frame = begin; frame < end && best.count < most; frame += 1) {
      const count = tracks.filter((views) => views.some((view) => (
        view.spans.some(([first, last]) => first <= frame && frame <= last) && !view.suppressed(frame)
      ))).length;
      if (count > best.count) best = { frame, count };
    }
    return best.count >= most;
  });
  return best.frame;
}
