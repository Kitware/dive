import Track from 'vue-media-annotator/track';
import { headTailFeatures } from 'vue-media-annotator/headTail';
import resegmentedLines from '../resegmentedLines';

function measuredTrack() {
  const track = new Track(1, { begin: 0, end: 0 });
  track.setFeature({
    frame: 0, keyframe: true, bounds: [0, 0, 10, 4], fishLength: 7, attributes: { length: 7, midpoint_x: 3, note: 'a' },
  }, headTailFeatures([[0, 2], [10, 2]]));
  return track;
}
const feature = (track: Track) => track.getFeature(0)[0]!;

it('puts the measurement back on reset, however many clicks cleared it', () => {
  const lines = resegmentedLines();
  const right = measuredTrack();
  [1, 2].forEach(() => {
    lines.begin(1, 0, right);
    lines.mark(1, 0, 'left');
    expect(lines.measurable(1, 0, 'left', 'right', right)).toBe(false);
    right.invalidateMeasurement(0);
  });
  right.setFeatureAttribute(0, 'note', 'b');
  expect(lines.reset(1, 0, right)).toBe(false);
  expect(feature(right).fishLength).toBe(7);
  expect(feature(right).attributes).toEqual({ length: 7, midpoint_x: 3, note: 'b' });
  expect(lines.measurable(1, 0, 'left', 'right', right)).toBe(true);
});

it('is pending from the first click until a commit or a reset', () => {
  const lines = resegmentedLines();
  expect(lines.pending(1, 0)).toBe(false);
  lines.begin(1, 0, undefined);
  expect(lines.pending(1, 0)).toBe(true);
  lines.settle();
  expect(lines.pending(1, 0)).toBe(false);
  lines.begin(1, 0, undefined);
  lines.reset(1, 0, undefined);
  expect(lines.pending(1, 0)).toBe(false);
});

it('keeps a one-sided move committed earlier', () => {
  const lines = resegmentedLines();
  const left = measuredTrack(); const right = measuredTrack();
  const click = (camera: string, other: Track) => { lines.begin(1, 0, other); lines.mark(1, 0, camera); };
  click('left', right);
  right.invalidateMeasurement(0);
  left.invalidateMeasurement(0);
  lines.settle();
  click('left', right);
  expect(lines.reset(1, 0, right)).toBe(false);
  expect(feature(right).attributes?.length).toBeUndefined();
  expect(lines.measurable(1, 0, 'left', 'right', right)).toBe(false);
  // The other side follows and is measured, then is put back itself.
  click('right', left);
  expect(lines.measurable(1, 0, 'right', 'left', left)).toBe(true);
  left.setFeature({ frame: 0, fishLength: 9, attributes: { length: 9 } });
  expect(lines.reset(1, 0, left)).toBe(false);
  expect(feature(left).attributes?.length).toBeUndefined();
});

it('measures anew when the user redrew the other line', () => {
  const lines = resegmentedLines();
  const right = measuredTrack();
  lines.begin(1, 0, right);
  right.setFeature({ frame: 0 }, headTailFeatures([[1, 1], [9, 3]]));
  right.setFeatureAttribute(0, 'stereo_user_line', true);
  expect(lines.reset(1, 0, right)).toBe(true);
  expect(feature(right).attributes?.length).toBeUndefined();
});
