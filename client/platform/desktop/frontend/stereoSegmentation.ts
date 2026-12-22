import type Track from 'vue-media-annotator/track';
import { STEREO_USER_LINE_ATTR } from 'dive-common/use/stereo/useStereoOnnxTransfer';

/** Only refresh a counterpart created by this interactive segmentation session. */
export default function shouldTransferStereoSegmentation(options: {
  autoCompute: boolean;
  otherHasFeature: boolean;
  otherHadFeatureBeforeSegmentation?: boolean;
  otherHasUserLine: boolean;
}): boolean {
  return options.autoCompute && (!options.otherHasFeature
    || (options.otherHadFeatureBeforeSegmentation === false && !options.otherHasUserLine));
}

/**
 * What a transfer is about to replace on the other camera, to tell whether the
 * user changed it while the service was working. The line is left out: the
 * previous click's head/tail pass may still be writing it.
 */
export function stereoTargetState(track: Track | undefined, frameNum: number) {
  const feature = track?.getFeature(frameNum)[0];
  if (!feature) return '';
  return JSON.stringify([
    feature.geometry?.features.filter((f) => f.geometry.type === 'Polygon').map((f) => f.geometry.coordinates) ?? [],
    feature.attributes?.[STEREO_USER_LINE_ATTR] === true,
  ]);
}
