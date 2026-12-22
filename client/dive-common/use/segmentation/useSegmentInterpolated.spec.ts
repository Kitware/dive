import Track from 'vue-media-annotator/track';
import useSegmentInterpolated, {
  framesBetween, interpolatedRange, SegmentFrameFunc,
} from './useSegmentInterpolated';
import {
  estimateSegmentationTime, formatEstimate, recordSegmentationTime, resetSegmentationTimes,
} from './segmentationTiming';

type BoxParams = Extract<Parameters<SegmentFrameFunc>[0], { source: 'box' }>;

const keyframe = (frame: number, x: number, interpolate = true) => ({
  frame, keyframe: true, interpolate, bounds: [x, 0, x + 10, 10] as [number, number, number, number],
});

function makeTrack(last = 6) {
  const track = new Track(1, { begin: 0, end: last });
  track.setFeature(keyframe(0, 0));
  track.setFeature(keyframe(last, last * 10));
  return track;
}

/** Stores its box, as a successful segmentation does. */
const segmentInto = (track: Track) => vi.fn<SegmentFrameFunc>(async (params, { write }) => {
  const { frameNum, bounds } = params as BoxParams;
  write(() => track.setFeature({
    frame: frameNum, keyframe: true, interpolate: true, bounds,
  }));
  return 'applied';
});

const options = { mask: true, points: false, write: (apply: () => void) => apply() };
const target = (frames: number[]) => ({ camera: 'singleCam', trackId: 1, frames });

describe('interpolatedRange', () => {
  it('finds the gap around a frame, and the one before a keyframe ahead of the one after', () => {
    const track = makeTrack();
    track.setFeature(keyframe(12, 120));
    expect(interpolatedRange(track, 3)).toEqual([0, 6]);
    expect(interpolatedRange(track, 6)).toEqual([0, 6]);
    expect(interpolatedRange(track, 0)).toEqual([0, 6]);
    expect(interpolatedRange(track, 12)).toEqual([6, 12]);
    expect(interpolatedRange(track, 13)).toBeNull();
  });

  it('finds the gap from either end only once interpolation is on', () => {
    const track = new Track(1, { begin: 0, end: 5 });
    track.setFeature(keyframe(0, 0, false));
    track.setFeature(keyframe(5, 50, false));
    [0, 2, 5].forEach((frame) => expect(interpolatedRange(track, frame)).toBeNull());
    track.toggleInterpolation(2);
    [0, 2, 5].forEach((frame) => expect(interpolatedRange(track, frame)).toEqual([0, 5]));
  });

  it('finds nothing where interpolation is off or keyframes are adjacent', () => {
    const track = new Track(1, { begin: 0, end: 6 });
    track.setFeature(keyframe(0, 0, false));
    track.setFeature(keyframe(5, 50));
    track.setFeature(keyframe(6, 60));
    [0, 3, 5, 6].forEach((frame) => expect(interpolatedRange(track, frame)).toBeNull());
    expect(interpolatedRange(undefined, 0)).toBeNull();
  });
});

it('lists every frame, or every Nth, between two keyframes', () => {
  expect(framesBetween([2, 6])).toEqual([3, 4, 5]);
  expect(framesBetween([0, 6], 2)).toEqual([2, 4]);
});

it('segments frames one at a time and reports progress', async () => {
  const track = makeTrack(4);
  const { run, progress } = useSegmentInterpolated();
  const seen: (number | undefined)[] = [];
  let open = 0;
  const store = segmentInto(track);
  const result = await run(target([1, 2, 3]), () => track, async (params, opts) => {
    open += 1;
    expect(open).toBe(1);
    seen.push(progress.value?.done);
    const status = await store(params, opts);
    open -= 1;
    return status;
  }, options);
  expect(result).toMatchObject({ segmented: 3, total: 3, failed: 0 });
  expect(seen).toEqual([0, 1, 2]);
  expect(progress.value).toBeNull();
});

