import fs from 'fs-extra';
import { orderedHeadTail, spineIndex, syncHeadTail } from 'vue-media-annotator/headTail';
import { isEmpty } from 'lodash';
import { AnnotationSchema } from 'dive-common/apispec';
import { JsonConfig } from 'platform/desktop/constants';
import processTrackAttributes from 'platform/desktop/backend/native/attributeProcessor';
import { strNumericCompare } from 'platform/desktop/sharedUtils';
import { TrackSupportedFeature } from 'vue-media-annotator/track';
import { rlePolygonCoords } from 'platform/desktop/backend/serializers/cocoRle';

type CocoImage = {
  id: number;
  file_name: string;
  frame_index?: number;
  video_id?: number;
};

type CocoCategory = {
  id: number;
  name?: string;
  keypoints?: string[];
  skeleton?: number[][];
  supercategory?: string | null;
  parents?: unknown;
};

const RLE_SEGMENTATION_WARNING = (
  'The COCO file included run-length encoded segmentation masks that could not be decoded. '
  + 'Bounding boxes and other annotation data were imported, but those masks were skipped.'
);

const PROB_TOP_K = 25;
const PROB_EPSILON = 0.001;

const PROB_LENGTH_MISMATCH_WARNING = (
  'Some annotations had a "prob" array whose length did not match the number of categories. '
  + 'Class probabilities were ignored for those annotations; the primary category and score '
  + 'were imported instead.'
);
const PROB_DUPLICATE_CATEGORY_WARNING = (
  'The COCO file contains duplicate category names, so "prob" arrays cannot be mapped to '
  + 'class names. Class probabilities were ignored; primary categories and scores were '
  + 'imported instead.'
);
const DIVE_CONFIDENCE_PAIRS_INVALID_WARNING = (
  'Some annotations had malformed "dive_confidence_pairs" values. Those values were '
  + 'ignored; a valid "prob" vector or the primary category and score were imported instead.'
);
const SUPERCATEGORY_MULTI_PARENT_WARNING = (
  'Some COCO categories declare multiple parents via "parents", which DIVE cannot '
  + 'represent. Only single-parent "supercategory" or one-element "parents" edges were imported.'
);
const SUPERCATEGORY_DUPLICATE_CATEGORY_WARNING = (
  'The COCO file contains duplicate category names, so category hierarchy edges cannot be '
  + 'mapped to class names. The dataset type hierarchy was left unchanged.'
);
const CATEGORY_MISSING_NAME_WARNING = (
  'Some COCO categories have no non-empty string name. Those positional category slots were '
  + 'ignored when importing classifications and hierarchy edges.'
);
const SUPERCATEGORY_INVALID_WARNING = (
  'The category hierarchy in the COCO file could not be applied: {reason}. '
  + 'Annotations were imported without changing the dataset type hierarchy.'
);

function hasDuplicateCategoryNames(names: readonly (string | undefined)[]): boolean {
  const named = names.filter((name): name is string => typeof name === 'string' && name.length > 0);
  return new Set(named).size !== named.length;
}

function parentFromCategory(category: CocoCategory): string | undefined {
  if (typeof category.supercategory === 'string' && category.supercategory) {
    return category.supercategory;
  }
  if (Array.isArray(category.parents) && category.parents.length === 1) {
    const [candidate] = category.parents;
    if (typeof candidate === 'string' && candidate) {
      return candidate;
    }
  }
  return undefined;
}

function invalidCocoHierarchyMessage(reason: string): string {
  return SUPERCATEGORY_INVALID_WARNING.replace('{reason}', () => reason);
}

