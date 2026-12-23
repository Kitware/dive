import { ref } from 'vue';

const SAMPLE_LIMIT = 5;

const samples = ref<number[]>([]);
/** The first request after a (re)load also pays for loading the model. */
let loaded = false;

/** Note how long one frame took to segment from a box, model ready to result stored. */
export function recordSegmentationTime(ms: number) {
  if (!loaded) {
    loaded = true;
    return;
  }
  samples.value = [...samples.value, ms].slice(-SAMPLE_LIMIT);
}

/** The model or device changed: earlier timings say nothing about the next ones. */
export function resetSegmentationTimes() {
  loaded = false;
  samples.value = [];
}

/** Expected time for this many frames, or null until one has been timed. */
export function estimateSegmentationTime(frames: number): number | null {
  if (!samples.value.length) return null;
  const sorted = [...samples.value].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] * frames;
}

export function formatEstimate(ms: number): string {
  if (ms < 60000) return 'less than a minute';
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `about ${minutes} min`;
  const rest = minutes % 60;
  return `about ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`;
}
