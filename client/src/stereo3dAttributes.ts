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
  /** Head and tail, when the detection records both (VIAME record_head_tail_locations). */
  head?: [number, number, number];
  tail?: [number, number, number];
}

/**
 * True when the dataset defines all three stereo3d_* attributes as numeric
 * detection attributes. Data that carries positions without the definitions
 * (midpoint_* from stereo measurement, or an annotation upload) is found by
 * hasStereo3dValues instead.
 */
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

type Point3 = [number, number, number];

function readPoint(attributes: Record<string, unknown>, prefix: string): Point3 | null {
  const point = (['x', 'y', 'z'] as const).map((axis) => toFiniteNumber(attributes[`${prefix}_${axis}`]));
  return point.every((value) => value !== undefined) ? point as Point3 : null;
}

/**
 * The 3D position of one detection. stereo3d_x/y/z wins; otherwise the
 * midpoint_x/y/z that DIVE's and VIAME's stereo measurement write; otherwise
 * the middle of head_x/y/z and tail_x/y/z.
 */
/**
 * DIVE flags a detection's stereo measurement stale when its annotation
 * changes after measuring, until it is measured again. Its 3D values then no
 * longer match the annotation, so they are not plotted.
 */
function isMeasurementStale(attributes: Record<string, unknown>) {
  return attributes.measurement_stale === true || attributes.measurement_stale === 'true';
}

export function featurePosition3d(attributes?: Record<string, unknown>): Point3 | null {
  if (!attributes || isMeasurementStale(attributes)) return null;
  const direct = readPoint(attributes, 'stereo3d') ?? readPoint(attributes, 'midpoint');
  if (direct) return direct;
  const head = readPoint(attributes, 'head');
  const tail = readPoint(attributes, 'tail');
  return head && tail ? head.map((value, axis) => (value + tail[axis]) / 2) as Point3 : null;
}

/** Head and tail of a detection, when both are complete and apart. */
export function featureEnds3d(attributes?: Record<string, unknown>): { head: Point3; tail: Point3 } | null {
  if (!attributes || isMeasurementStale(attributes)) return null;
  const head = readPoint(attributes, 'head');
  const tail = readPoint(attributes, 'tail');
  if (!head || !tail || head.every((value, axis) => value === tail[axis])) return null;
  return { head, tail };
}

type CameraTracks = readonly { features: readonly (Feature | undefined)[] }[];

/**
 * Collect the 3D points of a track, one per frame, sorted by frame.
 * A multi-camera track has one Track per camera; the first camera carrying a
 * position (see featurePosition3d) for a frame wins.
 */
export function extractStereo3dFeatures(cameraTracks: CameraTracks): Feature3d[] {
  const byFrame = new Map<number, Feature3d>();
  cameraTracks.forEach((track) => {
    track.features.forEach((feature) => {
      if (!feature || byFrame.has(feature.frame)) return;
      const position = featurePosition3d(feature.attributes);
      if (!position) return;
      const [x, y, z] = position;
      byFrame.set(feature.frame, {
        x, y, z, frameNumber: feature.frame, ...featureEnds3d(feature.attributes),
      });
    });
  });
  return [...byFrame.values()].sort((a, b) => a.frameNumber - b.frameNumber);
}

/**
 * Cheap pre-check for featurePosition3d: every source it reads needs an x
 * value (head and tail both do), so a detection without any of these keys
 * cannot have a position. Skips building the candidate points for the vast
 * majority of detections in a dataset without 3D data.
 */
function mayHavePosition3d(attributes?: Record<string, unknown>) {
  return attributes !== undefined && (
    attributes.stereo3d_x !== undefined
    || attributes.midpoint_x !== undefined
    || attributes.head_x !== undefined
  );
}

/** True when any detection of any of the tracks carries a 3D position. */
export function hasStereo3dValues(tracks: Iterable<{ features: readonly (Feature | undefined)[] }>) {
  return Array.from(tracks).some((track) => track.features.some((feature) => (
    mayHavePosition3d(feature?.attributes) && featurePosition3d(feature?.attributes) !== null
  )));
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
