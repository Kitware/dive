import type { DatasetConfig } from 'dive-common/apispec';
import type { TrackData } from 'vue-media-annotator/track';
import {
  buildReviewStatistics, sequenceTimeline, summarizeSequence, TIMELINE_BINS,
} from './statistics';

const config = (id: string, extra: Partial<DatasetConfig> = {}): DatasetConfig => ({
  id,
  name: id,
  imageData: [],
  videoUrl: undefined,
  type: 'video',
  fps: 10,
  createdAt: '',
  subType: null,
  multiCamMedia: null,
  ...extra,
});
const track = (extra: Partial<TrackData> = {}): TrackData => ({
  id: 1, begin: 0, end: 9, confidencePairs: [['fish', 0.8]], attributes: {}, features: [], ...extra,
});

it('counts every qualifying category once per track using each dataset threshold', () => {
  const result = buildReviewStatistics([
    { config: config('a', { confidenceFilters: { default: 0.9, fish: 0 } }), tracks: [track({ confidencePairs: [['fish', 0], ['fish', 0.5], ['animal', 1], ['shark', 0.8]] })] },
    { config: config('b', { confidenceFilters: { default: 0.9 } }), tracks: [track()] },
  ]);
  expect(result.trackCount).toBe(1);
  expect(Object.fromEntries(result.categories.map((row) => [row.name, row.count]))).toEqual({ fish: 1, animal: 1 });
  expect(summarizeSequence(result.sequences.find((row) => row.id === 'b')!).count).toBe(0);
});

it('separates attribute scope and values, includes false/zero, and excludes filtered tracks', () => {
  const result = buildReviewStatistics([{
    config: config('a'),
    tracks: [
      track({
        attributes: {
          checked: false, size: 0, absent: null, userAttributes: {},
        },
        features: [
          { frame: 0, attributes: { checked: true } }, { frame: 2, attributes: { checked: true } },
        ],
      }),
      track({ id: 2, confidencePairs: [['fish', 0.01]], attributes: { hidden: true } }),
    ],
  }]);
  expect(result.attributes.map(({
    name, value, scope, count,
  }) => ({
    name, value, scope, count,
  }))).toEqual([
    {
      name: 'checked', value: 'true', scope: 'Detection', count: 2,
    },
    {
      name: 'checked', value: 'false', scope: 'Track', count: 1,
    },
    {
      name: 'size', value: '0', scope: 'Track', count: 1,
    },
  ]);
});

it('sorts by capture time newest first, ignores import date, and places undated rows last', () => {
  const result = buildReviewStatistics([
    { config: config('undated', { createdAt: '2099-01-01' }), tracks: [] },
    { config: config('older', { imageData: [{ filename: 'image.jpg', url: '', timestamp: 1700000000 }] }), tracks: [] },
    { config: config('newer_20250101_120000.mp4'), tracks: [] },
  ]);
  expect(result.sequences.map((row) => row.id)).toEqual(['newer_20250101_120000.mp4', 'older', 'undated']);
});

it('keeps unclassified annotations and counts camera annotations independently', () => {
  const result = buildReviewStatistics(['rig/left', 'rig/right'].map((id) => ({
    config: config(id), tracks: [track({ confidencePairs: [] })],
  })));
  expect(result.categories[0]).toMatchObject({ name: '(unclassified)', count: 2 });
  expect(result.sequences).toHaveLength(2);
});

it('uses the sequence name for capture order when camera names carry no date', () => {
  const result = buildReviewStatistics([
    { config: config('older_20241201_120000.mp4'), tracks: [] },
    {
      config: config('rig/left'), sequenceId: 'rig', sequenceName: 'newer_20250101_120000.mp4', tracks: [],
    },
    {
      config: config('rig/right'), sequenceId: 'rig', sequenceName: 'newer_20250101_120000.mp4', tracks: [],
    },
  ]);
  expect(result.sequences.map(({ id }) => id)).toEqual(['rig', 'older_20241201_120000.mp4']);
});

