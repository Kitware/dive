import type { DatasetConfig } from 'dive-common/apispec';
import { parseFrameTimestamp } from 'dive-common/frameTimestamp';
import { resolveConfidenceThreshold } from 'dive-common/typeHierarchy';
import { DefaultConfidence } from 'vue-media-annotator/BaseFilterControls';
import type { TrackData } from 'vue-media-annotator/track';
import { visibleFrames } from 'vue-media-annotator/visibleFrames';
import { countedFrames, SuppressionSettings } from './suppression';

export interface StatisticsDataset {
  config: DatasetConfig;
  tracks: Iterable<TrackData>;
  sequenceId?: string;
  sequenceName?: string;
}
export interface CountRow {
  key: string;
  name: string;
  value: string;
  scope: string;
  count: number;
}
type Range = [begin: number, end: number];

/** One dataset (a whole rig when it has several cameras) with the spans its qualifying tracks are visible. */
export interface SequenceTracks {
  id: string;
  name: string;
  timestamp?: number;
  duration: number;
  unit: 's' | 'frames';
  /** Frames per unit of duration in the sequence's first camera, which the viewer opens on. */
  framesPerUnit: number;
  /** Last frame of that camera. */
  lastFrame: number;
  cameraCount: number;
  annotatedExtent: boolean;
  /** Visible spans of each track, per qualifying type; a track ID shared by cameras is one track. */
  tracks: Map<string, Range[]>[];
}
export interface TypeSummary {
  name: string;
  count: number;
  /** The most tracks visible at once. */
  maxN: number;
  /** The first frame showing that many, in the first camera. */
  frame: number;
}
/** Counts for one dataset, over the selected types. */
export interface SequenceSummary extends Omit<TypeSummary, 'name'> {
  types: TypeSummary[];
}
export interface TimelinePoint {
  x: number;
  y: number;
  /** Frames of the first camera this point covers; a long sequence has several per point. */
  meta: { frame: number; lastFrame: number };
}
export interface TimelineSeries {
  name: string;
  points: TimelinePoint[];
}
export interface ReviewStatistics {
  categories: CountRow[];
  attributes: CountRow[];
  sequences: SequenceTracks[];
  trackCount: number;
}

const UNCLASSIFIED = '(unclassified)';
/** Most points on a timeline; shorter sequences get one per frame. */
export const TIMELINE_BINS = 1000;

/** Rounded so that cameras at different frame rates agree on when one frame ends and the next begins. */
function toTime(frame: number, framesPerUnit: number): number {
  return Math.round((frame / framesPerUnit) * 1e6) / 1e6;
}

/**
 * Suppressed detections are left out as in the annotator's counts, and so is a track with no
 * others. Attributes still list them, since a suppressed flag is itself an attribute.
 */
