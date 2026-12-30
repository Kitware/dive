import {
  headTailFeatures, loneHeadTailPoint, orderedHeadTail, syncHeadTail, sampleHeadTail,
} from './headTail';
import Track from './track';
import HeadTail from '../dive-common/recipes/headtail';
import { updateBounds } from './utils';

describe('editable centerlines', () => {
  it('orders numeric names regardless of CSV column order', () => {
    const points = ['tail', 'spine_010', 'head', 'spine_002'].map((key, i): GeoJSON.Feature<GeoJSON.Point> => ({
      type: 'Feature', properties: { key }, geometry: { type: 'Point', coordinates: [i, 0] },
    }));
    expect(orderedHeadTail(points)).toEqual([[2, 0], [3, 0], [1, 0], [0, 0]]);
  });
  it('retains fractional vertices and unrelated geometry', () => {
    const curve = [[1.25, 2.5], [3.125, 8.5], [9, 4]];
    const other: GeoJSON.Feature<GeoJSON.Point> = { type: 'Feature', properties: { key: 'eye' }, geometry: { type: 'Point', coordinates: [2, 3] } };
    const features = syncHeadTail([...headTailFeatures(curve), other]);
    expect(orderedHeadTail(features)).toEqual(curve);
    expect(features).toContain(other);
  });
  it('inserts, moves, and deletes interior vertices using the existing recipe', () => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 100, 100] }, headTailFeatures([[10, 10], [90, 10]]));
    track.setFeature({ frame: 0, fishLength: 42, attributes: { length: 42 } });
    const recipe = new HeadTail();
    const curve: GeoJSON.Feature<GeoJSON.LineString> = { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[10, 10], [40.5, 30.5], [60, 40], [90, 10]] } };
    const update = recipe.update('editing', 0, track, [curve], 'HeadTails');
    track.setFeature({ frame: 0 }, Object.values(update.data).flat());
    expect(track.features[0].fishLength).toBeUndefined();
    expect(track.features[0].attributes?.measurement_stale).toBe(true);
    recipe.deletePoint(0, track, 1, 'HeadTails', 'LineString');
    expect(orderedHeadTail(track.features[0].geometry!.features)).toEqual([[10, 10], [60, 40], [90, 10]]);
    expect(track.getFeatureGeometry(0, { key: 'spine_002' })).toHaveLength(0);
    recipe.deletePoint(0, track, 1, 'HeadTails', 'LineString');
    expect(orderedHeadTail(track.features[0].geometry!.features)).toEqual([[10, 10], [90, 10]]);
    expect(track.getFeatureGeometry(0, { key: 'spine_001' })).toHaveLength(0);
    recipe.deletePoint(0, track, 0, 'HeadTails', 'LineString');
    expect(track.getFeatureGeometry(0, { key: 'tail' })).toHaveLength(1);
    expect(track.getFeatureGeometry(0, { key: 'HeadTails' })).toHaveLength(0);
  });
  it.each([
    ['without a length', {}],
    ['with the -1 VIAME writes when it measures nothing', { fishLength: -1 }],
  ])('does not flag a line %s as stale', (_name, feature) => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({
      frame: 0, keyframe: true, bounds: [0, 0, 100, 100], ...feature,
    }, headTailFeatures([[10, 10], [90, 10]]));
    track.setFeature({ frame: 0 }, headTailFeatures([[20, 20], [90, 10]]));
    track.invalidateMeasurement(0);
    expect(track.features[0].attributes?.measurement_stale).toBeUndefined();
  });
  it.each(['midpoint_x', 'stereo3d_x', 'head_x'])('flags 3D values (%s) as stale when the line moves', (key) => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({
      frame: 0, keyframe: true, bounds: [0, 0, 100, 100], attributes: { [key]: 3 },
    }, headTailFeatures([[10, 10], [90, 10]]));
    track.setFeature({ frame: 0 }, headTailFeatures([[20, 20], [90, 10]]));
    expect(track.features[0].attributes?.measurement_stale).toBe(true);
  });
  it('samples a curve without dropping its endpoints', () => {
    const sampled = sampleHeadTail([[0, 0], [0, 10], [10, 10]], 5);
    expect(sampled).toEqual([[0, 0], [0, 5], [0, 10], [5, 10], [10, 10]]);
  });
});

describe('centerline box preservation', () => {
  it.each([
    [[10, 10], [90, 20]],
    [[20, 30], [50, 80], [80, 20]],
    [[0, 0], [100, 100]],
  ])('keeps an existing box for contained vertices %j', (...coordinates) => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 100, 100] }, headTailFeatures([[10, 10], [90, 10]]));
    const recipe = new HeadTail(); recipe.activate();
    const change = recipe.update('editing', 0, track, [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }], 'HeadTails');
    expect(updateBounds(track.features[0].bounds, change.union, change.unionWithoutBounds)).toEqual([0, 0, 100, 100]);
  });

  it('expands only the necessary box edges and encloses fractional vertices', () => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 100, 100] }, headTailFeatures([[10, 10], [90, 10]]));
    const recipe = new HeadTail(); recipe.activate();
    const change = recipe.update('editing', 0, track, [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[-0.2, 10], [50, 120.1], [90, 10]] } }], 'HeadTails');
    const bounds = updateBounds(track.features[0].bounds, change.union, change.unionWithoutBounds);
    track.setFeature({ frame: 0, bounds });
    expect(track.features[0].bounds).toEqual([-1, 0, 100, 121]);
  });

  it('uses initial padding once, then preserves that box on later edits', () => {
    const track = new Track(0, { meta: {}, begin: 0, end: 0 });
    track.setFeature({ frame: 0, keyframe: true });
    const recipe = new HeadTail(); recipe.activate();
    const apply = (mode: 'in-progress' | 'editing', coordinates: number[][]) => {
      const change = recipe.update(mode, 0, track, [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }], 'HeadTails');
      const bounds = updateBounds(track.features[0].bounds, change.union, change.unionWithoutBounds);
      track.setFeature({ frame: 0, bounds }, Object.entries(change.data).flatMap(([key, geoms]) => geoms.map((g) => ({ ...g, properties: { key } }))));
    };
    apply('in-progress', [[10, 10]]);
    apply('editing', [[10, 10], [90, 30]]);
    const initialBounds = [...track.features[0].bounds!];
    apply('editing', [[20, 15], [80, 25]]);
    expect(track.features[0].bounds).toEqual(initialBounds);
  });
});

it('finds a head or tail that has no other end', () => {
  const point = (key: string) => ({
    type: 'Feature' as const, properties: { key }, geometry: { type: 'Point' as const, coordinates: [1, 2] },
  });
  expect(loneHeadTailPoint([point('head')])).toBe('head');
  expect(loneHeadTailPoint([point('tail'), point('other')])).toBe('tail');
  expect(loneHeadTailPoint([point('head'), point('tail')])).toBeNull();
  expect(loneHeadTailPoint(headTailFeatures([[0, 0], [1, 1]]))).toBeNull();
  expect(loneHeadTailPoint(undefined)).toBeNull();
});
