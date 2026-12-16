import Track from 'vue-media-annotator/track';
import { headTailFeatures } from 'vue-media-annotator/headTail';
import resegmentedLines from '../resegmentedLines';

const resetLine = (lines: ReturnType<typeof resegmentedLines>, camera: string, other: string, track?: Track, userLine = false) => (
  lines.reset(1, 0, camera, other, track, userLine));

it('holds back the measurement until both cameras followed, or the other line is the user\'s', () => {
  const lines = resegmentedLines();
  const left = (userLine = false) => lines.measurable(1, 0, 'left', 'right', userLine);
  const right = () => lines.measurable(1, 0, 'right', 'left', false);
  expect(left()).toBe(true);
  lines.mark(1, 0, 'left');
  expect(left()).toBe(false);
  expect(left(true)).toBe(true);
  expect(lines.measurable(1, 5, 'left', 'right', false)).toBe(true);
  // A commit does not make a one-sided move agree; the other side's does.
  lines.settle(1, 0);
  expect(left()).toBe(false);
  lines.mark(1, 0, 'right');
  expect(right()).toBe(true);
  lines.settle(1, 0);
  lines.mark(1, 0, 'right');
  expect(right()).toBe(false);
  expect(resetLine(lines, 'right', 'left')).toBe(true);
  expect(resetLine(lines, 'right', 'left')).toBe(false);
  expect(right()).toBe(true);
  lines.mark(1, 0, 'left');
  lines.forget(1, 0);
  expect(left()).toBe(true);
});

function measuredTrack() {
  const track = new Track(1, { begin: 0, end: 0 });
  track.setFeature({
    frame: 0, keyframe: true, bounds: [0, 0, 10, 4], fishLength: 7, attributes: { length: 7, midpoint_x: 3, note: 'a' },
  }, headTailFeatures([[0, 2], [10, 2]]));
  return track;
}
const feature = (track: Track) => track.getFeature(0)[0]!;

it('puts a cleared measurement back on reset, however many clicks cleared it', () => {
  const lines = resegmentedLines();
  const track = measuredTrack();
  lines.mark(1, 0, 'left');
  expect(lines.clearLength(1, 0, 'right', track)).toBe(true);
  expect(feature(track)).toMatchObject({ fishLength: undefined, attributes: { measurement_stale: true } });
  // Nothing left to clear, so nothing to tell the user about.
  expect(lines.clearLength(1, 0, 'right', track)).toBe(false);
  track.setFeatureAttribute(0, 'note', 'b');
  expect(resetLine(lines, 'left', 'right', track)).toBe(true);
  expect(feature(track).fishLength).toBe(7);
  expect(feature(track).attributes).toEqual({ length: 7, midpoint_x: 3, note: 'b' });
});

it('keeps what was entered, or redrawn, after the measurement was cleared', () => {
  const lines = resegmentedLines();
  const entered = measuredTrack();
  lines.clearLength(1, 0, 'right', entered);
  entered.setFeatureAttribute(0, 'length', 9);
  resetLine(lines, 'left', 'right', entered);
  expect(feature(entered).attributes?.length).toBe(9);
  const redrawn = measuredTrack();
  lines.clearLength(1, 0, 'right', redrawn);
  redrawn.setFeature({ frame: 0 }, headTailFeatures([[1, 1], [9, 3]]));
  resetLine(lines, 'left', 'right', redrawn);
  expect(feature(redrawn).attributes?.length).toBeUndefined();
});

it('does not report a length the user locked as cleared', () => {
  const track = measuredTrack();
  track.setFeatureAttribute(0, 'length_method', 'user_set');
  expect(resegmentedLines().clearLength(1, 0, 'right', track)).toBe(false);
  expect(feature(track).attributes?.length).toBe(7);
});

it('does not measure a pair a reset leaves apart', () => {
  // The move committed earlier is still there after a reset.
  const lines = resegmentedLines();
  const right = measuredTrack();
  lines.mark(1, 0, 'left');
  lines.clearLength(1, 0, 'right', right);
  lines.settle(1, 0);
  lines.mark(1, 0, 'left');
  expect(resetLine(lines, 'left', 'right', right)).toBe(false);
  expect(feature(right).attributes?.length).toBeUndefined();
  expect(lines.measurable(1, 0, 'left', 'right', false)).toBe(false);
  // The other side followed, was measured, and is then put back itself.
  const left = measuredTrack();
  lines.mark(1, 0, 'right');
  expect(resetLine(lines, 'right', 'left', left)).toBe(false);
  expect(feature(left).attributes?.length).toBeUndefined();
  // Unless the other line is the user's, which any mask is measured against.
  expect(resetLine(lines, 'left', 'right', right, true)).toBe(true);
});