function confidencePairsFromProb(
  prob: unknown,
  orderedNames: readonly (string | undefined)[],
): [string, number][] | null {
  if (!Array.isArray(prob) || prob.length !== orderedNames.length) {
    return null;
  }
  const pairs: [string, number][] = [];
  prob.forEach((value, index) => {
    const name = orderedNames[index];
    if (typeof name !== 'string' || !name || typeof value !== 'number' || !Number.isFinite(value)) {
      return;
    }
    const clamped = Math.min(1, Math.max(0, value));
    if (clamped > PROB_EPSILON) {
      pairs.push([name, clamped]);
    }
  });
  pairs.sort((left, right) => right[1] - left[1]);
  return pairs.length ? pairs.slice(0, PROB_TOP_K) : null;
}

function confidencePairsFromDiveExtension(value: unknown): [string, number][] | undefined {
  if (!Array.isArray(value) || !value.length) {
    return undefined;
  }
  const pairs: [string, number][] = [];
  const names = new Set<string>();
  const valid = value.every((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2
      || typeof pair[0] !== 'string' || !pair[0]
      || typeof pair[1] !== 'number' || !Number.isFinite(pair[1])
      || pair[1] < 0 || pair[1] > 1 || names.has(pair[0])) {
      return false;
    }
    names.add(pair[0]);
    pairs.push([pair[0], pair[1]]);
    return true;
  });
  return valid ? pairs : undefined;
}

function hasValidBbox(annotation: CocoAnnotation): boolean {
  const { bbox } = annotation;
  return Array.isArray(bbox) && bbox.length === 4;
}

function extractPolygonCoordsLists(
  segmentation: CocoAnnotation['segmentation'],
): [number, number][][] {
  if (!segmentation || !Array.isArray(segmentation)) {
    return [];
  }
  const polygons = (
    segmentation.length > 0 && typeof segmentation[0] === 'number'
      ? [segmentation as number[]]
      : segmentation
  ) as Array<number[] | Record<string, unknown>>;
  const coordLists: [number, number][][] = [];
  polygons.forEach((polygon) => {
    if (Array.isArray(polygon)) {
      const coords: [number, number][] = [];
      for (let i = 0; i + 1 < polygon.length; i += 2) {
        coords.push([polygon[i], polygon[i + 1]]);
      }
      if (coords.length) {
        coordLists.push(coords);
      }
    }
  });
  return coordLists;
}

function bboxFromPoints(points: [number, number][]): [number, number, number, number] {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const xMin = Math.min(...xs);
  const yMin = Math.min(...ys);
  return [xMin, yMin, Math.max(...xs) - xMin, Math.max(...ys) - yMin];
}

/** Decode segmentation once; reuse for bounds check, bbox, and geometry. */
function segmentationCoordLists(
  annotation: CocoAnnotation,
): { coordLists: [number, number][][]; rleSkipped: boolean } {
  if (!annotation.segmentation) {
    return { coordLists: [], rleSkipped: false };
  }
  if (hasRleSegmentation(annotation)) {
    const coordLists = rlePolygonCoords(annotation.segmentation);
    return { coordLists, rleSkipped: !coordLists.length };
  }
  return { coordLists: extractPolygonCoordsLists(annotation.segmentation), rleSkipped: false };
}

function annotationHasImportableBounds(
  annotation: CocoAnnotation,
  coordLists?: [number, number][][],
): boolean {
  if (hasValidBbox(annotation)) {
    return true;
  }
  const lists = coordLists ?? segmentationCoordLists(annotation).coordLists;
  return lists.length > 0;
}

function missingBoundsError(annotationIds: Array<number | string>): string {
  const shown = annotationIds.slice(0, 10).join(', ');
  const extra = annotationIds.length > 10 ? ` (and ${annotationIds.length - 10} more)` : '';
  return (
    `${annotationIds.length} COCO annotation(s) cannot be imported because they have no bbox and `
    + `no usable polygon segmentation (ids: ${shown}${extra}). `
    + 'Provide bbox [x, y, width, height] or polygon segmentation as [[x1, y1, ...]]. '
    + 'An RLE mask supplies bounds only when it can be decoded.'
  );
}

