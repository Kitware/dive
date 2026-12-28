import Track, { TrackData, TrackSupportedFeature } from './track';
import { RectBounds } from './utils';
import { ConfidencePair } from './BaseAnnotation';

describe('Track', () => {
  it('should create new instances from JSON', () => {
    const itrack: TrackData = {
      attributes: {},
      begin: 0,
      end: 100,
      confidencePairs: [
        ['foo', 1],
        ['bar', 0.9],
      ],
      features: [
        {
          frame: 0,
          bounds: [1, 2, 3, 4],
          head: [1, 2],
        },
      ],
      meta: {},
      id: 1,
    };
    const t = Track.fromJSON(itrack);
    expect(t).toBeInstanceOf(Track);
    expect(t.begin).toBe(0);
    expect(t.end).toBe(100);
    expect(t.confidencePairs).toHaveLength(2);
  });

  it('should correct its begin and end based on setFeature', () => {
    const track = new Track(0, {
      meta: {},
      begin: 0,
      end: 0,
    });
    const feature = {
      frame: 1,
      bounds: [1, 2, 3, 4] as RectBounds,
      keyframe: true,
    };
    track.setFeature(feature);
    const f0 = track.getFeature(0);
    const f1 = track.getFeature(1);
    expect(f0).toStrictEqual([null, feature, null]);
    expect(f1).toStrictEqual([feature, feature, feature]);
    expect(track.begin).toBe(1);
    expect(track.end).toBe(1);
  });

  it('should correctly reset begin and end on firstFeature', () => {
    const track = new Track(0, {
      meta: {},
      begin: 8,
      end: 8,
    });
    const feature = {
      frame: 3,
      bounds: [1, 2, 3, 4] as RectBounds,
      keyframe: true,
    };
    track.setFeature(feature);
    const f2 = track.getFeature(2);
    const f3 = track.getFeature(3);
    const f4 = track.getFeature(4);
    expect(f2).toStrictEqual([null, feature, null]);
    expect(f3).toStrictEqual([feature, feature, feature]);
    expect(f4).toStrictEqual([null, null, feature]);
    expect(track.begin).toBe(3);
    expect(track.end).toBe(3);
    expect(() => track.setFeature({
      frame: 4,
    })).toThrow('must be called with keyframe');
  });

  it('should fail to initialize with non-sparse array', () => {
    const features = [
      { frame: 1, bounds: [1, 2, 3, 4] as RectBounds, keyframe: true },
    ];
    expect(() => new Track(1, {
      meta: {},
      begin: 1,
      end: 1,
      features,
      confidencePairs: [['foo', 1]],
    })).toThrowError();
  });

  it('Indexing Types', () => {
    const itrack: TrackData = {
      attributes: {},
      begin: 0,
      end: 100,
      confidencePairs: [
        ['foo', 1],
        ['bar', 0.9],
      ],
      features: [
        {
          frame: 0,
          bounds: [1, 2, 3, 4],
          head: [1, 2],
        },
      ],
      meta: {},
      id: 1,
    };
    const t = Track.fromJSON(itrack);
    expect(t.getType()).toEqual(['foo', 1]);
    expect(t.getType(1)).toEqual(['bar', 0.9]);
    expect(t.getType(0)).toEqual(['foo', 1.0]);
    expect(() => t.getType(-1)).toThrow('Index Error: The requested confidencePairs index does not exist.');
    t.setType('newType');
    expect(t.getType()).toEqual(['newType', 1]);
    // Testing type out of range
    expect(() => t.getType(1)).toThrow('Index Error: The requested confidencePairs index does not exist.');
    t.setType('lowType', 0.25);
    expect(t.getType()).toEqual(['newType', 1]);
    expect(() => t.getType(20)).toThrow('Index Error: The requested confidencePairs index does not exist.');
    const track2 = new Track(0, {
      meta: {},
      begin: 0,
      end: 0,
      confidencePairs: [
        ['bar', 0.2],
        ['foo', 0.1],
      ],
    });
    track2.setType('foo', 0.2);
    expect(track2.confidencePairs).toEqual([['bar', 0.2], ['foo', 0.2]]);
    track2.setType('bar', 0.4);
    expect(track2.confidencePairs).toEqual([['bar', 0.4], ['foo', 0.2]]);
    track2.setType('foo', 0.1);
    expect(track2.confidencePairs).toEqual([['bar', 0.4], ['foo', 0.1]]);
    track2.setType('baz', 1);
    expect(track2.confidencePairs).toEqual([['baz', 1]]);
  });

  it('merges tracks', () => {
    const track0tmpl: TrackData = {
      begin: 0,
      end: 10,
      attributes: {
        a: 'a',
      },
      confidencePairs: [
        ['a', 0.1],
        ['b', 0.2],
      ],
      features: [
        {
          frame: 0,
          bounds: [0, 0, 0, 0],
          attributes: { a1: 'a1' },
        },
        {
          frame: 10,
          bounds: [10, 10, 10, 10],
        },
      ],
      meta: {},
      id: 0,
    };
    const track1tmpl: TrackData = {
      begin: 2,
      end: 12,
      attributes: {
        a: 'b',
      },
      confidencePairs: [
        ['a', 0.2],
        ['c', 0.3],
      ],
      features: [
        {
          frame: 2,
          bounds: [2, 2, 2, 2],
          interpolate: true,
          attributes: { a1: 'b1' },
        },
        {
          frame: 10,
          interpolate: true,
          bounds: [11, 11, 11, 11],
          attributes: { a1: 'b1' },
        },
      ],
      meta: {},
      id: 0,
    };
    const track0 = Track.fromJSON(track0tmpl);
    track0.merge([Track.fromJSON(track1tmpl)]);
    expect(track0.attributes).toEqual({ a: 'a' });
    expect(track0.begin).toBe(0);
    expect(track0.end).toBe(10);
    expect(track0.getFeature(0)[0]?.bounds).toEqual([0, 0, 0, 0]);
    expect(track0.getFeature(10)[0]?.bounds).toEqual([10, 10, 10, 10]);
    expect(track0.getFeature(10)[0]?.attributes).toBeUndefined();
    expect(track0.getFeature(10)[0]?.interpolate).toBeFalsy();
    expect(track0.trackId).toBe(0);
    expect(track0.featureIndex.length).toBe(3);
    expect(track0.confidencePairs).toEqual([['c', 0.3], ['a', 0.2], ['b', 0.2]]);
  });

  it('merges a score-one pair without dropping other classifications', () => {
    const receiver = new Track(1, {
      confidencePairs: [['b', 0.4], ['a', 0.2]],
    });
    const source = new Track(2, {
      confidencePairs: [['a', 1.0], ['c', 0.7]],
    });
    const sourceBefore = source.confidencePairs.map((pair) => [...pair]);

    receiver.merge([source]);

    expect(receiver.confidencePairs).toEqual([
      ['a', 1.0],
      ['c', 0.7],
      ['b', 0.4],
    ]);
    expect(source.confidencePairs).toEqual(sourceBefore);
    receiver.confidencePairs.forEach((pair) => expect(source.confidencePairs).not.toContain(pair));
  });

  it('splits classifications into independent vectors and tuples', () => {
    const source = Track.fromJSON({
      id: 1,
      begin: 0,
      end: 10,
      attributes: {},
      confidencePairs: [['a', 0.8], ['b', 0.2]],
      features: [
        { frame: 0, bounds: [0, 0, 1, 1] },
        { frame: 10, bounds: [10, 10, 1, 1] },
      ],
    });

    const [left, right] = source.split(5, 2, 3);

    expect(left.confidencePairs).toEqual(source.confidencePairs);
    expect(right.confidencePairs).toEqual(source.confidencePairs);
    expect(left.confidencePairs).not.toBe(source.confidencePairs);
    expect(right.confidencePairs).not.toBe(source.confidencePairs);
    expect(left.confidencePairs).not.toBe(right.confidencePairs);
    left.confidencePairs.forEach((pair) => {
      expect(source.confidencePairs).not.toContain(pair);
      expect(right.confidencePairs).not.toContain(pair);
    });

    left.setType('a', 0.4);
    expect(source.confidencePairs).toEqual([['a', 0.8], ['b', 0.2]]);
    expect(right.confidencePairs).toEqual([['a', 0.8], ['b', 0.2]]);
  });
  it('toggleInterpolation(frame) and toggleKeyframe(frame)', () => {
    const itrack: TrackData = {
      attributes: {},
      begin: 6,
      end: 12,
      confidencePairs: [
        ['foo', 1],
        ['bar', 0.9],
      ],
      features: [
        {
          frame: 6,
          bounds: [0, 0, 0, 0],
        },
        {
          frame: 12,
          bounds: [100, 100, 100, 100],
        },
      ],
      meta: {},
      id: 1,
    };
    const t = Track.fromJSON(itrack);
    t.toggleInterpolation(9);
    expect(t.getFeature(9)[0]?.bounds).toEqual([50, 50, 50, 50]);
    // Add in feature beyond interpolation range and test
    const feature = {
      frame: 18,
      bounds: [300, 300, 300, 300] as RectBounds,
      keyframe: true,
    };
    t.setFeature(feature);
    expect(t.getFeature(15)[0]).toEqual(null);
    expect(t.getFeature(15)[1]?.bounds).toEqual([100, 100, 100, 100]);
    expect(t.getFeature(15)[2]?.bounds).toEqual([300, 300, 300, 300]);
    // Turn interpolation on for new range
    t.toggleInterpolation(12); // Turn interpolation on
    expect(t.getFeature(15)[0]?.bounds).toEqual([200, 200, 200, 200]);
    t.toggleInterpolation(6); // Turn interpolation for lower range off
    expect(t.getFeature(7)[0]).toEqual(null);
    expect(t.getFeature(7)[1]?.bounds).toEqual([0, 0, 0, 0]);
    expect(t.getFeature(7)[2]?.bounds).toEqual([100, 100, 100, 100]);
    t.toggleInterpolation(6); // Turn interpolation back on
    // toggleKeyframe() testing
    t.toggleKeyframe(12); // remove keyframe at 12, 6=0,0,0,0 and 18=300,300,300,300
    expect(t.getFeature(12)[0]?.bounds).toEqual([150, 150, 150, 150]);
    expect(t.getFeature(12)[0]?.keyframe).toEqual(false);
    t.toggleKeyframe(12); // locks interpolated frame as a new keyframe
    expect(t.getFeature(12)[0]?.bounds).toEqual([150, 150, 150, 150]);
    expect(t.getFeature(12)[0]?.keyframe).toEqual(true);
    // toggle keyframe at beginning/end and track length adjusts
    t.toggleKeyframe(6);
    expect(t.begin).toEqual(12);
    // toggleKeyframe outside current track temporal bounds
    t.toggleKeyframe(6);
    expect(t.begin).toEqual(6);
    expect(t.getFeature(12)[0]?.bounds).toEqual([150, 150, 150, 150]);
    expect(t.getFeature(12)[0]?.keyframe).toEqual(true);
    // toggleKeyframe on a single feature expect error
    t.deleteFeature(18);
    t.deleteFeature(12);
    expect(t.begin).toEqual(t.end);
    expect(() => t.toggleKeyframe(t.begin)).toThrow('This is the only keyframe in Track:1 it cannot be removed');
    // Turn off interpolation
    t.toggleKeyframe(12);
    expect(t.getFeature(12)[0]?.keyframe).toEqual(true);
    expect(t.getFeature(8)[1]?.frame).toEqual(6);
    expect(t.getFeature(8)[2]?.frame).toEqual(12);
    // Remove lower keyframe
    t.toggleKeyframe(6);
    // Now try to remove remaining keyframe
    expect(t.begin).toEqual(t.end);
    expect(() => t.toggleKeyframe(12)).toThrow('This is the only keyframe in Track:1 it cannot be removed');
  });
});

