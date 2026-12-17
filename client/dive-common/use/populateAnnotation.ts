import type Track from 'vue-media-annotator/track';
import { headTailFeatures, headTailLine } from 'vue-media-annotator/headTail';
import { SegmentationPolygonKey } from 'dive-common/recipes/segmentationpointclick';
import type { NewAnnotationGeometryParams } from 'dive-common/use/useModeManager';
import {
  autoPopulatePrompt, autoPopulateTarget, boundsEnclosing, boundsIoU, closedRing, orientLineLike, polygonBounds,
  MAPPED_BOX_MIN_IOU,
} from 'dive-common/use/autoPopulate';
import type {
  SegmentationPolygon, SegmentationPredictRequest, SegmentationPredictResponse, SegmentationPolygonKeypointsResponse,
} from 'dive-common/apispec';
import { recordSegmentationTime } from 'dive-common/use/segmentation/segmentationTiming';

interface AutoPopulateServices {
  getTrack(): Track | undefined;
  getMedia(): Promise<{ imagePath: string; frameTime?: number }>;
  ensureReady(): Promise<void>;
  predict(request: SegmentationPredictRequest): Promise<SegmentationPredictResponse>;
  keypoints(polygon: [number, number][], polygons?: SegmentationPolygon[]): Promise<SegmentationPolygonKeypointsResponse>;
  /** Makes each change to the annotation; by default it is simply applied. */
  write?(apply: () => void): void;
}

export interface AutoPopulateOptions {
  mask: boolean;
  points: boolean;
  orientLike?: [number, number][] | null;
  /** The box was mapped from the other stereo camera: refit it when the mask disagrees with it. */
  fitBoxToMask?: boolean;
  /** The mask is already known (carried over from the other stereo camera); nothing to predict. */
  knownMask?: SegmentationPolygon[];
  /** Receives the mask the annotation was segmented to, whether or not it is stored. */
  onMask?: (polygons: SegmentationPolygon[]) => void;
  /** A head/tail this routine derived earlier; still ours to replace unless the user moved it. */
  ownLine?: [number, number][] | null;
  /** Receives the head/tail this routine derived. */
  onLine?: (line: [number, number][]) => void;
  /** An existing detection's head/tail was just moved to follow its new mask. */
  onLineReplaced?: () => void;
}

function sameLine(a: [number, number][] | null | undefined, b: [number, number][] | null | undefined): boolean {
  return !!a && !!b && a.length === b.length
    && a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);
}

/** How far a stored head/tail may sit from a re-derived one and still be the same line. */
const SAME_LINE_TOLERANCE = 1.5;

/** The same two endpoints, in either order, allowing for stored-coordinate rounding. */
function nearlySameLine(a: [number, number][], b: [number, number][]): boolean {
  const near = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= SAME_LINE_TOLERANCE;
  return a.length === 2 && b.length === 2
    && ((near(a[0], b[0]) && near(a[1], b[1])) || (near(a[0], b[1]) && near(a[1], b[0])));
}

/**
 * Whether a detection's head/tail is still the one its previous mask yields,
 * i.e. it was derived automatically and never moved since. This needs no
 * record of who placed it, so it also holds for annotations loaded from disk.
 */
async function lineDerivedFrom(
  line: [number, number][],
  mask: SegmentationPolygon[],
  services: Pick<AutoPopulateServices, 'keypoints'>,
): Promise<boolean> {
  const polygons = mask.filter((polygon) => polygon.exterior.length >= 3);
  if (!polygons.length) return false;
  try {
    const keypoints = await services.keypoints(polygons[0].exterior, polygons);
    return !!keypoints.success && !!keypoints.head && !!keypoints.tail
      && nearlySameLine(line, [keypoints.head, keypoints.tail]);
  } catch {
    return false;
  }
}

/**
 * Whether the detection's head/tail is untouched: the line this session derived
 * (ownLine), or the one its own mask yields.
 */
export async function hasAutomaticLine(
  track: Track | undefined,
  frameNum: number,
  ownLine: [number, number][] | null | undefined,
  keypoints: AutoPopulateServices['keypoints'],
): Promise<boolean> {
  const line = headTailLine(track?.getFeature(frameNum)[0]?.geometry?.features);
  if (!track || !line) return false;
  if (sameLine(line, ownLine)) return true;
  const mask = track.getPolygonFeatures(frameNum).map(({ geometry }) => ({
    exterior: geometry.coordinates[0] as [number, number][],
    holes: geometry.coordinates.slice(1) as [number, number][][],
  }));
  return lineDerivedFrom(line, mask, { keypoints });
}

async function predictMask(
  params: Exclude<NewAnnotationGeometryParams, { source: 'mask' }>,
  services: AutoPopulateServices,
): Promise<SegmentationPolygon[]> {
  const media = await services.getMedia();
  if (!media.imagePath) throw new Error('The image for this annotation could not be found.');
  // A drawn box is the prompt itself: the model segments what the box holds
  // and the service confines the mask to it. A centre point instead lets the
  // model pick whatever lies there, at whatever size. Lines prompt with points.
  const prompt = params.source === 'box' ? { points: [], labels: [] } : autoPopulatePrompt(params);
  const response = await services.predict({
    ...media,
    points: prompt.points,
    pointLabels: prompt.labels,
    multimaskOutput: false,
    box: params.source === 'box' ? params.bounds : undefined,
    line: params.source === 'line' ? params.line : undefined,
  });
  if (!response.success) throw new Error(response.error || 'Segmentation failed.');
  return response.polygons?.length
    ? response.polygons
    : [{ exterior: response.polygon ?? [], holes: [] }];
}

