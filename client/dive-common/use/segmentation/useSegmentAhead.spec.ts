import Track from 'vue-media-annotator/track';
import useSegmentAhead, { annotationCentroid, framesAhead } from './useSegmentAhead';
import type { SegmentFrameFunc } from './useSegmentInterpolated';
import { estimateSegmentationTime, resetSegmentationTimes } from './segmentationTiming';

type Point = [number, number];

const square = (x: number, y: number, size = 10): Point[] => [
  [x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y],
];

function maskGeometry(ring: Point[]) {
  return [{
    type: 'Feature' as const,
    geometry: { type: 'Polygon' as const, coordinates: [ring] },
    properties: { key: '' },
  }];
}

function trackWithMask(frame = 0, x = 0) {
  const track = new Track(1, { begin: frame, end: frame });
  track.setFeature({ frame, keyframe: true, bounds: [x, 0, x + 10, 10] }, maskGeometry(square(x, 0)));
  return track;
}

/** Segments a 10px square at whatever point it was prompted with, as SAM would. */
const segmentAtPoint = (track: Track, shift = 5) => vi.fn<SegmentFrameFunc>(async (params, { write }) => {
  if (params.source !== 'points') throw new Error('expected a point prompt');
  const [[x]] = params.points;
  const left = Math.round(x - 5 + shift);
  write(() => track.setFeature(
    { frame: params.frameNum, keyframe: true, bounds: [left, 0, left + 10, 10] },
    maskGeometry(square(left, 0)),
  ));
  return 'applied';
});

const options = { mask: true, points: false, write: (apply: () => void) => apply() };
const target = (start: number, end: number, step = 1, delayMs = 0) => ({
  camera: 'singleCam', trackId: 1, start, end, step, delayMs,
});

afterEach(() => vi.useRealTimers());

describe('framesAhead', () => {
  it('lists every step-th frame after the start, up to and including the end', () => {
    expect(framesAhead(3, 7)).toEqual([4, 5, 6, 7]);
    expect(framesAhead(0, 10, 3)).toEqual([3, 6, 9]);
    expect(framesAhead(5, 5)).toEqual([]);
  });
});

describe('annotationCentroid', () => {
  it('is the centroid of the largest mask polygon', () => {
    const track = new Track(1, { begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 40, 40] }, [
      ...maskGeometry(square(0, 0, 2)),
      { ...maskGeometry(square(20, 20, 20))[0], properties: { key: 'b' } },
    ]);
    expect(annotationCentroid(track, 0)).toEqual([30, 30]);
  });

  it('moves inside a shape whose centroid is not', () => {
    const track = new Track(1, { begin: 0, end: 0 });
    // A "C": the centroid lies in the opening.
    const c: Point[] = [[0, 0], [30, 0], [30, 5], [5, 5], [5, 25], [30, 25], [30, 30], [0, 30], [0, 0]];
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 30, 30] }, maskGeometry(c));
    const point = annotationCentroid(track, 0)!;
    expect(point[0]).toBeLessThan(5);
  });

  it('is the centre of the box when there is no mask', () => {
    const track = new Track(1, { begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true, bounds: [10, 20, 30, 60] });
    expect(annotationCentroid(track, 0)).toEqual([20, 40]);
  });
});