describe('exceedsThreshold', () => {
  it('correctly determine if a confidence pair set exceeds any thresholds', () => {
    const pairs: ConfidencePair[] = [
      ['foo', 0.05],
      ['bar', 0.1],
      ['baz', 0.1000001],
    ];
    expect(Track.exceedsThreshold(pairs, {
      default: 0.1,
    })).toEqual([
      ['bar', 0.1],
      ['baz', 0.1000001],
    ]);
    expect(Track.exceedsThreshold(pairs, {
      default: 2,
    })).toEqual([]);
    expect(Track.exceedsThreshold(pairs, {
      default: 0.1,
      baz: 0.2,
    })).toEqual([
      ['bar', 0.1],
    ]);
    expect(Track.exceedsThreshold(pairs, {
      bar: 0.2,
    })).toEqual([
      ['foo', 0.05],
      ['baz', 0.1000001],
    ]);
  });
  it('other edge cases', () => {
    expect(Track.exceedsThreshold([], {})).toEqual([]);
    expect(Track.exceedsThreshold([['foo', 1]], {})).toEqual([['foo', 1]]);
    expect(Track.exceedsThreshold([['foo', 0]], {})).toEqual([['foo', 0]]);
    expect(Track.exceedsThreshold([['foo', 0]], { default: 0.1, foo: 0 }))
      .toEqual([['foo', 0]]);
    expect(Track.exceedsThreshold([['fish', 0.4]], { default: 0.5, fish: 0.3 }))
      .toEqual([['fish', 0.4]]);
  });
});

