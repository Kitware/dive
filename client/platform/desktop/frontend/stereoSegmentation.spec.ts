import Track from 'vue-media-annotator/track';
import { headTailFeatures } from 'vue-media-annotator/headTail';
import { segmentationPolygonFeatures } from 'dive-common/recipes/segmentationPolygons';
import shouldTransferStereoSegmentation, { stereoTargetState } from './stereoSegmentation';

describe('interactive stereo segmentation updates', () => {
  it('transfers the first mask and refreshes its counterpart on subsequent clicks', () => {
    const options = { autoCompute: true, otherHasFeature: false, otherHasUserLine: false };
    expect(shouldTransferStereoSegmentation(options)).toBe(true);
    // The first transfer snapshots an empty counterpart, then creates it.
    // Adding a second polygon must still transfer the updated mask and length.
    expect(shouldTransferStereoSegmentation({
      ...options, otherHasFeature: true, otherHadFeatureBeforeSegmentation: false,
    })).toBe(true);
  });

  it.each([true, undefined])('preserves a counterpart from before the session (%s)', (hadFeature) => {
    expect(shouldTransferStereoSegmentation({
      autoCompute: true,
      otherHasFeature: true,
      otherHadFeatureBeforeSegmentation: hadFeature,
      otherHasUserLine: false,
    })).toBe(false);
  });

  it('preserves a counterpart whose line the user edited during the session', () => {
    expect(shouldTransferStereoSegmentation({
      autoCompute: true,
      otherHasFeature: true,
      otherHadFeatureBeforeSegmentation: false,
      otherHasUserLine: true,
    })).toBe(false);
  });

  it.each([false, true])('honors disabled matching with an existing counterpart: %s', (otherHasFeature) => {
    expect(shouldTransferStereoSegmentation({
      autoCompute: false,
      otherHasFeature,
      otherHadFeatureBeforeSegmentation: false,
      otherHasUserLine: false,
    })).toBe(false);
  });
});

it('tells what the user changed on the other camera from what the last click still writes', () => {
  const mask = (x: number) => segmentationPolygonFeatures([{ exterior: [[x, 0], [x + 9, 0], [x + 9, 4]], holes: [] }], '');
  const track = new Track(1, { begin: 0, end: 0 });
  const state = () => stereoTargetState(track, 0);
  const missing = stereoTargetState(undefined, 0);
  expect(state()).toBe(missing);
  track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 9, 4] });
  const box = state();
  expect(box).not.toBe(missing);
  track.setFeature({ frame: 0 }, mask(0));
  const masked = state();
  expect(masked).not.toBe(box);
  track.setFeature({ frame: 0, bounds: [0, 0, 10, 4] }, headTailFeatures([[0, 2], [9, 2]]));
  expect(state()).toBe(masked);
  track.setFeatureAttribute(0, 'stereo_user_line', true);
  expect(state()).not.toBe(masked);
  track.setFeatureAttribute(0, 'stereo_user_line', false);
  track.setFeature({ frame: 0 }, mask(3));
  expect(state()).not.toBe(masked);
});
