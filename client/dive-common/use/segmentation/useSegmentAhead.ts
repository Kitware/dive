import { computed, ref } from 'vue';
import type Track from 'vue-media-annotator/track';
import { recordSegmentationTime, estimateSegmentationTime } from './segmentationTiming';
import type { SegmentFrameFunc, SegmentFrameOptions } from './useSegmentInterpolated';

type Point = [number, number];
type Box = [number, number, number, number];

export interface SegmentAheadSettings {
  /** The frame whose annotation the run starts from. */
  start: number;
  /** The last frame that may be segmented. */
  end: number;
  /** Segment every step-th frame; the ones between are interpolated. */
  step: number;
  /** Wait this long after each frame, so it can be checked, paused or corrected. */
  delayMs: number;
}

export interface SegmentAheadResult {
  segmented: number;
  /** Frames that already held an annotation of the user's and were followed as they were. */
  kept: number;
  total: number;
  failed: number;
  lastError: string;
  /** The run ended early: too many failures in a row, or the annotation to follow was removed. */
  stoppedEarly: string;
}

/** This many failures in a row means the object is lost or the service is broken. */
const FAILURES_IN_A_ROW = 5;

/** Every step-th frame after start, up to and including end. */
export function framesAhead(start: number, end: number, step = 1): number[] {
  const frames: number[] = [];
  if (step < 1) return frames;
  for (let frame = start + step; frame <= end; frame += step) frames.push(frame);
  return frames;
}

function ringArea(ring: Point[]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    area += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
  }
  return area / 2;
}

function ringCentroid(ring: Point[]): Point | null {
  const area = ringArea(ring);
  if (Math.abs(area) < 1e-6) return null;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const cross = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    cx += (ring[j][0] + ring[i][0]) * cross;
    cy += (ring[j][1] + ring[i][1]) * cross;
  }
  return [cx / (6 * area), cy / (6 * area)];
}

export function pointInRing([x, y]: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside the polygon and outside its holes. */
function inPolygon(point: Point, rings: Point[][]): boolean {
  return pointInRing(point, rings[0]) && !rings.slice(1).some((hole) => pointInRing(point, hole));
}

/**
 * The middle of the widest stretch of the polygon along the horizontal line
 * through y: a point inside a curved or hollow shape whose centroid is not.
 */
function widestSpanMiddle(rings: Point[][], y: number): Point | null {
  const xs: number[] = [];
  rings.forEach((ring) => {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y)) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
    }
  });
  xs.sort((a, b) => a - b);
  let best: Point | null = null;
  let width = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      best = [(xs[i] + xs[i + 1]) / 2, y];
    }
  }
  return best;
}

/**
 * The point to prompt the next frame with: the centroid of the annotation's
 * largest mask polygon (moved inside it when the shape is curved), or the
 * centre of its box when it has no mask.
 */
export function annotationCentroid(track: Track | undefined, frame: number): Point | null {
  const feature = track?.getFeature(frame)[0];
  if (!track || !feature) return null;
  const polygons = feature.keyframe ? track.getPolygonFeatures(frame)
    .map(({ geometry }) => geometry.coordinates.map((ring) => ring.map(([x, y]) => [x, y] as Point)))
    .filter((rings) => rings[0]?.length >= 3) : [];
  if (polygons.length) {
    const rings = polygons.reduce((a, b) => (Math.abs(ringArea(b[0])) > Math.abs(ringArea(a[0])) ? b : a));
    const centroid = ringCentroid(rings[0]);
    if (centroid && inPolygon(centroid, rings)) return centroid;
    const ys = rings[0].map(([, y]) => y);
    const middle = centroid ?? [0, (Math.min(...ys) + Math.max(...ys)) / 2];
    const inside = widestSpanMiddle(rings, middle[1]);
    if (inside) return inside;
  }
  if (!feature.bounds) return null;
  const [x0, y0, x1, y1] = feature.bounds;
  return [(x0 + x1) / 2, (y0 + y1) / 2];
}

/**
 * Follows a track's annotation forward through the frames, one at a time: each
 * frame is segmented from the centroid of the annotation on the frame before,
 * so a correction made while the run waits or is paused steers what follows.
 */