export function buildReviewStatistics(
  datasets: Iterable<StatisticsDataset>,
  suppression: SuppressionSettings = {},
): ReviewStatistics {
  const categories = new Map<string, CountRow>();
  const attributes = new Map<string, CountRow>();
  const sequences: SequenceTracks[] = [];
  let trackCount = 0;
  function increment(map: Map<string, CountRow>, name: string, value = '', scope = '') {
    const key = JSON.stringify([name, value, scope]);
    const row = map.get(key) ?? {
      key, name, value, scope, count: 0,
    };
    row.count += 1;
    map.set(key, row);
  }
  function countAttributes(values: Record<string, unknown> | undefined, scope: string) {
    Object.entries(values ?? {}).forEach(([name, value]) => {
      // userAttributes contains schema metadata, not annotation values.
      if (name !== 'userAttributes' && value !== null && value !== undefined) {
        increment(attributes, name, typeof value === 'object' ? JSON.stringify(value) : String(value), scope);
      }
    });
  }
  const groups = new Map<string, StatisticsDataset[]>();
  Array.from(datasets).forEach((dataset) => {
    const id = dataset.sequenceId ?? dataset.config.id;
    groups.set(id, [...(groups.get(id) ?? []), dataset]);
  });
  groups.forEach((cameras, id) => {
    const seconds = cameras.every(({ config }) => Number.isFinite(config.fps) && config.fps > 0);
    const intervals = new Map<string, Map<string, Range[]>>();
    let duration = 0;
    let timestamp: number | undefined;
    let firstCameraLastFrame = 0;
    cameras.forEach(({ config, tracks: cameraTracks }, cameraIndex) => {
      const filters = config.confidenceFilters ?? { default: DefaultConfidence };
      const tracks = Array.from(cameraTracks);
      const qualifies = ([name, confidence]: [string, number]) => Number.isFinite(confidence)
        && confidence >= resolveConfidenceThreshold(filters, name);
      const spansOf = countedFrames(tracks, (track) => track.confidencePairs.find(qualifies)?.[0], suppression);
      let lastFrame = Math.max(0, config.imageData.length - 1);
      let count = 0;
      tracks.forEach((track) => {
        const drawn = visibleFrames(track);
        lastFrame = Math.max(lastFrame, drawn[drawn.length - 1][1]);
        const types = new Set(track.confidencePairs.filter(qualifies).map(([name]) => name));
        if (!types.size && track.confidencePairs.length) return;
        countAttributes(track.attributes, 'Track');
        track.features.forEach((feature) => countAttributes(feature.attributes, 'Detection'));
        const spans = spansOf(track);
        if (!spans.length) return;
        types.forEach((name) => increment(categories, name));
        if (!types.size) increment(categories, UNCLASSIFIED);
        const key = JSON.stringify(track.id);
        const byType = intervals.get(key) ?? new Map<string, Range[]>();
        const divisor = seconds ? config.fps : 1;
        const ranges = spans.map(([begin, end]): Range => [toTime(begin, divisor), toTime(end + 1, divisor)]);
        const qualifyingTypes = types.size ? [...types] : [UNCLASSIFIED];
        qualifyingTypes.forEach((type) => byType.set(type, [...(byType.get(type) ?? []), ...ranges]));
        intervals.set(key, byType);
        count += 1;
      });
      duration = Math.max(duration, (lastFrame + 1) / (seconds ? config.fps : 1));
      if (cameraIndex === 0) firstCameraLastFrame = lastFrame;
      config.imageData.forEach((image) => {
        const time = image.timestamp ?? parseFrameTimestamp(image.filename);
        if (time !== undefined && Number.isFinite(time)) timestamp = Math.min(timestamp ?? time, time);
      });
      timestamp ??= parseFrameTimestamp(config.name);
      trackCount += count;
    });
    timestamp ??= parseFrameTimestamp(cameras[0].sequenceName ?? '');
    sequences.push({
      id,
      name: cameras[0].sequenceName ?? cameras[0].config.name,
      timestamp,
      duration,
      unit: seconds ? 's' : 'frames',
      framesPerUnit: seconds ? cameras[0].config.fps : 1,
      lastFrame: firstCameraLastFrame,
      cameraCount: cameras.length,
      annotatedExtent: cameras.some(({ config }) => !config.imageData.length),
      tracks: [...intervals.values()],
    });
  });
  const sorted = (rows: Map<string, CountRow>) => [...rows.values()]
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  sequences.sort((a, b) => {
    if (a.timestamp !== undefined && b.timestamp !== undefined) {
      return b.timestamp - a.timestamp || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
    }
    if (a.timestamp !== undefined) return -1;
    if (b.timestamp !== undefined) return 1;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
  return {
    categories: sorted(categories), attributes: sorted(attributes), sequences, trackCount,
  };
}

type Step = [time: number, active: number];

/** How many tracks are visible from each time a track appears or disappears. */
function countSteps(tracks: Range[][]): Step[] {
  const changes = new Map<number, number>();
  const change = (time: number, by: number) => changes.set(time, (changes.get(time) ?? 0) + by);
  tracks.forEach((ranges) => {
    // One track seen by several cameras at once is still one track.
    let end = -1;
    ranges.slice().sort((a, b) => a[0] - b[0]).forEach(([begin, nextEnd]) => {
      if (begin > end) {
        if (end >= 0) change(end, -1);
        change(begin, 1);
      }
      end = Math.max(end, nextEnd);
    });
    if (end >= 0) change(end, -1);
  });
  let active = 0;
  return [...changes].sort(([a], [b]) => a - b).map(([time, by]): Step => {
    active += by;
    return [time, active];
  });
}

/** The first camera's frame on screen at a time in the sequence. */
function frameAt(sequence: Pick<SequenceTracks, 'framesPerUnit' | 'lastFrame'>, time: number): number {
  return Math.min(sequence.lastFrame, Math.max(0, Math.floor(time * sequence.framesPerUnit + 1e-3)));
}

/** Spans of the tracks carrying any selected type (every type when none is), overall and per type. */
function selectRanges(sequence: SequenceTracks, selected: readonly string[]) {
  const wanted = new Set(selected);
  const all: Range[][] = [];
  const byType = new Map<string, Range[][]>();
  sequence.tracks.forEach((track) => {
    const matching = [...track].filter(([type]) => !wanted.size || wanted.has(type));
    if (!matching.length) return;
    all.push(matching.flatMap(([, ranges]) => ranges));
    matching.forEach(([type, ranges]) => {
      const tracks = byType.get(type);
      if (tracks) tracks.push(ranges);
      else byType.set(type, [ranges]);
    });
  });
  return { all, byType };
}

/** Track count and MaxN of a sequence and of each of its types, limited to `selected` types if any. */
export function summarizeSequence(sequence: SequenceTracks, selected: readonly string[] = []): SequenceSummary {
  function summarize(tracks: Range[][]) {
    let maxN = 0;
    let time = 0;
    countSteps(tracks).forEach(([begin, active]) => {
      if (active > maxN) {
        maxN = active;
        time = begin;
      }
    });
    return { count: tracks.length, maxN, frame: frameAt(sequence, time) };
  }
  const { all, byType } = selectRanges(sequence, selected);
  return {
    ...summarize(all),
    types: [...byType].map(([name, tracks]) => ({ name, ...summarize(tracks) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

/** Step series of the tracks visible over a sequence, one per type; each point holds its span's peak. */
export function sequenceTimeline(sequence: SequenceTracks, selected: readonly string[] = []): TimelineSeries[] {
  const { duration } = sequence;
  const bins = Math.max(1, Math.min(TIMELINE_BINS, Math.ceil(duration * sequence.framesPerUnit - 1e-3)));
  // Rounding must not push an edge that lands on a bin boundary into the next bin.
  function binEdge(time: number) {
    const edge = (time / duration) * bins;
    const whole = Math.round(edge);
    return Math.abs(edge - whole) < 1e-2 ? whole : edge;
  }
  function pointsOf(tracks: Range[][]): TimelinePoint[] {
    const peaks = new Array<number>(bins).fill(0);
    const steps = countSteps(tracks);
    steps.forEach(([begin, active], index) => {
      if (!active) return;
      const last = Math.min(bins, Math.ceil(binEdge(steps[index + 1]?.[0] ?? duration)));
      for (let bin = Math.floor(binEdge(begin)); bin < last; bin += 1) peaks[bin] = Math.max(peaks[bin], active);
    });
    const points = peaks.map((y, bin): TimelinePoint => {
      const x = (bin / bins) * duration;
      const frame = frameAt(sequence, x);
      const next = frameAt(sequence, ((bin + 1) / bins) * duration);
      const lastFrame = bin === bins - 1 ? sequence.lastFrame : Math.max(frame, next - 1);
      return { x, y, meta: { frame, lastFrame } };
    });
    // Carry the last step to the end of the axis.
    return [...points, { ...points[bins - 1], x: duration }];
  }
  return [...selectRanges(sequence, selected).byType]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, tracks]) => ({ name, points: pointsOf(tracks) }));
}