const box = (frame: number, interpolate = false) => ({
  frame, keyframe: true, interpolate, bounds: [0, 0, 1, 1] as [number, number, number, number],
});
const images = (length: number) => Array.from({ length }, (_, i) => ({ url: '', filename: `frame${i}.png` }));

it('finds MaxN and its first frame per type and overall', () => {
  const [sequence] = buildReviewStatistics([{
    config: config('a', { imageData: images(100) }),
    tracks: [
      track({ id: 0, begin: 0, end: 50 }),
      track({ id: 1, begin: 30, end: 60 }),
      track({
        id: 2, begin: 40, end: 45, confidencePairs: [['shark', 1]],
      }),
      // Hidden from the gap at 5 to 90, so it never overlaps the others there.
      track({
        id: 3, begin: 5, end: 90, confidencePairs: [['shark', 1]], features: [box(5), box(90)],
      }),
    ],
  }]).sequences;
  expect(summarizeSequence(sequence)).toEqual({
    count: 4,
    maxN: 3,
    frame: 40,
    types: [
      {
        name: 'fish', count: 2, maxN: 2, frame: 30,
      },
      {
        name: 'shark', count: 2, maxN: 1, frame: 5,
      },
    ],
  });
  expect(summarizeSequence(sequence, ['shark'])).toMatchObject({ count: 2, maxN: 1, frame: 5 });
  expect(summarizeSequence(sequence, ['absent'])).toEqual({
    count: 0, maxN: 0, frame: 0, types: [],
  });
});

it('counts a track once when several of its types are selected', () => {
  const [sequence] = buildReviewStatistics([{
    config: config('a'), tracks: [track({ confidencePairs: [['fish', 1], ['shark', 1]] })],
  }]).sequences;
  expect(summarizeSequence(sequence, ['fish', 'shark'])).toMatchObject({ count: 1, maxN: 1 });
});

it('does not overlap tracks on consecutive frames', () => {
  const [sequence] = buildReviewStatistics([{
    config: config('a', { fps: 29.97 }),
    tracks: Array.from({ length: 50 }, (_, id) => track({ id, begin: id, end: id })),
  }]).sequences;
  expect(summarizeSequence(sequence).maxN).toBe(1);
});

it('combines cameras of a rig by time, counting shared track IDs once', () => {
  const [sequence, ...others] = buildReviewStatistics([
    {
      config: config('rig/left', { fps: 10 }), sequenceId: 'rig', sequenceName: 'Stereo', tracks: [track({ begin: 0, end: 9 })],
    },
    {
      config: config('rig/right', { fps: 20 }),
      sequenceId: 'rig',
      sequenceName: 'Stereo',
      tracks: [
        track({ begin: 10, end: 39 }),
        track({
          id: 2, begin: 10, end: 19, confidencePairs: [['shark', 1]],
        }),
      ],
    },
  ]).sequences;
  expect(others).toHaveLength(0);
  expect(sequence).toMatchObject({
    id: 'rig', name: 'Stereo', cameraCount: 2, duration: 2, unit: 's', framesPerUnit: 10, lastFrame: 9,
  });
  // Right frame 10 is on screen with left frame 5.
  expect(summarizeSequence(sequence)).toMatchObject({ count: 2, maxN: 2, frame: 5 });
});

it('falls back to frames if any camera lacks FPS', () => {
  const [sequence] = buildReviewStatistics([
    { config: config('rig/a', { fps: 0 }), sequenceId: 'rig', tracks: [track({ end: 9 })] },
    { config: config('rig/b'), sequenceId: 'rig', tracks: [track({ begin: 30, end: 39 })] },
  ]).sequences;
  expect(sequence).toMatchObject({ unit: 'frames', duration: 40 });
  const [{ points }] = sequenceTimeline(sequence);
  expect(points.slice(0, 40).map((point) => point.y)).toEqual([
    ...Array(10).fill(1), ...Array(20).fill(0), ...Array(10).fill(1),
  ]);
});