describe('useSegmentAhead', () => {
  it('prompts each frame with the centroid of the one before', async () => {
    const track = trackWithMask();
    const segmentFrame = segmentAtPoint(track);
    const seen: number[] = [];
    const { run } = useSegmentAhead();
    const result = await run(target(0, 3), () => track, segmentFrame, options, (f) => seen.push(f));
    expect(segmentFrame.mock.calls.map(([p]) => (p.source === 'points' ? p.points[0][0] : null))).toEqual([5, 10, 15]);
    expect(track.features[3].bounds).toEqual([15, 0, 25, 10]);
    expect(seen).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ segmented: 3, kept: 0, failed: 0 });
  });

  it('follows an annotation the user already made, as it is', async () => {
    const track = trackWithMask();
    track.setFeature({ frame: 2, keyframe: true, bounds: [100, 0, 110, 10] }, maskGeometry(square(100, 0)));
    const segmentFrame = segmentAtPoint(track, 0);
    const { run } = useSegmentAhead();
    const result = await run(target(0, 3), () => track, segmentFrame, options);
    expect(segmentFrame.mock.calls.map(([p]) => p.frameNum)).toEqual([1, 3]);
    expect(track.features[3].bounds).toEqual([100, 0, 110, 10]);
    expect(result).toMatchObject({ segmented: 2, kept: 1 });
  });

  it('interpolates the frames between every step-th one', async () => {
    const track = trackWithMask();
    const { run } = useSegmentAhead();
    await run(target(0, 6, 3), () => track, segmentAtPoint(track), options);
    expect(track.features[0].interpolate).toBe(true);
    expect(track.features[3].keyframe).toBe(true);
    expect(track.features[1]).toBeUndefined();
    expect(track.getFeature(1)[0]?.bounds).toBeDefined();
  });

  it('turns interpolation back off on the start frame when a stepped frame fails', async () => {
    const track = trackWithMask();
    track.setFeature({ frame: 20, keyframe: true, bounds: [50, 0, 60, 10] });
    const segmentFrame = vi.fn<SegmentFrameFunc>(async () => { throw new Error('no mask'); });
    const { run } = useSegmentAhead();
    await run(target(0, 6, 3), () => track, segmentFrame, options);
    expect(segmentFrame).toHaveBeenCalledTimes(2);
    expect(track.features[0].interpolate).toBeFalsy();
    expect(track.getFeature(10)[0]).toBeFalsy();
  });

  it('times each frame, unless segmentFrame records its own times', async () => {
    resetSegmentationTimes();
    const own = trackWithMask();
    await useSegmentAhead().run(target(0, 3), () => own, segmentAtPoint(own), { ...options, timesRecorded: true });
    expect(estimateSegmentationTime(1)).toBeNull();
    const timed = trackWithMask();
    await useSegmentAhead().run(target(0, 3), () => timed, segmentAtPoint(timed), options);
    expect(estimateSegmentationTime(1)).not.toBeNull();
    resetSegmentationTimes();
  });

  it('removes the frame it started when segmentation fails, and gives up after several', async () => {
    const track = trackWithMask();
    const segmentFrame = vi.fn<SegmentFrameFunc>(async () => { throw new Error('no mask'); });
    const { run } = useSegmentAhead();
    const result = await run(target(0, 20), () => track, segmentFrame, options);
    expect(segmentFrame).toHaveBeenCalledTimes(5);
    expect(track.end).toBe(0);
    expect(result).toMatchObject({ segmented: 0, failed: 5, lastError: 'no mask' });
    expect(result?.stoppedEarly).toMatch(/in a row/);
  });

  it('waits between frames, holds while paused, and follows a correction made meanwhile', async () => {
    vi.useFakeTimers();
    const track = trackWithMask();
    const segmentFrame = segmentAtPoint(track, 0);
    const ahead = useSegmentAhead();
    const running = ahead.run(target(0, 2, 1, 1000), () => track, segmentFrame, options);
    await vi.advanceTimersByTimeAsync(0);
    expect(segmentFrame).toHaveBeenCalledTimes(1);
    ahead.pause();
    expect(ahead.progress.value?.paused).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(segmentFrame).toHaveBeenCalledTimes(1);
    // The user moves the annotation on frame 1 while paused.
    track.setFeature({ frame: 1, keyframe: true, bounds: [50, 0, 60, 10] }, maskGeometry(square(50, 0)));
    ahead.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(segmentFrame).toHaveBeenCalledTimes(2);
    const last = segmentFrame.mock.calls[1][0];
    expect(last.source === 'points' && last.points[0]).toEqual([55, 5]);
    expect(await running).toMatchObject({ segmented: 2 });
    expect(ahead.progress.value).toBeNull();
  });

  it('stops on cancel during the wait', async () => {
    vi.useFakeTimers();
    const track = trackWithMask();
    const segmentFrame = segmentAtPoint(track);
    const ahead = useSegmentAhead();
    const running = ahead.run(target(0, 5, 1, 1000), () => track, segmentFrame, options);
    await vi.advanceTimersByTimeAsync(0);
    ahead.cancel();
    expect(await running).toBeNull();
    expect(segmentFrame).toHaveBeenCalledTimes(1);
    expect(ahead.progress.value).toBeNull();
  });
});
