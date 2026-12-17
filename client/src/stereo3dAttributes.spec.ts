import type { Attribute } from './use/AttributeTypes';
import {
  extractStereo3dFeatures,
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