function resolveCocoBbox(
  annotation: CocoAnnotation,
  coordLists?: [number, number][][],
): [number, number, number, number] {
  if (hasValidBbox(annotation)) {
    return annotation.bbox as [number, number, number, number];
  }
  const lists = coordLists ?? segmentationCoordLists(annotation).coordLists;
  const allPoints = lists.flat();
  if (allPoints.length) {
    return bboxFromPoints(allPoints);
  }
  throw new Error(missingBoundsError([annotation.id]));
}

function validateAnnotationBounds(
  annotations: CocoAnnotation[],
  coordListsByAnnotation?: WeakMap<CocoAnnotation, [number, number][][]>,
): void {
  const missingIds = annotations
    .filter((annotation) => !annotationHasImportableBounds(
      annotation,
      coordListsByAnnotation?.get(annotation),
    ))
    .map((annotation) => annotation.id);
  if (missingIds.length) {
    throw new Error(missingBoundsError(missingIds));
  }
}

type CocoAnnotation = {
  id: number;
  image_id: number;
  category_id: number;
  bbox?: [number, number, number, number];
  score?: number;
  track_id?: number;
  prob?: unknown;
  dive_confidence_pairs?: unknown;
  /**
   * COCO `iscrowd` flag (0 or 1). In the COCO spec, 0 means a single instance with
   * polygon `segmentation` ([[x1, y1, ...]]); 1 means a crowd region whose
   * `segmentation` is run-length encoded (RLE) as an object (e.g. { counts, size }).
   * Decodable RLE is traced to an outline polygon; undecodable masks keep bbox
   * (when present) and skip geometry.
   */
  iscrowd?: number;
  keypoints?: number[] | { xy: number[]; keypoint_category?: string; keypoint_category_id?: number; visible?: number }[];
  num_keypoints?: number;
  segmentation?: number[] | number[][] | Record<string, unknown>;
  dive_detection_attributes?: Record<string, unknown>;
  dive_track_attributes?: Record<string, unknown>;
  dive_notes?: string[];
  notes?: string[] | string;
  attributes?: Record<string, unknown>;
  track_attributes?: Record<string, unknown>;
};

type CocoVideo = {
  id: number;
  name?: string;
  annotation_fps?: unknown;
};

/** Any KWCOCO document that carries a category block, with or without media behind it. */
type CocoCategoryDocument = {
  categories: CocoCategory[];
};

type CocoDocument = CocoCategoryDocument & {
  info?: Record<string, unknown>;
  images: CocoImage[];
  annotations: CocoAnnotation[];
  videos?: CocoVideo[];
  keypoint_categories?: { id: number; name: string }[];
};

/**
 * Frame rate recorded on the video, the COCO counterpart of the VIAME CSV
 * header's fps. Neither COCO nor kwcoco define one, so this reads the field
 * VIAME writes on the video entry; an image sequence describes no video and
 * carries none, which is not an error.
 */
function frameRateFromDocument(document: CocoDocument): number | undefined {
  const videos = Array.isArray(document.videos) ? document.videos : [];
  for (let i = 0; i < videos.length; i += 1) {
    const rate = videos[i]?.annotation_fps;
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) {
      return rate;
    }
  }
  return undefined;
}

/** True when segmentation is COCO RLE / crowd (`iscrowd: 1` or a counts dict). */
function hasRleSegmentation(annotation: CocoAnnotation): boolean {
  if (annotation.iscrowd) {
    return true;
  }
  const { segmentation } = annotation;
  return Boolean(segmentation) && !Array.isArray(segmentation);
}