describe('fromJSON full-box polygon cleanup', () => {
  const base = {
    attributes: {},
    begin: 0,
    end: 0,
    confidencePairs: [['seal', 0.9]] as ConfidencePair[],
    meta: {},
    id: 7,
  };
  const boxPoly: GeoJSON.Feature<TrackSupportedFeature> = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
    },
    properties: { key: '' },
  };
  const realPoly: GeoJSON.Feature<TrackSupportedFeature> = {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [[[2, 2], [8, 2], [5, 8], [2, 2]]],
    },
    properties: { key: '' },
  };

  it('drops a polygon that is just the full detection box', () => {
    const track = Track.fromJSON({
      ...base,
      features: [{
        frame: 0,
        bounds: [0, 0, 10, 10] as RectBounds,
        keyframe: true,
        interpolate: false,
        geometry: { type: 'FeatureCollection', features: [boxPoly] },
      }],
    });
    expect(track.features[0].geometry).toBeUndefined();
  });

  it('keeps polygons that differ from the box', () => {
    const track = Track.fromJSON({
      ...base,
      features: [{
        frame: 0,
        bounds: [0, 0, 10, 10] as RectBounds,
        keyframe: true,
        interpolate: false,
        geometry: { type: 'FeatureCollection', features: [realPoly] },
      }],
    });
    expect(track.features[0].geometry?.features).toHaveLength(1);
  });

  it('keeps other geometry while dropping the full-box polygon', () => {
    const head: GeoJSON.Feature<TrackSupportedFeature> = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [1, 1] },
      properties: { key: 'head' },
    };
    const track = Track.fromJSON({
      ...base,
      features: [{
        frame: 0,
        bounds: [0, 0, 10, 10] as RectBounds,
        keyframe: true,
        interpolate: false,
        geometry: { type: 'FeatureCollection', features: [boxPoly, head] },
      }],
    });
    const kept = track.features[0].geometry?.features || [];
    expect(kept).toHaveLength(1);
    expect(kept[0].geometry.type).toBe('Point');
  });
});