export default function useSegmentAhead() {
  const total = ref(0);
  const done = ref(0);
  const frame = ref<number | null>(null);
  const paused = ref(false);
  const delayMs = ref(0);
  const active = ref<symbol | null>(null);
  /** Wakes a run waiting out its delay or a pause. */
  let wake: (() => void) | null = null;

  const progress = computed(() => {
    if (!active.value) return null;
    const left = total.value - done.value;
    const segmenting = estimateSegmentationTime(left);
    return {
      done: done.value,
      total: total.value,
      frame: frame.value,
      paused: paused.value,
      remainingMs: segmenting === null ? null : segmenting + left * delayMs.value,
    };
  });

  function untilWoken() {
    return new Promise<void>((resolve) => { wake = resolve; });
  }

  function nudge() {
    const resolve = wake;
    wake = null;
    resolve?.();
  }

  function cancel() {
    active.value = null;
    paused.value = false;
    nudge();
  }

  function pause() {
    if (active.value) paused.value = true;
  }

  function resume() {
    paused.value = false;
    nudge();
  }

  function togglePause() {
    if (paused.value) resume();
    else pause();
  }

  async function run(
    target: { camera: string; trackId: number } & SegmentAheadSettings,
    getTrack: () => Track | undefined,
    segmentFrame: SegmentFrameFunc,
    options: Omit<SegmentFrameOptions, 'cancelled'> & {
      /**
       * segmentFrame records its own segmentation times, because it also spends
       * time on other things (putting a video frame on screen) that must not count.
       */
      timesRecorded?: boolean;
    },
    onSegmented?: (frame: number) => void,
  ): Promise<SegmentAheadResult | null> {
    const frames = framesAhead(target.start, target.end, target.step);
    if (active.value || !frames.length) return null;
    const token = Symbol('segment ahead');
    active.value = token;
    const cancelled = () => active.value !== token;
    const result: SegmentAheadResult = {
      segmented: 0, kept: 0, total: frames.length, failed: 0, lastError: '', stoppedEarly: '',
    };
    total.value = frames.length;
    done.value = 0;
    frame.value = null;
    paused.value = false;
    delayMs.value = Math.max(0, target.delayMs);
    const { write, timesRecorded, ...frameOptions } = options;

    /** Waits out the delay, then for as long as the run is paused. */
    async function between() {
      if (delayMs.value > 0 && !cancelled()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => { wake = null; resolve(); }, delayMs.value);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      while (paused.value && !cancelled()) {
        // eslint-disable-next-line no-await-in-loop
        await untilWoken();
      }
    }

    /** Segments one frame from the annotation on `from`; false when the run must stop. */
    async function segment(frameNum: number, from: number): Promise<'applied' | 'kept'> {
      const track = getTrack();
      if (!track) throw new Error('The track was removed.');
      const previous = track.getFeature(from)[0];
      const centroid = annotationCentroid(track, from);
      if (!previous || !centroid) throw new Error(`The annotation on frame ${from} was removed.`);
      const [existing] = track.getFeature(frameNum);
      if (existing?.keyframe) {
        // The user's own annotation: follow it as it is, giving it a mask if it has none.
        if (track.getPolygonFeatures(frameNum).length || !options.mask || !existing.bounds) return 'kept';
        const status = await segmentFrame({
          camera: target.camera, trackId: target.trackId, frameNum, source: 'box', bounds: [...existing.bounds] as Box,
        }, { ...frameOptions, write, cancelled });
        return status === 'applied' ? 'applied' : 'kept';
      }
      // Geometry can only be stored on a keyframe: start one with the box the
      // object had, which the mask then replaces.
      const placeholder = [...(previous.bounds ?? existing?.bounds ?? [
        centroid[0], centroid[1], centroid[0] + 1, centroid[1] + 1,
      ])] as Box;
      const interpolate = target.step > 1 || !!previous.interpolate;
      // With a step, the frames skipped between the two are interpolated.
      const interpolateFrom = target.step > 1 && previous.keyframe && !previous.interpolate;
      write(() => {
        if (interpolateFrom) {
          track.setFeature({ frame: from, keyframe: true, interpolate: true });
        }
        track.setFeature({
          frame: frameNum, keyframe: true, bounds: placeholder, interpolate,
        });
      });
      const isPlaceholder = () => {
        const feature = getTrack()?.getFeature(frameNum)[0];
        return !!feature?.keyframe && !feature.geometry?.features.length
          && !!feature.bounds && feature.bounds.every((v, i) => v === Math.round(placeholder[i]));
      };
      try {
        const started = performance.now();
        const status = await segmentFrame({
          camera: target.camera, trackId: target.trackId, frameNum, source: 'points', points: [centroid],
        }, { ...frameOptions, write, cancelled });
        if (status === 'applied') {
          if (!timesRecorded) recordSegmentationTime(performance.now() - started);
          return 'applied';
        }
        // Edited meanwhile: what the user left there is what to follow.
        if (isPlaceholder()) throw new Error('The frame changed while it was being segmented.');
        return 'kept';
      } catch (err) {
        if (isPlaceholder()) {
          write(() => {
            const current = getTrack();
            current?.deleteFeature(frameNum);
            // Nothing to interpolate towards any more: put the frame before back as it was.
            const before = current?.getFeature(from)[0];
            if (interpolateFrom && before?.keyframe && before.interpolate) {
              current?.setFeature({ frame: from, keyframe: true, interpolate: false });
            }
          });
        }
        throw err;
      }
    }

    let from = target.start;
    let failuresInARow = 0;
    try {
      for (let i = 0; i < frames.length && !cancelled(); i += 1) {
        if (i > 0) {
          // eslint-disable-next-line no-await-in-loop
          await between();
          if (cancelled()) break;
        }
        const frameNum = frames[i];
        frame.value = frameNum;
        try {
          // eslint-disable-next-line no-await-in-loop
          const outcome = await segment(frameNum, from);
          if (cancelled()) break;
          if (outcome === 'applied') result.segmented += 1;
          else result.kept += 1;
          from = frameNum;
          failuresInARow = 0;
          onSegmented?.(frameNum);
        } catch (err) {
          if (cancelled()) break;
          result.failed += 1;
          result.lastError = err instanceof Error ? err.message : String(err);
          if (/was removed/.test(result.lastError)) {
            result.stoppedEarly = result.lastError;
            break;
          }
          failuresInARow += 1;
          if (failuresInARow >= FAILURES_IN_A_ROW) {
            result.stoppedEarly = `${FAILURES_IN_A_ROW} frames in a row failed, so the object is probably lost.`;
            break;
          }
        }
        done.value = i + 1;
      }
      return cancelled() ? null : result;
    } finally {
      if (!cancelled()) {
        active.value = null;
        paused.value = false;
      }
    }
  }

  return {
    progress, run, cancel, pause, resume, togglePause,
  };
}