function buildFeatureGeometry(
  annotation: CocoAnnotation,
  category?: CocoCategory,
  precomputed?: { coordLists: [number, number][][]; rleSkipped: boolean },
  keypointCategories: { id: number; name: string }[] = [],
): { geometry?: GeoJSON.FeatureCollection<TrackSupportedFeature, GeoJSON.GeoJsonProperties>; rleSkipped: boolean } {
  const geometryFeatures:
    GeoJSON.Feature<TrackSupportedFeature, GeoJSON.GeoJsonProperties>[] = [];
  const resolved = precomputed ?? segmentationCoordLists(annotation);
  const { rleSkipped } = resolved;
  // Largest outline only for RLE (server parity); holes / extra components are dropped.
  const coordLists = hasRleSegmentation(annotation) && resolved.coordLists.length
    ? [resolved.coordLists[0]]
    : resolved.coordLists;
  coordLists.forEach((coords) => {
    geometryFeatures.push({
      type: 'Feature',
      properties: { key: '' },
      geometry: {
        type: 'Polygon',
        coordinates: [coords],
      },
    });
  });

  const keypoints = annotation.keypoints || [];
  const points = new Map<string, number[]>();
  if (keypoints.length && typeof keypoints[0] === 'number') {
    const flat = keypoints as number[];
    (category?.keypoints || []).forEach((label, i) => {
      if (i * 3 + 2 < flat.length && flat[i * 3 + 2] > 0) points.set(label, flat.slice(i * 3, i * 3 + 2));
    });
  } else {
    keypoints.forEach((kp) => {
      if (typeof kp === 'number') return;
      const label = kp.keypoint_category || keypointCategories.find((k) => k.id === kp.keypoint_category_id)?.name;
      if (label && (kp.visible ?? 2) > 0) points.set(label, kp.xy);
    });
  }
  points.forEach((point, label) => {
    if (!Array.isArray(point) || point.length < 2 || !point.slice(0, 2).every(Number.isFinite)) return;
    geometryFeatures.push({ type: 'Feature', properties: { key: label }, geometry: { type: 'Point', coordinates: point.slice(0, 2) } });
  });
  const line = orderedHeadTail(geometryFeatures);
  if (line) geometryFeatures.push({ type: 'Feature', properties: { key: 'HeadTails' }, geometry: { type: 'LineString', coordinates: line } });

  if (!geometryFeatures.length) {
    return { rleSkipped };
  }
  return {
    geometry: {
      type: 'FeatureCollection' as const,
      features: geometryFeatures,
    },
    rleSkipped,
  };
}

function isCocoJson(value: unknown): value is CocoDocument {
  if (!value || typeof value !== 'object') return false;
  const document = value as Partial<CocoDocument>;
  return Array.isArray(document.images)
    && Array.isArray(document.annotations)
    && Array.isArray(document.categories);
}

/**
 * Whether a document is a DIVE species list: a KWCOCO category block and nothing else.
 *
 * A species list is the `categories` array of a KWCOCO file with no media and no annotations
 * behind it, so it declares which classes a dataset may use without asserting that any of them
 * were observed. `isCocoJson` requires `images` and `annotations`, so a curated list is not a
 * COCO document by that test and callers must check this predicate first. A file that carries
 * media or annotations is an ordinary COCO document even when its annotation list is empty.
 */
function isCocoSpeciesList(value: unknown): value is CocoCategoryDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const document = value as Record<string, unknown>;
  const { categories } = document;
  if (!Array.isArray(categories) || !categories.length) return false;
  if (!categories.every((c) => !!c && typeof c === 'object' && !Array.isArray(c))) return false;
  if (!categories.some((c) => {
    const { name } = c as CocoCategory;
    return typeof name === 'string' && !!name;
  })) return false;
  const hasMedia = Array.isArray(document.images) && document.images.length > 0;
  const hasAnnotations = Array.isArray(document.annotations) && document.annotations.length > 0;
  return !hasMedia && !hasAnnotations;
}

/**
 * Category names a KWCOCO category block uses more than once, in first-seen order.
 *
 * A repeat makes a species list ambiguous: two slots claim the same class and may disagree
 * about its parent, and `typeHierarchyFromCategories` drops the whole hierarchy rather than
 * guess. A species list is imported for its classes, so callers fail the import on a repeat
 * instead of declaring the de-duplicated names.
 */
