import {
  collectSightingMembers, detectionAttribute, freshSightingId, isBestView, sightingConcern,
  sightingIdOf, sightingOffsetOf, SightingTrack,
} from './sightings';

function track(id: number, frame: number, attributes: Record<string, unknown>, pairs: [string, number][] = [['pup', 0.8]]): SightingTrack {
  return {
    id, begin: frame, confidencePairs: pairs, attributes: {}, features: [{ frame, attributes }],
  };
}

describe('sighting attributes', () => {
  it('reads the id as text from the detection, and from the track first', () => {
    expect(sightingIdOf({ attributes: {} }, { attributes: { sighting_id: 12 } })).toBe('12');
    expect(sightingIdOf({ attributes: { sighting_id: 'a' } }, { attributes: { sighting_id: 12 } })).toBe('a');
    expect(sightingIdOf({ attributes: {} }, { attributes: {} })).toBeNull();
    expect(sightingIdOf(null, undefined)).toBeNull();
    expect(sightingIdOf({ attributes: { sighting_id: ' ' } }, null)).toBeNull();
  });

  it('reads the offset and the best-view flag', () => {
    const feature = { attributes: { sighting_offset: '7.5', best_view: 'true' } };
    expect(sightingOffsetOf(null, feature)).toBe(7.5);
    expect(sightingOffsetOf(null, { attributes: {} })).toBeNull();
    expect(isBestView(null, feature)).toBe(true);
    expect(isBestView(null, { attributes: { best_view: 'false' } })).toBe(false);
    expect(detectionAttribute({ attributes: { a: '' } }, { attributes: { a: 3 } }, 'a')).toBe(3);
  });
});

describe('sightingConcern', () => {
  const view = (type: string, confidence: number, counted: boolean) => ({ type, confidence, counted });

  it('ranks a lone view by its confidence, and above that when it is counted nowhere', () => {
    expect(sightingConcern([])).toBe(0);
    expect(sightingConcern([view('pup', 0.2, true)])).toBeCloseTo(0.8);
    expect(sightingConcern([view('pup', 0.9, false)])).toBeGreaterThan(sightingConcern([view('pup', 0.2, true)]));
  });

  it('puts disagreeing types first, then miscounts, then low confidence', () => {
    const agree = sightingConcern([view('pup', 0.9, true), view('pup', 0.8, false)]);
    const weak = sightingConcern([view('pup', 0.9, true), view('pup', 0.2, false)]);
    const twice = sightingConcern([view('pup', 0.9, true), view('pup', 0.9, true)]);
    const never = sightingConcern([view('pup', 0.9, false), view('pup', 0.9, false)]);
    const differ = sightingConcern([view('pup', 0.9, true), view('bull', 0.9, false)]);
    expect(weak).toBeGreaterThan(agree);
    expect(twice).toBeGreaterThan(weak);
    expect(never).toBeGreaterThan(weak);
    expect(differ).toBeGreaterThan(twice);
  });
});

describe('collectSightingMembers', () => {
  it('finds every detection of the sighting across cameras, in frame order', () => {
    const members = collectSightingMembers([
      ['port', [track(1, 4, { sighting_id: 7, sighting_offset: 12 }), track(2, 4, { sighting_id: 8 })]],
      ['center', [track(3, 2, { sighting_id: 7, best_view: true }, [['bull', 0.4], ['pup', 0.6]])]],
    ], '7');
    expect(members.map((m) => [m.camera, m.trackId, m.frame])).toEqual([['center', 3, 2], ['port', 1, 4]]);
    expect(members[0]).toMatchObject({
      type: 'pup', confidence: 0.6, bestView: true, offset: null,
    });
    expect(members[1]).toMatchObject({ offset: 12, bestView: false });
  });

  it('takes a track-level id as one member at the track start, and skips holes in sparse keyframes', () => {
    const sparse: SightingTrack['features'] = [];
    (sparse as unknown[])[5] = { frame: 5, attributes: { sighting_id: 3 } };
    const members = collectSightingMembers([['singleCam', [
      {
        id: 1, begin: 2, confidencePairs: [], attributes: { sighting_id: 3 }, features: [{ frame: 2 }, { frame: 3 }],
      },
      {
        id: 2, begin: 5, confidencePairs: [['pup', 1]], attributes: {}, features: sparse,
      },
    ]]], '3');
    expect(members.map((m) => [m.trackId, m.frame])).toEqual([[1, 2], [2, 5]]);
  });
});

describe('freshSightingId', () => {
  it('is one above the highest numeric id', () => {
    expect(freshSightingId(['3', '11', 'x'])).toBe('12');
    expect(freshSightingId([])).toBe('1');
  });
});
