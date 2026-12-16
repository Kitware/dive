import type Track from 'vue-media-annotator/track';

/** What Track.invalidateMeasurement() may remove or change. */
const MEASUREMENT_ATTRS = [
  'length', 'curved_length', 'straight_length', 'curvature_ratio', 'avg_length', 'midpoint_x', 'midpoint_y',
  'midpoint_z', 'midpoint_range', 'stereo_rms', 'measurement_stale',
];

function measurementOf(track: Track, frameNum: number) {
  const feature = track.getFeature(frameNum)[0];
  const values = Object.fromEntries(MEASUREMENT_ATTRS
    .filter((name) => feature?.attributes?.[name] !== undefined)
    .map((name) => [name, feature?.attributes?.[name]]));
  return { values, fishLength: feature?.fishLength };
}

/** The measurement and the line it belongs to, to tell whether either changed. */
function measuredState(track: Track, frameNum: number) {
  return JSON.stringify([measurementOf(track, frameNum), track.getFeatureGeometry(frameNum, { type: 'LineString' })]);
}

/**
 * Remembers which cameras of a stereo pair had an existing head/tail line moved
 * by a re-segmentation. A counterpart that already existed is left as it is, so
 * until it is segmented too (or its line is the user's) the two lines describe
 * different masks and must not be measured against each other.
 */
export default function resegmentedLines() {
  /** Cameras moved on each detection, and whether that move was committed. */
  const moved = new Map<string, Map<string, boolean>>();
  /** Measurements cleared since the last commit, for a reset to put back. */
  const cleared = new Map<string, Map<string, { before: ReturnType<typeof measurementOf>; after: string }>>();
  const keyOf = (trackId: number, frameNum: number) => `${trackId}:${frameNum}`;

  function restoreLength(trackId: number, frameNum: number, camera: string, track: Track | undefined) {
    const saved = cleared.get(keyOf(trackId, frameNum))?.get(camera);
    cleared.get(keyOf(trackId, frameNum))?.delete(camera);
    // Anything measured, entered or redrawn since then is newer.
    if (!saved || !track || measuredState(track, frameNum) !== saved.after) return;
    const attributes = { ...track.getFeature(frameNum)[0]?.attributes };
    MEASUREMENT_ATTRS.forEach((name) => { delete attributes[name]; });
    track.setFeature({
      frame: frameNum, attributes: { ...attributes, ...saved.before.values }, fishLength: saved.before.fishLength,
    });
  }

  return {
    /** A re-segmentation moved this camera's existing line. */
    mark(trackId: number, frameNum: number, camera: string) {
      const key = keyOf(trackId, frameNum);
      const cameras = moved.get(key) ?? new Map<string, boolean>();
      moved.set(key, cameras);
      if (!cameras.has(camera)) cameras.set(camera, false);
    },
    /** Whether the pair can be measured after a segmentation on `camera`. */
    measurable(trackId: number, frameNum: number, camera: string, otherCamera: string, otherHasUserLine: boolean) {
      const cameras = moved.get(keyOf(trackId, frameNum));
      return otherHasUserLine || !cameras?.has(camera) || cameras.has(otherCamera);
    },
    /**
     * Drop the measurement of a camera whose line no longer matches the other's,
     * keeping it for a reset. True when there was a length and it is gone.
     */
    clearLength(trackId: number, frameNum: number, camera: string, track: Track | undefined) {
      if (!track?.getFeature(frameNum)[0]?.keyframe) return false;
      const key = keyOf(trackId, frameNum);
      const hasLength = () => {
        const { values, fishLength } = measurementOf(track, frameNum);
        return (values.length ?? fishLength ?? null) !== null;
      };
      const had = hasLength();
      const cameras = cleared.get(key) ?? new Map();
      cleared.set(key, cameras);
      // Clearing again on the next click must not replace the original.
      const repeated = cameras.get(camera)?.after === measuredState(track, frameNum);
      const before = measurementOf(track, frameNum);
      track.invalidateMeasurement(frameNum);
      if (!repeated) cameras.set(camera, { before, after: measuredState(track, frameNum) });
      return had && !hasLength();
    },
    /**
     * A reset put `camera`'s line back to the last commit. Puts the other
     * camera's measurement back too; true when the pair should be measured again.
     */
    reset(
      trackId: number,
      frameNum: number,
      camera: string,
      otherCamera: string | undefined,
      otherTrack: Track | undefined,
      otherHasUserLine: boolean,
    ) {
      if (otherCamera) restoreLength(trackId, frameNum, otherCamera, otherTrack);
      const cameras = moved.get(keyOf(trackId, frameNum));
      if (!cameras?.has(camera)) return false;
      // A move that was committed earlier is not undone by this reset.
      if (!cameras.get(camera)) cameras.delete(camera);
      if (otherHasUserLine || cameras.size !== 1) return true;
      otherTrack?.invalidateMeasurement(frameNum);
      return false;
    },
    /** The pair agrees again: a line was edited by hand or carried across. */
    forget(trackId: number, frameNum: number) {
      moved.delete(keyOf(trackId, frameNum));
      cleared.delete(keyOf(trackId, frameNum));
    },
    /** A segmentation was committed: once both sides followed, start over. */
    settle(trackId: number, frameNum: number) {
      const key = keyOf(trackId, frameNum);
      const cameras = moved.get(key);
      cleared.delete(key);
      if (!cameras) return;
      if (cameras.size > 1) moved.delete(key);
      else cameras.forEach((_committed, camera) => cameras.set(camera, true));
    },
    clear() { moved.clear(); cleared.clear(); },
  };
}
