import { ref, watch } from 'vue';

/**
 * Moves the view along with background work, until the user takes it back:
 * with toggle(), or just by going to another frame themselves.
 */
export default function useFollowFrames(currentFrame: () => number, seek: (frame: number) => void) {
  const following = ref(false);
  let latest: number | null = null;
  /** Frames asked for but maybe not displayed yet; video seeks arrive late. */
  let expected = new Set<number>();

  function seekLatest() {
    if (latest === null) return;
    expected.add(latest);
    seek(latest);
  }

  watch(currentFrame, (frame) => {
    if (!following.value) return;
    if (frame === latest) expected = new Set([frame]);
    else if (!expected.has(frame)) following.value = false;
  });

  return {
    following,
    start() {
      latest = null;
      expected = new Set();
      following.value = true;
    },
    show(frame: number) {
      latest = frame;
      if (following.value) seekLatest();
    },
    toggle() {
      following.value = !following.value;
      expected = new Set();
      if (following.value) seekLatest();
    },
    stop() {
      following.value = false;
    },
  };
}