it('plots one point per frame of a short sequence, for the selected types only', () => {
  const [sequence] = buildReviewStatistics([{
    config: config('a', { imageData: images(200) }),
    tracks: [track({ begin: 7, end: 7 }), track({ id: 2, confidencePairs: [['shark', 1]] })],
  }]).sequences;
  expect(sequenceTimeline(sequence).map((series) => series.name)).toEqual(['fish', 'shark']);
  const [fish, ...others] = sequenceTimeline(sequence, ['fish']);
  expect(others).toHaveLength(0);
  expect(fish.points).toHaveLength(201);
  expect(fish.points.slice(5, 10).map((point) => point.y)).toEqual([0, 0, 1, 0, 0]);
  expect(fish.points[7]).toEqual({ x: expect.closeTo(0.7), y: 1, meta: { frame: 7, lastFrame: 7 } });
  expect(fish.points[200]).toMatchObject({ x: 20, meta: { frame: 199, lastFrame: 199 } });
});

it('bounds the points of a long sequence and keeps the peak of each span', () => {
  const [sequence] = buildReviewStatistics([{
    config: config('a', { imageData: images(5000) }),
    tracks: [track({ id: 1, begin: 0, end: 0 }), track({ id: 2, begin: 1, end: 1 }), track({ id: 3, begin: 1, end: 1 })],
  }]).sequences;
  const [{ points }] = sequenceTimeline(sequence);
  expect(points).toHaveLength(TIMELINE_BINS + 1);
  expect(points[0]).toEqual({ x: 0, y: 2, meta: { frame: 0, lastFrame: 4 } });
  expect(points[1].y).toBe(0);
});

describe('suppression', () => {
  const box = (frame: number, extra: object = {}) => ({
    frame, keyframe: true, interpolate: true, bounds: [0, 0, 10, 10] as [number, number, number, number], ...extra,
  });
  const fish = (id: number, extra: Partial<TrackData> = {}) => track({
    id, begin: 0, end: 9, features: [box(0), box(9)], ...extra,
  });
  const fishOf = (tracks: TrackData[], type?: string) => {
    const result = buildReviewStatistics([{ config: config('a'), tracks }], { type, threshold: 99 });
    return {
      total: result.categories.find((row) => row.name === 'fish')?.count,
      row: summarizeSequence(result.sequences[0], ['fish']),
    };
  };

  it('leaves out detections flagged on the track or from a keyframe on', () => {
    const tracks = [
      fish(0),
      fish(1, { attributes: { Suppressed: true } }),
      fish(2, { features: [box(0, { attributes: { Suppressed: true } }), box(5, { attributes: {} }), box(9)] }),
    ];
    expect(fishOf(tracks)).toMatchObject({ total: 3, row: { count: 3, maxN: 3, frame: 0 } });
    expect(fishOf(tracks, 'Suppressed')).toMatchObject({ total: 2, row: { count: 2, maxN: 2, frame: 5 } });
  });

  it('leaves out detections under a region only while the region is there', () => {
    const region = track({
      id: 9, begin: 0, end: 3, confidencePairs: [['Suppressed', 1]], features: [box(0), box(3)],
    });
    const beside = fish(1, { features: [0, 9].map((frame) => box(frame, { bounds: [20, 0, 30, 10] })) });
    expect(fishOf([region, fish(0), beside], 'Suppressed')).toMatchObject({ total: 2, row: { count: 2, maxN: 2, frame: 4 } });
    // A track that is only ever under a region is not counted at all.
    const covered = fish(0, { end: 3, features: [box(0), box(3)] });
    expect(fishOf([region, covered, beside], 'Suppressed')).toMatchObject({ total: 1, row: { count: 1, maxN: 1 } });
  });

  it('still lists the flag itself under attributes', () => {
    const result = buildReviewStatistics([{
      config: config('a'), tracks: [fish(0, { attributes: { Suppressed: true } })],
    }], { type: 'Suppressed' });
    expect(result.attributes).toMatchObject([{ name: 'Suppressed', value: 'true', count: 1 }]);
    expect(result.trackCount).toBe(0);
  });
});
