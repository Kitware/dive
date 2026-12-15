/**
 * Remembers which cameras of a stereo pair had an existing head/tail line moved
 * by a re-segmentation. A counterpart that already existed is left as it is, so
 * until it is segmented too (or its line is the user's) the two lines describe
 * different masks and must not be measured against each other.
 */
export default function resegmentedLines() {
  const moved = new Map<string, Set<string>>();
  const keyOf = (trackId: number, frameNum: number) => `${trackId}:${frameNum}`;

  return {
    /** A re-segmentation moved this camera's existing line. */
    mark(trackId: number, frameNum: number, camera: string) {
      const key = keyOf(trackId, frameNum);
      moved.set(key, (moved.get(key) ?? new Set()).add(camera));
    },
    /** Whether the pair can be measured after a segmentation on `camera`. */
    measurable(trackId: number, frameNum: number, camera: string, otherCamera: string, otherHasUserLine: boolean) {
      const cameras = moved.get(keyOf(trackId, frameNum));
      return otherHasUserLine || !cameras?.has(camera) || cameras.has(otherCamera);
    },
    /** This camera's line was put back; true when it had been moved. */
    unmark(trackId: number, frameNum: number, camera: string) {
      return moved.get(keyOf(trackId, frameNum))?.delete(camera) ?? false;
    },
    /** The pair agrees again: a line was edited by hand or carried across. */
    forget(trackId: number, frameNum: number) {
      moved.delete(keyOf(trackId, frameNum));
    },
    /** A segmentation was committed: once both sides followed, start over. */
    settle(trackId: number, frameNum: number) {
      const key = keyOf(trackId, frameNum);
      if ((moved.get(key)?.size ?? 0) > 1) moved.delete(key);
    },
    clear() { moved.clear(); },
  };
}
