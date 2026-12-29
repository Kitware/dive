import type { Feature } from './track';
import { FrameSpan, peakFrame, visibleFrames } from './visibleFrames';

const box = (frame: number, interpolate = false): Feature => ({
  frame, keyframe: true, interpolate, bounds: [0, 0, 1, 1],
});
const shown = (...spans: FrameSpan[]) => [{ spans, suppressed: () => false }];

it('spans interpolated keyframes but not gaps', () => {
  expect(visibleFrames({ begin: 0, end: 11, features: [box(0, true), box(4), box(10), box(11)] }))
    .toEqual([[0, 4], [10, 11]]);
  expect(visibleFrames({ begin: 3, end: 7, features: [] })).toEqual([[3, 7]]);
  // Saved features may leave `keyframe` out.
  expect(visibleFrames({ begin: 0, end: 9, features: [{ frame: 0, bounds: [0, 0, 1, 1] }, { frame: 9, bounds: [0, 0, 1, 1] }] }))
    .toEqual([[0, 0], [9, 9]]);
});

it('finds the first frame showing the most tracks, including between keyframes', () => {
  expect(peakFrame([shown([0, 50]), shown([20, 60]), shown([40, 45])])).toBe(40);
  expect(peakFrame([shown([0, 5], [20, 25]), shown([10, 22])])).toBe(20);
  expect(peakFrame([])).toBe(-1);
});

it('counts a track once across cameras', () => {
  expect(peakFrame([
    [...shown([0, 9]), ...shown([0, 9])], shown([5, 9]),
  ])).toBe(5);
});

it('skips suppressed detections, frame by frame', () => {
  const hidden = { spans: [[0, 10]] as FrameSpan[], suppressed: (frame: number) => frame < 7 };
  expect(peakFrame([[hidden], [hidden], shown([0, 10])])).toBe(7);
  expect(peakFrame([[{ spans: [[0, 10]], suppressed: () => true }]])).toBe(-1);
});

it('tests suppression only where the count could be the highest', () => {
  const suppressed = vi.fn(() => false);
  expect(peakFrame([[{ spans: [[0, 100000]], suppressed }], shown([500, 600])])).toBe(500);
  expect(suppressed).toHaveBeenCalledTimes(1);
});