describe('getNearestVisibleFrame', () => {
  const makeTrack = (frames: [number, boolean][]) => Track.fromJSON({
    id: 1,
    attributes: {},
    confidencePairs: [['fish', 1]],
    begin: frames[0][0],
    end: frames[frames.length - 1][0],
    features: frames.map(([frame, interpolate]) => ({
      frame, interpolate, keyframe: true, bounds: [0, 0, 10, 10] as RectBounds,
    })),
  });

  it.each([
    ['on a keyframe', 10, 10],
    ['before the track', 2, 10],
    ['after the track', 99, 30],
    ['in a gap, closer to the previous keyframe', 13, 10],
    ['in a gap, closer to the next keyframe', 17, 20],
    ['in a gap, equally far from both', 15, 10],
    ['inside an interpolated range', 27, 27],
  ])('%s', (_, frame, expected) => {
    // Gap from 10 to 20, interpolated from 20 to 30.
    const track = makeTrack([[10, false], [20, true], [30, false]]);
    expect(track.getNearestVisibleFrame(frame)).toBe(expected);
  });

  it('clamps to the bounds of a track with nothing drawn', () => {
    const track = new Track(1, { begin: 5, end: 5 });
    expect([0, 5, 9].map((frame) => track.getNearestVisibleFrame(frame))).toEqual([5, 5, 5]);
  });
});
