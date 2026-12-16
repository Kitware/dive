import type Track from 'vue-media-annotator/track';
import { STEREO_USER_LINE_ATTR } from 'dive-common/use/stereo/useStereoOnnxTransfer';

/** What Track.invalidateMeasurement() may remove or change. */
const MEASUREMENT_ATTRS = [
  'length', 'curved_length', 'straight_length', 'curvature_ratio', 'avg_length', 'midpoint_x', 'midpoint_y',
  'midpoint_z', 'midpoint_range', 'stereo_rms', 'measurement_stale',
];

const featureOf = (track: Track | undefined, frameNum: number) => track?.getFeature(frameNum)[0];
const hasUserLine = (track: Track | undefined, frameNum: number) => (
  featureOf(track, frameNum)?.attributes?.[STEREO_USER_LINE_ATTR] === true);
const lineOf = (track: Track | undefined, frameNum: number) => JSON.stringify(
  track?.getFeatureGeometry(frameNum, { type: 'LineString' }).map((f) => f.geometry) ?? [],
);

/**
 * Remembers which cameras of a stereo pair had an existing head/tail line moved
 * by a re-segmentation. A counterpart that does not follow is left as it is, so
 * until it is segmented too (or its line is the user's) the two lines describe
 * different masks and must not be measured against each other.
 */
export default function resegmentedLines() {
  const moved = new Map<string, Set<string>>();
  /** The pair before the segmentation in progress, for a reset to go back to. */
  const before = new Map<string, {
    moved: Set<string>; line: string; attributes: Record<string, unknown>; fishLength?: number;
  }>();
  const keyOf = (trackId: number, frameNum: number) => `${trackId}:${frameNum}`;

  return {
    /** A click segmented one camera; only a segmentation's first click counts. */
    begin(trackId: number, frameNum: number, otherTrack: Track | undefined) {
      const key = keyOf(trackId, frameNum);
      if (before.has(key)) return;
      const feature = featureOf(otherTrack, frameNum);
      before.set(key, {
        moved: new Set(moved.get(key)),
        line: lineOf(otherTrack, frameNum),
        attributes: { ...feature?.attributes },
        fishLength: feature?.fishLength,
      });
    },
    /** Whether the segmentation can still be reset, i.e. is not committed. */
    pending(trackId: number, frameNum: number) {
      return before.has(keyOf(trackId, frameNum));
    },
    /** A re-segmentation moved this camera's existing line. */
    mark(trackId: number, frameNum: number, camera: string) {
      const key = keyOf(trackId, frameNum);
      moved.set(key, (moved.get(key) ?? new Set()).add(camera));
    },
    /** Whether this camera's line was moved by segmenting that camera itself. */
    hasMoved(trackId: number, frameNum: number, camera: string) {
      return moved.get(keyOf(trackId, frameNum))?.has(camera) ?? false;
    },
    /** Whether the pair can be measured after a segmentation on `camera`. */
    measurable(trackId: number, frameNum: number, camera: string, otherCamera: string, otherTrack: Track | undefined) {
      const cameras = moved.get(keyOf(trackId, frameNum));
      return hasUserLine(otherTrack, frameNum) || !cameras?.has(camera) || cameras.has(otherCamera);
    },
    /**
     * The segmented camera is back as it was: so is the other's measurement.
     * True when the user redrew the other line meanwhile, to measure it anew.
     */
    reset(trackId: number, frameNum: number, otherTrack: Track | undefined) {
      const key = keyOf(trackId, frameNum);
      const saved = before.get(key);
      before.delete(key);
      if (!saved) return false;
      moved.set(key, saved.moved);
      const feature = featureOf(otherTrack, frameNum);
      if (!otherTrack || !feature?.keyframe) return false;
      if (lineOf(otherTrack, frameNum) !== saved.line) {
        otherTrack.invalidateMeasurement(frameNum);
        return hasUserLine(otherTrack, frameNum);
      }
      const attributes = { ...feature.attributes };
      MEASUREMENT_ATTRS.forEach((name) => {
        if (name in saved.attributes) attributes[name] = saved.attributes[name];
        else delete attributes[name];
      });
      otherTrack.setFeature({ frame: frameNum, attributes, fishLength: saved.fishLength });
      return false;
    },
    /** The pair agrees again: a line was edited by hand or carried across. */
    forget(trackId: number, frameNum: number) {
      moved.delete(keyOf(trackId, frameNum));
    },
    /** Pending segmentations were committed: pairs that both followed start over. */
    settle() {
      before.clear();
      moved.forEach((cameras, key) => { if (cameras.size > 1) moved.delete(key); });
    },
    clear() { moved.clear(); before.clear(); },
  };
}