function repeatedCategoryNames(document: CocoCategoryDocument): string[] {
  const seen = new Set<string>();
  const repeated: string[] = [];
  document.categories.forEach((category) => {
    const { name } = category;
    if (typeof name !== 'string' || !name) return;
    if (seen.has(name) && !repeated.includes(name)) repeated.push(name);
    seen.add(name);
  });
  return repeated;
}

/**
 * Species names a KWCOCO category block declares, in file order without repeats.
 * Nameless category slots are skipped; `typeHierarchyFromCategories` reports them, so this
 * does not warn a second time for the same file. Repeats are folded together here only so
 * the reader never declares a name twice; `repeatedCategoryNames` is how an import decides
 * whether to accept the file at all.
 */
function speciesListFromCategories(document: CocoCategoryDocument): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  document.categories.forEach((category) => {
    const { name } = category;
    if (typeof name !== 'string' || !name || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  });
  return names;
}

function typeHierarchyFromCategories(
  document: CocoDocument | CocoCategoryDocument,
): { hierarchy?: Record<string, string>; warnings: string[] } {
  const warnings: string[] = [];
  if (document.categories.some((category) => Array.isArray(category.parents)
    && category.parents.length > 1)) {
    warnings.push(SUPERCATEGORY_MULTI_PARENT_WARNING);
  }
  const names = document.categories.map((category) => category.name);
  if (names.some((name) => typeof name !== 'string' || !name)) {
    warnings.push(CATEGORY_MISSING_NAME_WARNING);
  }
  if (hasDuplicateCategoryNames(names)) {
    warnings.push(SUPERCATEGORY_DUPLICATE_CATEGORY_WARNING);
    return { warnings };
  }
  const hierarchy: Record<string, string> = {};
  document.categories.forEach((category) => {
    const { name } = category;
    const parent = parentFromCategory(category);
    if (typeof name === 'string' && name && parent && name !== parent) {
      hierarchy[name] = parent;
    }
  });
  return Object.keys(hierarchy).length ? { hierarchy, warnings } : { warnings };
}

function imageFrameMap(document: CocoDocument): Record<number, number> {
  const sorted = [...document.images].sort(
    (a, b) => strNumericCompare(a.file_name, b.file_name),
  );
  const map: Record<number, number> = {};
  sorted.forEach((img, idx) => {
    map[img.id] = img.frame_index ?? idx;
  });
  return map;
}