it('keeps finished frames but drops the rest when cancelled', async () => {
  const track = makeTrack();
  const { run, cancel, progress } = useSegmentInterpolated();
  const store = segmentInto(track);
  const result = await run(target([1, 2, 3]), () => track, async (params, opts) => {
    if (params.frameNum === 2) {
      cancel();
      expect(opts.cancelled()).toBe(true);
      return 'changed';
    }
    return store(params, opts);
  }, options);
  expect(result).toBeNull();
  expect(track.featureIndex).toEqual([0, 1, 6]);
  expect(progress.value).toBeNull();
});

it('skips frames the user drew, and follows corrections made during the run', async () => {
  const track = makeTrack();
  const { run } = useSegmentInterpolated();
  const segmentFrame = segmentInto(track);
  const store = segmentFrame.getMockImplementation()!;
  let attempts = 0;
  segmentFrame.mockImplementation(async (params, opts) => {
    if (params.frameNum === 2) {
      attempts += 1;
      if (attempts === 1) {
        // The user corrects frame 4 while frame 2 is being segmented.
        track.setFeature(keyframe(4, 100));
        return 'changed';
      }
    }
    return store(params, opts);
  });
  const result = await run(target([1, 2, 3, 4, 5]), () => track, segmentFrame, options);
  expect(segmentFrame.mock.calls.map(([{ frameNum }]) => frameNum)).toEqual([1, 2, 2, 3, 5]);
  expect((segmentFrame.mock.calls[2][0] as BoxParams).bounds[0]).toBeCloseTo(40);
  expect(track.features[4].bounds![0]).toBe(100);
  expect(result).toMatchObject({ segmented: 4, failed: 0 });
});

it('prompts with the original boxes when only rounding moved them', async () => {
  const track = new Track(1, { begin: 0, end: 7 });
  track.setFeature(keyframe(0, 0));
  track.setFeature(keyframe(7, 3));
  const { run } = useSegmentInterpolated();
  const segmentFrame = segmentInto(track);
  await run(target([1, 2, 3, 4, 5, 6]), () => track, segmentFrame, options);
  segmentFrame.mock.calls.forEach(([params]) => expect((params as BoxParams).bounds[0]).toBeCloseTo((params.frameNum * 3) / 7));
});

it('carries on past a frame that fails, but gives up when they keep failing', async () => {
  const track = makeTrack(12);
  const { run } = useSegmentInterpolated();
  const frames = framesBetween([0, 12]);
  const store = segmentInto(track);
  const shown: number[] = [];
  const one = await run(target(frames.slice(0, 3)), () => track, async (params, opts) => {
    if (params.frameNum === 2) throw new Error('no mask');
    return store(params, opts);
  }, options, (frame) => shown.push(frame));
  expect(one).toMatchObject({
    segmented: 2, failed: 1, lastError: 'no mask', gaveUp: false,
  });
  expect(shown).toEqual([1, 3]);
  const broken = vi.fn(async () => { throw new Error('service down'); });
  const all = await run(target(frames.slice(3)), () => track, broken, options);
  expect(all).toMatchObject({ failed: 5, gaveUp: true, lastError: 'service down' });
  expect(broken).toHaveBeenCalledTimes(5);
});

it('stops when the track is deleted', async () => {
  let track: Track | undefined = makeTrack();
  const { run } = useSegmentInterpolated();
  const segmentFrame = vi.fn<SegmentFrameFunc>(async () => { track = undefined; return 'changed'; });
  await run(target([1, 2, 3]), () => track, segmentFrame, options);
  expect(segmentFrame).toHaveBeenCalledTimes(1);
});

it('estimates from recent frames, not from the one that loaded the model', () => {
  resetSegmentationTimes();
  recordSegmentationTime(60000);
  expect(estimateSegmentationTime(10)).toBeNull();
  [2000, 3000, 2500].forEach(recordSegmentationTime);
  expect(estimateSegmentationTime(100)).toBe(250000);
  expect(formatEstimate(250000)).toBe('about 4 min');
  expect(formatEstimate(2000)).toBe('less than a minute');
  expect(formatEstimate(90 * 60000)).toBe('about 1 h 30 min');
  resetSegmentationTimes();
  expect(estimateSegmentationTime(1)).toBeNull();
});
