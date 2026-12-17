import type { Attribute } from './use/AttributeTypes';
import {
  extractStereo3dFeatures,
  featureEnds3d,
  featurePosition3d,
  hasStereo3dValues,
  isStereo3dReady,
  withStereo3dAttributes,
} from './stereo3dAttributes';

function numberAttr(name: string, belongs: 'detection' | 'track' = 'detection'): Attribute {
  return {
    belongs, datatype: 'number', key: `${belongs}_${name}`, name, values: [],
  };
}

describe('isStereo3dReady', () => {
  it('needs all three numeric detection attributes', () => {
    expect(isStereo3dReady([])).toBe(false);
    expect(isStereo3dReady([numberAttr('stereo3d_x'), numberAttr('stereo3d_y')])).toBe(false);
    expect(isStereo3dReady([
      numberAttr('other'), numberAttr('stereo3d_z'), numberAttr('stereo3d_x'), numberAttr('stereo3d_y'),
    ])).toBe(true);
  });

  it('rejects track-level or non-numeric definitions', () => {
    expect(isStereo3dReady([
      numberAttr('stereo3d_x', 'track'), numberAttr('stereo3d_y'), numberAttr('stereo3d_z'),
    ])).toBe(false);
    expect(isStereo3dReady([
      { ...numberAttr('stereo3d_x'), datatype: 'text' }, numberAttr('stereo3d_y'), numberAttr('stereo3d_z'),
    ])).toBe(false);
  });

  it('accepts a track-level duplicate alongside the detection one', () => {
    expect(isStereo3dReady([
      numberAttr('stereo3d_x', 'track'),
      numberAttr('stereo3d_x'), numberAttr('stereo3d_y'), numberAttr('stereo3d_z'),
    ])).toBe(true);
  });
});

describe('withStereo3dAttributes', () => {
  it('adds the three definitions without touching existing ones', () => {
    const existing = { track_species: { ...numberAttr('species', 'track'), datatype: 'text' as const } };
    const result = withStereo3dAttributes(existing);
    expect(Object.keys(result).sort()).toEqual([
      'detection_stereo3d_x', 'detection_stereo3d_y', 'detection_stereo3d_z', 'track_species',
    ]);
    expect(result.detection_stereo3d_y).toEqual(numberAttr('stereo3d_y'));
    expect(existing).not.toHaveProperty('detection_stereo3d_x');
    expect(isStereo3dReady(Object.values(result))).toBe(true);
  });

  it('keeps a definition the dataset already has under another key', () => {
    const custom = { ...numberAttr('stereo3d_x'), key: 'custom_key', color: '#ff0000' };
    const result = withStereo3dAttributes({ custom_key: custom });
    expect(result.custom_key).toBe(custom);
    expect(result).not.toHaveProperty('detection_stereo3d_x');
    expect(result).toHaveProperty('detection_stereo3d_z');
  });

  it('handles undefined attributes', () => {
    expect(Object.keys(withStereo3dAttributes(undefined))).toHaveLength(3);
  });
});

describe('extractStereo3dFeatures', () => {
  it('reads one point per frame, sorted, from any camera', () => {
    const left = {
      features: [
        undefined,
        { frame: 1, attributes: { stereo3d_x: 1, stereo3d_y: 2, stereo3d_z: 3 } },
        { frame: 2, attributes: { stereo3d_x: 1 } }, // incomplete
        { frame: 3 },
      ],
    };
    const right = {
      features: [
        { frame: 0, attributes: { stereo3d_x: '0.5', stereo3d_y: '0', stereo3d_z: '-1.25' } },
        { frame: 1, attributes: { stereo3d_x: 9, stereo3d_y: 9, stereo3d_z: 9 } }, // left wins
        { frame: 3, attributes: { stereo3d_x: 'abc', stereo3d_y: 1, stereo3d_z: 1 } }, // not a number
      ],
    };
    expect(extractStereo3dFeatures([left, right])).toEqual([
      {
        x: 0.5, y: 0, z: -1.25, frameNumber: 0,
      },
      {
        x: 1, y: 2, z: 3, frameNumber: 1,
      },
    ]);
  });

  it('returns nothing for tracks without 3D attributes', () => {
    expect(extractStereo3dFeatures([{ features: [{ frame: 0, attributes: { other: 1 } }] }])).toEqual([]);
    expect(extractStereo3dFeatures([])).toEqual([]);
  });
});