async function parseFile(path: string): Promise<[AnnotationSchema, Record<string, unknown>, string[]]> {
  const parsed = await fs.readJSON(path);
  if (!isCocoJson(parsed)) {
    throw new Error('JSON does not match COCO format');
  }
  const categoriesById = Object.fromEntries(parsed.categories.map((c) => [c.id, c]));
  const orderedCategoryNames = parsed.categories.map((category) => category.name);
  const duplicateCategoryNames = hasDuplicateCategoryNames(orderedCategoryNames);
  const frameByImageId = imageFrameMap(parsed);
  const tracks: AnnotationSchema['tracks'] = {};
  const classificationSourceByTrack = new Map<number, { frame: number; annotationId: number }>();
  let skippedRleMasks = false;
  let probLengthMismatch = false;
  let probIgnoredForDuplicates = false;
  let diveConfidencePairsInvalid = false;

  // Decode each segmentation once; reuse for bounds check, bbox, and geometry.
  const segByAnnotation = new WeakMap<CocoAnnotation, {
    coordLists: [number, number][][];
    rleSkipped: boolean;
  }>();
  const coordListsByAnnotation = new WeakMap<CocoAnnotation, [number, number][][]>();
  parsed.annotations.forEach((annotation) => {
    const resolved = segmentationCoordLists(annotation);
    segByAnnotation.set(annotation, resolved);
    coordListsByAnnotation.set(annotation, resolved.coordLists);
  });
  validateAnnotationBounds(parsed.annotations, coordListsByAnnotation);

  parsed.annotations.forEach((annotation) => {
    const frame = frameByImageId[annotation.image_id];
    if (frame === undefined) return;
    const precomputed = segByAnnotation.get(annotation)
      ?? segmentationCoordLists(annotation);
    const [x, y, w, h] = resolveCocoBbox(annotation, precomputed.coordLists);
    const bounds: [number, number, number, number] = [x, y, x + w, y + h];
    const trackId = annotation.track_id ?? annotation.id;
    const category = categoriesById[annotation.category_id];
    const categoryName = category?.name || 'unknown';
    let confidencePairs: [string, number][] = [[categoryName, annotation.score ?? 1.0]];
    const hasDiveConfidencePairs = Object.prototype.hasOwnProperty.call(
      annotation,
      'dive_confidence_pairs',
    );
    const exactPairs = confidencePairsFromDiveExtension(annotation.dive_confidence_pairs);
    if (exactPairs !== undefined) {
      confidencePairs = exactPairs;
    } else {
      if (hasDiveConfidencePairs) {
        diveConfidencePairsInvalid = true;
      }
      if (Array.isArray(annotation.prob)) {
        if (duplicateCategoryNames) {
          probIgnoredForDuplicates = true;
        } else {
          const probPairs = confidencePairsFromProb(annotation.prob, orderedCategoryNames);
          if (probPairs === null && annotation.prob.length !== orderedCategoryNames.length) {
            probLengthMismatch = true;
          } else if (probPairs) {
            confidencePairs = probPairs;
          }
        }
      }
    }
    if (!tracks[trackId]) {
      tracks[trackId] = {
        id: trackId,
        begin: frame,
        end: frame,
        attributes: {},
        confidencePairs,
        features: [],
      };
    }
    const track = tracks[trackId];
    const trackAttributes = annotation.dive_track_attributes || annotation.track_attributes;
    if (trackAttributes && typeof trackAttributes === 'object') {
      track.attributes = { ...track.attributes, ...trackAttributes };
    }
    track.begin = Math.min(track.begin, frame);
    track.end = Math.max(track.end, frame);
    const feature: AnnotationSchema['tracks'][number]['features'][number] = {
      frame,
      bounds,
    };
    const featureAttributes = annotation.dive_detection_attributes || annotation.attributes;
    if (featureAttributes && typeof featureAttributes === 'object') {
      feature.attributes = featureAttributes;
    }
    const noteField = annotation.dive_notes ?? annotation.notes;
    if (Array.isArray(noteField)) {
      const normalized = noteField
        .map((entry) => `${entry}`.trim())
        .filter((entry) => entry.length > 0);
      if (normalized.length) {
        feature.notes = normalized;
      }
    } else if (typeof noteField === 'string' && noteField.trim()) {
      feature.notes = [noteField.trim()];
    }
    const { geometry, rleSkipped } = buildFeatureGeometry(
      annotation,
      category,
      precomputed,
      parsed.keypoint_categories,
    );
    if (rleSkipped) {
      skippedRleMasks = true;
    }
    if (geometry) {
      feature.geometry = geometry;
    }
    track.features.push(feature);
    const classificationSource = classificationSourceByTrack.get(trackId);
    // Classification is track-level. Prefer the temporal endpoint; ties use the intrinsic
    // annotation id, so the result does not depend on the order records appear in the file.
    if (classificationSource === undefined
      || frame > classificationSource.frame
      || (frame === classificationSource.frame && annotation.id > classificationSource.annotationId)) {
      track.confidencePairs = confidencePairs;
      classificationSourceByTrack.set(trackId, { frame, annotationId: annotation.id });
    }
  });

  const annotations: AnnotationSchema = { version: 2, tracks, groups: {} };
  const processed = processTrackAttributes(Object.values(annotations.tracks));
  const warnings: string[] = [];
  if (skippedRleMasks) warnings.push(RLE_SEGMENTATION_WARNING);
  if (probLengthMismatch) warnings.push(PROB_LENGTH_MISMATCH_WARNING);
  if (probIgnoredForDuplicates) warnings.push(PROB_DUPLICATE_CATEGORY_WARNING);
  if (diveConfidencePairsInvalid) warnings.push(DIVE_CONFIDENCE_PAIRS_INVALID_WARNING);
  const meta: Record<string, unknown> = { attributes: processed.attributes };
  // Surfaced the same way the VIAME CSV path surfaces its header fps.
  const fps = frameRateFromDocument(parsed);
  if (fps !== undefined) {
    meta.fps = fps;
  }
  // Restore the per-dataset station metadata namespaced under `info.dive_dataset_info`; the
  // caller merges it into the dataset's metadata. Omitted when absent/empty.
  const { dive_dataset_info: datasetInfo } = parsed.info ?? {};
  if (typeof datasetInfo === 'object' && !isEmpty(datasetInfo)) {
    meta.datasetInfo = datasetInfo;
  }
  return [annotations, meta, warnings];
}