/**
 * Earlier frames of a run become keyframes with whole-pixel boxes, which moves
 * the box interpolation gives a frame still queued by up to half a pixel.
 */
const INTERPOLATED_BOX_TOLERANCE = 1;

/** The same interpolated box, allowing for the rounding of the keyframes around it. */
export function sameInterpolatedBox(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  return Array.from(a).every((value, axis) => Math.abs(value - b[axis]) <= INTERPOLATED_BOX_TOLERANCE);
}

/** Apply independent mask/point results without losing a valid mask if points fail. */
export default async function populateAnnotation(
  params: NewAnnotationGeometryParams,
  options: AutoPopulateOptions,
  services: AutoPopulateServices,
): Promise<'applied' | 'changed'> {
  const currentTarget = autoPopulateTarget(services.getTrack, params.frameNum);
  const initial = currentTarget();
  if (!initial) return 'changed';
  const { bounds } = initial.feature;
  if (params.interpolated && params.source === 'box'
    && (initial.feature.keyframe || !bounds || !sameInterpolatedBox(params.bounds, bounds))) {
    return 'changed';
  }
  await services.ensureReady();
  if (!currentTarget()) return 'changed';
  const write = services.write ?? ((apply: () => void) => apply());
  const started = performance.now();
  const polygons = (params.source === 'mask' ? params.polygons : options.knownMask ?? await predictMask(params, services))
    .filter((polygon) => polygon.exterior.length >= 3);
  if (!polygons.length) {
    throw new Error('Segmentation returned no mask for this annotation.');
  }
  const target = currentTarget();
  if (!target) return 'changed';
  options.onMask?.(polygons);
  const { track, feature } = target;
  const features = feature.geometry?.features ?? [];
  const hasPolygon = features.some((f) => f.geometry.type === 'Polygon');
  // Every vertex counts: a line given spine points is the user's, even when
  // its two ends are still where they were derived.
  const currentLine = headTailLine(features);
  let hasLine = features.some((f) => f.geometry.type === 'LineString')
    && !sameLine(currentLine, options.ownLine);
  const replaces = params.source === 'mask' ? params.replaces : undefined;
  if (replaces && hasLine && options.points && currentLine) {
    // Re-segmenting an existing detection: its head/tail follows the new mask
    // only if it is still the automatic one for the mask being replaced.
    const derived = await lineDerivedFrom(currentLine, replaces, services);
    if (!currentTarget()) return 'changed';
    hasLine = !derived;
  }
  // Geometry can only be stored on a keyframe. An interpolated frame becomes
  // one on the first write to it, keeping the box it was prompted with so
  // rounding does not compound along a run.
  const keyframe = () => {
    const [current] = track.getFeature(params.frameNum);
    if (!current || current.keyframe) return { frame: params.frameNum, keyframe: true };
    return {
      frame: params.frameNum,
      keyframe: true,
      bounds: params.interpolated && params.source === 'box' ? params.bounds : current.bounds,
      interpolate: current.interpolate,
    };
  };
  const addedMask = options.mask && !hasPolygon;
  if (addedMask) {
    write(() => track.setFeature(keyframe(), polygons.map((polygon, index) => ({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [closedRing(polygon.exterior), ...polygon.holes.map(closedRing)],
      },
      properties: { key: index === 0 ? SegmentationPolygonKey : `${SegmentationPolygonKey}-${index}` },
    }))));
  }
  const maskBounds = polygonBounds(polygons.flatMap((polygon) => polygon.exterior));
  if ((options.points && params.source === 'line') || params.source === 'points') {
    write(() => track.setFeature({ ...keyframe(), bounds: maskBounds }));
  } else if (options.fitBoxToMask && params.source === 'box'
    && boundsIoU(params.bounds, maskBounds) < MAPPED_BOX_MIN_IOU) {
    write(() => track.setFeature({ ...keyframe(), bounds: maskBounds }));
  }
  if (options.points && params.source !== 'line' && !hasLine) {
    // Snapshot again after our own mask write, before awaiting the next service call.
    const pointsTarget = autoPopulateTarget(services.getTrack, params.frameNum);
    try {
      const keypoints = await services.keypoints(polygons[0].exterior, polygons);
      if (!keypoints.success || !keypoints.head || !keypoints.tail) {
        throw new Error(keypoints.error || 'No head/tail points were returned.');
      }
      if (!pointsTarget()) return 'changed';
      // A replaced line keeps the head on the end it was already on.
      const line = orientLineLike([keypoints.head, keypoints.tail], options.orientLike ?? (replaces && currentLine) ?? []);
      write(() => track.setFeature({
        ...keyframe(),
        // The box was grown around the line being replaced; fit it to the new one.
        ...(params.source === 'mask' && params.maskBounds
          ? { bounds: boundsEnclosing(params.maskBounds, line) } : {}),
      }, headTailFeatures(line)));
      options.onLine?.(line);
      if (replaces && currentLine && !sameLine(currentLine, line)) options.onLineReplaced?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`${addedMask ? 'Mask added, but head/tail extraction failed' : 'Head/tail extraction failed'}: ${message}`);
    }
  }
  if (params.source === 'box' && !options.knownMask) recordSegmentationTime(performance.now() - started);
  return 'applied';
}
