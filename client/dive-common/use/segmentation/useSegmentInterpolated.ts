import { computed, ref } from 'vue';
import type Track from 'vue-media-annotator/track';
import type { NewAnnotationGeometryParams } from 'dive-common/use/useModeManager';
import { sameInterpolatedBox } from 'dive-common/use/populateAnnotation';
import { estimateSegmentationTime } from './segmentationTiming';

type Box = [number, number, number, number];

export interface SegmentFrameOptions {
  mask: boolean;
  points: boolean;
  /** Makes each change to the annotation, so the run can be undone apart from other edits. */
  write: (apply: () => void) => void;
  /** True once the run was cancelled: a result still on its way must be dropped. */
  cancelled: () => boolean;
}

/**
 * Segments one frame of a run: from its box (an interpolated frame of
 * "Segment gap") or from points (the frame ahead of "Segment ahead").
 * Rejects when that frame could not be segmented.
 */
export type SegmentFrameFunc = (
  params: Extract<NewAnnotationGeometryParams, { source: 'box' | 'points' }>,
  options: SegmentFrameOptions,
) => Promise<'applied' | 'changed'>;

export interface SegmentInterpolatedResult {
  segmented: number;
  total: number;
  failed: number;
  lastError: string;
  /** Too many frames in a row failed, so the rest were not tried. */
  gaveUp: boolean;
}

/** A frame edited while it was being segmented is tried again, this many times in all. */
const FRAME_ATTEMPTS = 3;
/** This many failures in a row means the service is broken, not that one frame was hard. */
const FAILURES_IN_A_ROW = 5;

/**
 * The keyframes either side of the interpolated stretch at a frame. On a
 * keyframe that is the stretch leading up to it, as when it was just drawn,
 * or else the one after it.
 */
export function interpolatedRange(track: Track | undefined, frame: number): [number, number] | null {
  if (!track) return null;
  const [real, lower, upper] = track.getFeature(frame);
  if (!real) return null;
  if (!real.keyframe) return lower && upper ? [lower.frame, upper.frame] : null;
  const previous = frame > 0 ? track.getPreviousKeyframe(frame - 1) : undefined;
  if (previous !== undefined && frame - previous > 1 && track.getFeature(frame - 1)[0]) return [previous, frame];
  const next = track.getNextKeyframe(frame + 1);
  if (next !== undefined && next - frame > 1 && track.getFeature(frame + 1)[0]) return [frame, next];
  return null;
}

/** Every step-th frame strictly between two keyframes. */
export function framesBetween([first, last]: [number, number], step = 1): number[] {
  const frames: number[] = [];
  for (let frame = first + step; frame < last; frame += step) frames.push(frame);
  return frames;
}

/** Segments the frames interpolated between two keyframes, one at a time, on request. */
export default function useSegmentInterpolated() {
  const total = ref(0);
  const done = ref(0);
  const active = ref<symbol | null>(null);

  const progress = computed(() => (active.value ? {
    done: done.value,
    total: total.value,
    remainingMs: estimateSegmentationTime(total.value - done.value),
  } : null));

  function cancel() {
    active.value = null;
  }

  async function run(
    target: { camera: string; trackId: number; frames: number[] },
    getTrack: () => Track | undefined,
    segmentFrame: SegmentFrameFunc,
    options: Omit<SegmentFrameOptions, 'cancelled'>,
    onSegmented?: (frame: number) => void,
  ): Promise<SegmentInterpolatedResult | null> {
    if (active.value || !target.frames.length) return null;
    const token = Symbol('segment interpolated frames');
    active.value = token;
    const cancelled = () => active.value !== token;
    const result: SegmentInterpolatedResult = {
      segmented: 0, total: target.frames.length, failed: 0, lastError: '', gaveUp: false,
    };
    total.value = target.frames.length;
    done.value = 0;
    // Each finished frame becomes a keyframe with a whole-pixel box, which
    // nudges the boxes after it. Keep the ones the run started from.
    const planned = new Map(target.frames.map((frame) => [frame, getTrack()?.getFeature(frame)[0]?.bounds]));
    let failuresInARow = 0;

    async function segment(frameNum: number) {
      for (let attempt = 0; attempt < FRAME_ATTEMPTS && !cancelled(); attempt += 1) {
        const feature = getTrack()?.getFeature(frameNum)[0];
        // Drawn by the user, or no longer interpolated, since the run started.
        if (!feature?.bounds || feature.keyframe) return;
        const original = planned.get(frameNum);
        // A neighbouring keyframe the user moved meanwhile takes this box with it.
        const bounds = [...(original && sameInterpolatedBox(original, feature.bounds)
          ? original : feature.bounds)] as Box;
        // eslint-disable-next-line no-await-in-loop
        const status = await segmentFrame({
          camera: target.camera, trackId: target.trackId, frameNum, interpolated: true, source: 'box', bounds,
        }, { ...options, cancelled });
        if (status === 'applied') {
          result.segmented += 1;
          if (!cancelled()) onSegmented?.(frameNum);
          return;
        }
      }
    }

    try {
      for (let i = 0; i < target.frames.length && !cancelled() && getTrack(); i += 1) {
        try {
          // One at a time: no request waits out its timeout behind the others,
          // and a click made meanwhile waits for one frame at most.
          // eslint-disable-next-line no-await-in-loop
          await segment(target.frames[i]);
          failuresInARow = 0;
        } catch (err) {
          if (cancelled()) break;
          result.failed += 1;
          result.lastError = err instanceof Error ? err.message : String(err);
          failuresInARow += 1;
          if (failuresInARow >= FAILURES_IN_A_ROW) {
            result.gaveUp = true;
            break;
          }
        }
        if (!cancelled()) done.value = i + 1;
      }
      return cancelled() ? null : result;
    } finally {
      if (!cancelled()) active.value = null;
    }
  }

  return { progress, run, cancel };
}