function frameNameForExport(frame: number, meta: JsonConfig): string {
  if (meta.type === 'image-sequence') {
    return meta.originalImageFiles[frame] || `frame_${frame.toString().padStart(6, '0')}.jpg`;
  }
  return `frame_${frame.toString().padStart(6, '0')}.jpg`;
}

async function serializeFile(
  path: string,
  data: AnnotationSchema,
  meta: JsonConfig,
  typeFilter = new Set<string>(),
  options = {
    excludeBelowThreshold: false,
  },
) {
  const featurePoints = (feature: AnnotationSchema['tracks'][number]['features'][number]) => {
    const geometry = feature?.geometry?.features || [];
    const hasLine = geometry.some((f) => f.geometry.type === 'LineString' && f.properties?.key === 'HeadTails');
    return new Map((hasLine ? syncHeadTail(geometry) : geometry)
      .filter((f) => f.geometry.type === 'Point' && f.properties?.key)
      .map((f) => [f.properties?.key as string, (f.geometry as GeoJSON.Point).coordinates.slice(0, 2)]));
  };
  const names = new Set(Object.values(data.tracks).flatMap((t) => t.features.flatMap((f) => [...featurePoints(f).keys()])));
  const spine = [...names].filter((k) => spineIndex(k) !== null).sort((a, b) => (spineIndex(a) as number) - (spineIndex(b) as number));
  const labels = ['head', ...spine, 'tail', ...[...names].filter((k) => k !== 'head' && k !== 'tail' && spineIndex(k) === null).sort()];
  const images = new Map<number, CocoImage>();
  const annotations: CocoAnnotation[] = [];
  let annotationId = 1;
  const thresholds = meta.confidenceFilters || {};
  const defaultThreshold = thresholds.default ?? 0;
  const pairsByTrack = new Map<number, [string, number][]>();
  const categoryNames: string[] = [];
  const addCategoryName = (name: string) => {
    if (!categoryNames.includes(name)) {
      categoryNames.push(name);
    }
  };
  const hierarchy = meta.typeHierarchy || {};

  Object.values(data.tracks).forEach((track) => {
    const filteredPairs = track.confidencePairs.filter(([name, score]) => {
      const keepType = typeFilter.size === 0 || typeFilter.has(name);
      const keepThreshold = !options.excludeBelowThreshold || score >= (thresholds[name] ?? defaultThreshold);
      return keepType && keepThreshold;
    });
    if (!filteredPairs.length) return;
    const pairs = filteredPairs.map(([name, score]) => [name, score] as [string, number]);
    pairsByTrack.set(track.id, pairs);
    pairs.forEach(([name]) => addCategoryName(name));
  });

  Object.keys(hierarchy).sort().forEach(addCategoryName);
  Array.from(new Set(Object.values(hierarchy))).sort().forEach(addCategoryName);
  const categories = new Map(categoryNames.map((name, index) => [name, index + 1]));

  // Video datasets record annotation FPS on a one-entry `videos` table (VIAME
  // convention). Image sequences omit it so re-import does not treat them as video.
  const emitVideo = (
    meta.type === 'video'
    && typeof meta.fps === 'number'
    && Number.isFinite(meta.fps)
    && meta.fps > 0
  );

  Object.values(data.tracks).forEach((track) => {
    const pairs = pairsByTrack.get(track.id);
    if (!pairs) return;
    const [className, score] = [...pairs].sort((a, b) => b[1] - a[1])[0];
    const categoryId = categories.get(className) as number;
    const probabilityByName = new Map(pairs);
    const prob = categoryNames.map((name) => probabilityByName.get(name) || 0);

    track.features.forEach((feature) => {
      if (!feature?.bounds) return;
      const [x1, y1, x2, y2] = feature.bounds;
      const imageId = feature.frame + 1;
      if (!images.has(imageId)) {
        images.set(imageId, {
          id: imageId,
          file_name: frameNameForExport(feature.frame, meta),
          frame_index: feature.frame,
          ...(emitVideo ? { video_id: 1 } : {}),
        });
      }
      const points = featurePoints(feature);
      annotations.push({
        id: annotationId,
        image_id: imageId,
        category_id: categoryId,
        track_id: track.id,
        bbox: [x1, y1, Math.max(0, x2 - x1), Math.max(0, y2 - y1)],
        score,
        prob,
        ...(points.size ? { keypoints: labels.flatMap((k) => (points.has(k) ? [...points.get(k)!, 2] : [0, 0, 0])), num_keypoints: points.size } : {}),
        dive_confidence_pairs: pairs.map(([name, confidence]) => [name, confidence]),
        ...(feature.attributes ? { dive_detection_attributes: feature.attributes } : {}),
        ...(track.attributes ? { dive_track_attributes: track.attributes } : {}),
        ...(feature.notes && feature.notes.length > 0 ? { dive_notes: feature.notes } : {}),
      });
      annotationId += 1;
    });
  });

  const categoryDocs: CocoCategory[] = Array.from(categories.entries()).map(([name, id]) => ({
    id,
    name,
    keypoints: labels,
    skeleton: Array.from({ length: labels.indexOf('tail') }, (_, i) => [i + 1, i + 2]),
    ...(hierarchy[name] ? { supercategory: hierarchy[name] } : {}),
  }));
  // datasetInfo rides in the `info` block + dive_extensions; omitted entirely when empty.
  const datasetInfo = meta.datasetInfo && !isEmpty(meta.datasetInfo) ? meta.datasetInfo : undefined;
  const info: CocoDocument['info'] = {
    description: `DIVE export for ${meta.name}`,
    dive_extensions: [
      'dive_detection_attributes',
      'dive_track_attributes',
      'dive_notes',
      'dive_confidence_pairs',
      ...(datasetInfo ? ['dive_dataset_info'] : []),
    ],
    ...(datasetInfo ? { dive_dataset_info: datasetInfo } : {}),
  };
  const output: CocoDocument = {
    info,
    images: Array.from(images.values()),
    annotations,
    categories: categoryDocs,
    ...(emitVideo ? {
      videos: [{ id: 1, name: meta.name, annotation_fps: meta.fps }],
    } : {}),
  };
  await fs.writeJSON(path, output, { spaces: 2 });
  return path;
}

export {
  CATEGORY_MISSING_NAME_WARNING,
  DIVE_CONFIDENCE_PAIRS_INVALID_WARNING,
  PROB_DUPLICATE_CATEGORY_WARNING,
  PROB_LENGTH_MISMATCH_WARNING,
  PROB_TOP_K,
  RLE_SEGMENTATION_WARNING,
  SUPERCATEGORY_DUPLICATE_CATEGORY_WARNING,
  SUPERCATEGORY_MULTI_PARENT_WARNING,
  invalidCocoHierarchyMessage,
  isCocoJson,
  isCocoSpeciesList,
  parseFile,
  repeatedCategoryNames,
  serializeFile,
  speciesListFromCategories,
  typeHierarchyFromCategories,
};