describe('featurePosition3d', () => {
  it('prefers stereo3d_*, then midpoint_*, then the middle of head and tail', () => {
    const midpoint = { midpoint_x: 1, midpoint_y: '2.5', midpoint_z: -3 };
    const ends = {
      head_x: 0, head_y: 0, head_z: 10, tail_x: 4, tail_y: 2, tail_z: 20,
    };
    expect(featurePosition3d({
      stereo3d_x: 7, stereo3d_y: 8, stereo3d_z: 9, ...midpoint,
    }))
      .toEqual([7, 8, 9]);
    expect(featurePosition3d({ ...midpoint, ...ends })).toEqual([1, 2.5, -3]);
    expect(featurePosition3d(ends)).toEqual([2, 1, 15]);
  });

  it('skips an incomplete source for the next one', () => {
    expect(featurePosition3d({
      stereo3d_x: 1, midpoint_x: 4, midpoint_y: 5, midpoint_z: 6,
    }))
      .toEqual([4, 5, 6]);
  });

  it('is null without a usable position', () => {
    expect(featurePosition3d(undefined)).toBeNull();
    expect(featurePosition3d({ length: 10 })).toBeNull();
    expect(featurePosition3d({ midpoint_x: 1, midpoint_y: '', midpoint_z: 3 })).toBeNull();
    expect(featurePosition3d({ head_x: 0, head_y: 0, head_z: 0 })).toBeNull();
  });
});

describe('hasStereo3dValues', () => {
  it('finds a position on any detection of any track', () => {
    const plain = { features: [{ frame: 0, attributes: { length: 1 } }] };
    const measured = {
      features: [undefined, { frame: 4, attributes: { midpoint_x: 0, midpoint_y: 0, midpoint_z: 2 } }],
    };
    expect(hasStereo3dValues([plain])).toBe(false);
    expect(hasStereo3dValues([plain, measured])).toBe(true);
    expect(hasStereo3dValues(new Set([measured]))).toBe(true);
    expect(hasStereo3dValues([])).toBe(false);
  });

  it('finds every position source the pre-check lets through', () => {
    const track = (attributes: Record<string, unknown>) => ({ features: [{ frame: 0, attributes }] });
    expect(hasStereo3dValues([track({ stereo3d_x: 1, stereo3d_y: 2, stereo3d_z: 3 })])).toBe(true);
    expect(hasStereo3dValues([track({
      head_x: 0, head_y: 0, head_z: 0, tail_x: 2, tail_y: 2, tail_z: 2,
    })])).toBe(true);
    // Only y and z, or a head without a tail, is no position.
    expect(hasStereo3dValues([track({ stereo3d_y: 2, stereo3d_z: 3 })])).toBe(false);
    expect(hasStereo3dValues([track({ head_x: 0, head_y: 0, head_z: 0 })])).toBe(false);
  });
});

describe('extractStereo3dFeatures with stereo measurement attributes', () => {
  it('reads midpoint_* when stereo3d_* is missing', () => {
    expect(extractStereo3dFeatures([{
      features: [
        { frame: 2, attributes: { midpoint_x: 1, midpoint_y: 2, midpoint_z: 3 } },
        { frame: 1, attributes: { stereo3d_x: 0, stereo3d_y: 0, stereo3d_z: 1 } },
      ],
    }])).toEqual([
      {
        x: 0, y: 0, z: 1, frameNumber: 1,
      },
      {
        x: 1, y: 2, z: 3, frameNumber: 2,
      },
    ]);
  });
});

describe('featureEnds3d', () => {
  it('returns head and tail when both are complete', () => {
    expect(featureEnds3d({
      head_x: 0, head_y: 0, head_z: 10, tail_x: 4, tail_y: 2, tail_z: 20,
    })).toEqual({ head: [0, 0, 10], tail: [4, 2, 20] });
  });

  it('is null when either end is incomplete or they coincide', () => {
    expect(featureEnds3d({ head_x: 0, head_y: 0, head_z: 10 })).toBeNull();
    expect(featureEnds3d({
      head_x: 1, head_y: 1, head_z: 1, tail_x: 1, tail_y: 1, tail_z: 1,
    })).toBeNull();
    expect(featureEnds3d(undefined)).toBeNull();
  });

  it('is carried on extracted features alongside the plotted position', () => {
    expect(extractStereo3dFeatures([{
      features: [{
        frame: 0,
        attributes: {
          midpoint_x: 2, midpoint_y: 1, midpoint_z: 15, head_x: 0, head_y: 0, head_z: 10, tail_x: 4, tail_y: 2, tail_z: 20,
        },
      }],
    }])).toEqual([{
      x: 2, y: 1, z: 15, frameNumber: 0, head: [0, 0, 10], tail: [4, 2, 20],
    }]);
  });
});

describe('stale stereo measurements', () => {
  const measured = {
    midpoint_x: 2, midpoint_y: 1, midpoint_z: 15, head_x: 0, head_y: 0, head_z: 10, tail_x: 4, tail_y: 2, tail_z: 20,
  };

  it('are not plotted until measured again', () => {
    expect(featurePosition3d({ ...measured, measurement_stale: true })).toBeNull();
    expect(featureEnds3d({ ...measured, measurement_stale: true })).toBeNull();
    expect(hasStereo3dValues([{ features: [{ frame: 0, attributes: { ...measured, measurement_stale: true } }] }]))
      .toBe(false);
  });

  it('are plotted once measured again', () => {
    expect(featurePosition3d({ ...measured, measurement_stale: false })).toEqual([2, 1, 15]);
  });
});
