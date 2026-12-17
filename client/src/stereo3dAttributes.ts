import type { Attribute } from './use/AttributeTypes';
import type { Feature } from './track';

/**
 * Detection attributes holding the 3D position of a detection, as produced by
 * stereo measurement pipelines. The Track 3D Viewer plots these.
 */
export const STEREO3D_ATTRIBUTE_NAMES = [
  'stereo3d_x',
  'stereo3d_y',
  'stereo3d_z',
] as const;

export interface Feature3d {
  x: number;
  y: number;
  z: number;
  frameNumber: number;
}

/** True when the dataset defines all three stereo3d_* attributes as numeric detection attributes. */
export function isStereo3dReady(attrs: readonly Attribute[]) {
  return STEREO3D_ATTRIBUTE_NAMES.every((name) => attrs.some(
    (attr) => attr.name === name && attr.belongs === 'detection' && attr.datatype === 'number',
  ));
}

function toFiniteNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

/**
 * Collect the 3D points of a track, one per frame, sorted by frame.
 * A multi-camera track has one Track per camera; the first camera carrying a
 * complete stereo3d_x/y/z triple for a frame wins.
 */
export function extractStereo3dFeatures(
  cameraTracks: readonly { features: readonly (Feature | undefined)[] }[],
): Feature3d[] {
  const byFrame = new Map<number, Feature3d>();
  cameraTracks.forEach((track) => {
    track.features.forEach((feature) => {
      if (!feature?.attributes || byFrame.has(feature.frame)) return;
      const x = toFiniteNumber(feature.attributes.stereo3d_x);
      const y = toFiniteNumber(feature.attributes.stereo3d_y);
      const z = toFiniteNumber(feature.attributes.stereo3d_z);
      if (x === undefined || y === undefined || z === undefined) return;
      byFrame.set(feature.frame, {
        x, y, z, frameNumber: feature.frame,
      });
    });
  });
  return [...byFrame.values()].sort((a, b) => a.frameNumber - b.frameNumber);
}

/**
 * Add the stereo3d_* numeric detection attribute definitions to a dataset's
 * attributes, leaving any existing definition with the same key untouched.
 * Stereo datasets get these at import so the Track 3D Viewer is ready as soon
 * as a pipeline (or an annotation file) fills them in.
 */
export function withStereo3dAttributes(
  attributes: Record<string, Attribute> | undefined,
): Record<string, Attribute> {
  const result: Record<string, Attribute> = { ...(attributes ?? {}) };
  STEREO3D_ATTRIBUTE_NAMES.forEach((name) => {
    const key = `detection_${name}`;
    const taken = Object.values(result).some(
      (attr) => attr.name === name && attr.belongs === 'detection',
    );
    if (!result[key] && !taken) {
      result[key] = {
        belongs: 'detection',
        datatype: 'number',
        key,
        name,
        values: [],
      };
    }
  });
  return result;
}
