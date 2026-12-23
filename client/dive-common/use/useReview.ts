import { orderedMultiCamCameraNames } from 'dive-common/multicamDisplay';
import { orderedHeadTail } from 'vue-media-annotator/headTail';
/**
 * State behind the Review page: the datasets under review (with their
 * tracks held in memory), the query, the grid settings, the rendered
 * chips, and the type edits waiting to be saved back.
 */
import {
  computed, effectScope, inject, provide, reactive, ref, Ref, watch,
} from 'vue';
import { debounce } from 'lodash';
import type { Api, DatasetConfig } from 'dive-common/apispec';
import type { ScoringDatasetSummary } from 'dive-common/scoring/types';
import type { Feature, TrackData } from 'vue-media-annotator/track';
import type { AnnotationId, ConfidencePair } from 'vue-media-annotator/BaseAnnotation';
import type { RectBounds } from 'vue-media-annotator/utils';
import StyleManager from 'vue-media-annotator/StyleManager';
import {
  acceptPairAsCorrect, compileHierarchy, reassignPairs, TypeHierarchyIndex,
} from 'dive-common/typeHierarchy';
import { createFrameSource, FrameSource } from 'dive-common/review/frameSource';
import createReviewRequestQueue from 'dive-common/review/requestQueue';
import { createChipStore, ChipStore } from 'dive-common/review/chipStore';
import {
  buildReviewItems, CameraMembership, collectAttributeKeys, collectTypes, findTrackAt as findTrackIn,
  frameRefFor, groupReviewItems, groupSightingItems, sortReviewItems, trackSightingId,
} from 'dive-common/review/reviewItems';
import { usePersistentGridSettings } from 'dive-common/review/gridSettings';
import { usePersistentReviewSettings } from 'dive-common/review/reviewSettings';
import { clientSettings } from 'dive-common/store/settings';
import { createFeatureRegionTester } from 'vue-media-annotator/use/suppression';
import {
  BEST_VIEW_ATTRIBUTE, SIGHTING_ATTRIBUTE, SIGHTING_OFFSET_ATTRIBUTE, detectionAttribute,
  freshSightingId, isBestView, isTruthyAttribute, sightingConcern, sightingOffsetOf,
} from 'dive-common/sightings';
import {
  DEFAULT_REVIEW_QUERY,
  ReviewEntry,
  ReviewGridSettings,
  ReviewItem,
  ReviewPolygon,
  ReviewQuery,
  ReviewSettings,
  ReviewSortOrder,
} from 'dive-common/review/types';

const CHIP_OUTLINE = '#00e5ff';

/** Geometry edits for one keyframe; omitted fields are left alone, null removes a point. */
export interface ReviewGeometryEdit {
  bounds?: RectBounds;
  polygons?: ReviewPolygon[];
  head?: [number, number] | null;
  tail?: [number, number] | null;
}

/** One view of a sighting as the grid shows it. */
export interface ReviewViewState {
  type: string;
  confidence: number;
  /** Whether this detection is counted: not under a suppression region and not flagged suppressed. */
  counted: boolean;
  /** Counted although a region covers it. */
  bestView: boolean;
  /** Pixels to the detection its sighting id came from, or null. */
  offset: number | null;
}

export type ReviewApi = Pick<Api,
  'loadConfig' | 'peekConfig' | 'loadDetections' | 'loadReviewTracks' | 'saveDetections'
  | 'listScoringDatasets' | 'pickScoringDataset' | 'listReviewDatasets' | 'pickReviewDataset'
  | 'resolveReviewDatasetId'>;

export interface ReviewServiceDeps {
  api: ReviewApi;
}

/** `queued` datasets were picked but load only once results are wanted. */
export type ReviewDatasetStatus = 'queued' | 'loading' | 'ready' | 'error';

export interface ReviewDataset {
  id: string;
  name: string;
  type?: string;
  status: ReviewDatasetStatus;
  error?: string;
  trackCount: number;
  /** True when the media can be cropped into chips. */
  croppable: boolean;
}

export interface ReviewService {
  datasets: Readonly<Ref<ReviewDataset[]>>;
  available: Readonly<Ref<ScoringDatasetSummary[]>>;
  query: ReviewQuery;
  grid: ReviewGridSettings;
  settings: ReviewSettings;
  sort: Ref<ReviewSortOrder>;
  items: Readonly<Ref<ReviewItem[]>>;
  /** Items grouped into grid entries (one per track across its cameras). */
  entries: Readonly<Ref<ReviewEntry[]>>;
  /**
   * Show one entry per sighting (every detection sharing a sighting id)
   * instead of one per track.
   */
  groupBySighting: Ref<boolean>;
  /** True when a loaded dataset carries sighting ids. */
  hasSightings: Readonly<Ref<boolean>>;
  /** Bumps whenever tracks load or change; computeds that read tracks depend on it. */
  dataRevision: Readonly<Ref<number>>;
  /** True once tracks or the query changed after the last run. */
  stale: Readonly<Ref<boolean>>;
  /** Bumps each time the query runs, so grids can return to their first page. */
  queryGeneration: Readonly<Ref<number>>;
  types: Readonly<Ref<string[]>>;
  knownTypes: Readonly<Ref<string[]>>;
  attributeKeys: Readonly<Ref<string[]>>;
  pendingCount: Readonly<Ref<number>>;
  saving: Readonly<Ref<boolean>>;
  loading: Readonly<Ref<boolean>>;
  error: Readonly<Ref<string | null>>;
  chipStore: ChipStore;
  datasetName(id: string): string;
  refreshAvailable(): Promise<void>;
  addDataset(id: string, summary?: ScoringDatasetSummary, options?: { defer?: boolean }): Promise<void>;
  loadQueued(): Promise<void>;
  addDatasets(ids: string[]): Promise<void>;
  removeDataset(id: string): void;
  reloadDataset(id: string): Promise<void>;
  runQuery(): void;
  trackOf(datasetId: string, trackId: AnnotationId): TrackData | undefined;
  /** The item's live top type/confidence after any edits. */
  currentType(item: ReviewItem): { type: string; confidence: number };
  /** The colour the annotator draws a type in (custom dataset styles applied). */
  colorFor(type: string): string;
  /** Frames per second the dataset is annotated at, or 0 when unknown. */
  datasetFps(id: string): number;
  /** The multicamera parent a camera dataset was expanded from, or the id itself. */
  parentOf(id: string): string;
  /** Load a dataset that is not loaded yet; true once its tracks are in memory. */
  ensureLoaded(id: string): Promise<boolean>;
  /** The loaded track whose keyframe box on `frame` overlaps `bounds` by at least `minIou`. */
  findTrackAt(datasetId: string, frame: number, bounds: RectBounds, minIou?: number): TrackData | undefined;
  /** Add a track to a loaded dataset under a free id; written on the next save. */
  insertTrack(datasetId: string, track: Omit<TrackData, 'id'>): TrackData | undefined;
  /** A grid item for one loaded track, under `key` when given. */
  itemFor(datasetId: string, trackId: AnnotationId, key?: string): ReviewItem | null;
  /** Every track of a loaded dataset as currently edited. */
  tracksOf(datasetId: string): TrackData[];
  /** Forget an inserted track that was never saved; nothing is written for it. */
  discardTrack(datasetId: string, trackId: AnnotationId): void;
  /** Remove a track by id; deleted on the next save. */
  deleteTrackById(datasetId: string, trackId: AnnotationId): void;
  /** Add a keyframe with a box to a track, e.g. where one camera lacks a detection. */
  addKeyframe(item: ReviewItem, frame: number, bounds: RectBounds): void;
  /** Remove the track behind an item; written on the next save. */
  deleteTrack(item: ReviewItem): void;
  isPending(item: ReviewItem): boolean;
  assignType(item: ReviewItem, type: string): void;
  acceptType(item: ReviewItem): void;
  /** Change a keyframe's box, polygons or head/tail points; re-renders the item's chips. */
  updateGeometry(item: ReviewItem, frame: number, edit: ReviewGeometryEdit): void;
  /** The item's live type and whether it is the view of its sighting that is counted. */
  viewState(item: ReviewItem): ReviewViewState;
  /** The states of an entry's views that reach the query's confidence (all when none does). */
  confidentViews(entry: ReviewEntry): ReviewViewState[];
  /** Take a view out of its sighting: a different animal, counted on its own. */
  splitView(item: ReviewItem): void;
  /** Count the sighting in this view and in no other view of the entry. */
  countView(entry: ReviewEntry, item: ReviewItem): void;
  /** Make `others` views of `target`'s animal: one sighting, counted once. */
  mergeEntries(target: ReviewEntry, others: readonly ReviewEntry[]): void;
  save(): Promise<void>;
  discardChanges(): Promise<boolean>;
  refreshOnResume(): Promise<boolean>;
  clearError(): void;
  dispose(): void;
}

interface LoadedDataset {
  config: DatasetConfig;
  tracks: Map<AnnotationId, TrackData>;
  hierarchy: TypeHierarchyIndex;
  frameSource: FrameSource | null;
  pending: Set<AnnotationId>;
  /**
   * Monotonic edit version per pending track. A save snapshots these and only
   * acknowledges a track when the version still matches, so an edit made while
   * the request is in flight stays dirty.
   */
  pendingVersions: Map<AnnotationId, number>;
  /** Tracks removed here and not yet deleted on the platform. */
  deleted: Set<AnnotationId>;
  /** Whether any track carried a sighting id when loaded. */
  sightings: boolean;
  /** Suppression-region testers per frame, valid for one data revision and type. */
  regions?: { revision: number; type: string; byFrame: Map<number, (feature: Feature | undefined) => boolean> };
}

type GeoFeature = NonNullable<Feature['geometry']>['features'][number];

function featureKey(geo: GeoFeature): unknown {
  return (geo.properties as { key?: unknown } | null)?.key;
}

/** Write a head/tail point into the keyframe the way DIVE stores it. */
function setKeypoint(feature: Feature, key: 'head' | 'tail', point: [number, number] | null) {
  const collection = feature.geometry || { type: 'FeatureCollection' as const, features: [] };
  const remaining = collection.features.filter(
    (geo) => !(geo.geometry.type === 'Point' && featureKey(geo) === key),
  );
  if (point) {
    remaining.push({
      type: 'Feature',
      properties: { key },
      geometry: { type: 'Point', coordinates: [point[0], point[1]] },
    });
  }
  collection.features = remaining;
  // eslint-disable-next-line no-param-reassign
  feature.geometry = collection;
  if (point) {
    // eslint-disable-next-line no-param-reassign
    feature[key] = [point[0], point[1]];
  } else {
    // eslint-disable-next-line no-param-reassign
    delete feature[key];
  }
}

/** Keep the head-to-tail line in step with its end points. */
function syncHeadTailLine(feature: Feature) {
  const collection = feature.geometry;
  if (!collection) return;
  const head = collection.features.find((g) => g.geometry.type === 'Point' && featureKey(g) === 'head');
  const tail = collection.features.find((g) => g.geometry.type === 'Point' && featureKey(g) === 'tail');
  collection.features = collection.features.filter(
    (geo) => !(geo.geometry.type === 'LineString' && featureKey(geo) === 'HeadTails'),
  );
  if (head && tail && head.geometry.type === 'Point' && tail.geometry.type === 'Point') {
    collection.features.push({
      type: 'Feature',
      properties: { key: 'HeadTails' },
      geometry: { type: 'LineString', coordinates: orderedHeadTail(collection.features) || [head.geometry.coordinates, tail.geometry.coordinates] },
    });
  }
}

/** Replace the outer rings of the keyframe's polygons, in order. */
function setPolygons(feature: Feature, polygons: ReviewPolygon[]) {
  const collection = feature.geometry;
  if (!collection) return;
  let index = 0;
  collection.features.forEach((geo) => {
    if (geo.geometry.type !== 'Polygon') return;
    const ring = polygons[index];
    index += 1;
    if (!ring || ring.length < 3) return;
    const holes = geo.geometry.coordinates.slice(1);
    // eslint-disable-next-line no-param-reassign
    geo.geometry.coordinates = [[...ring.map(([x, y]) => [x, y]), [ring[0][0], ring[0][1]]], ...holes];
  });
}

function topPair(pairs: readonly ConfidencePair[]): { type: string; confidence: number } {
  const top = pairs.reduce<ConfidencePair | null>(
    (acc, pair) => (acc === null || pair[1] > acc[1] ? pair : acc),
    null,
  );
  return top ? { type: top[0], confidence: top[1] } : { type: '', confidence: 0 };
}

export function createReviewService(deps: ReviewServiceDeps): ReviewService {
  const scope = effectScope(true);
  const service = scope.run(() => createScopedReviewService(deps))!;
  const { dispose } = service;
  service.dispose = () => {
    dispose();
    scope.stop();
  };
  return service;
}

function createScopedReviewService(deps: ReviewServiceDeps): ReviewService {
  const { api } = deps;
  const requests = createReviewRequestQueue();
  let disposed = false;
  const datasets = ref<ReviewDataset[]>([]);
  const available = ref<ScoringDatasetSummary[]>([]);
  const query = reactive<ReviewQuery>({ ...DEFAULT_REVIEW_QUERY });
  const grid = usePersistentGridSettings();
  const settings = usePersistentReviewSettings();
  const sort = ref<ReviewSortOrder>('confidence-desc');
  const groupBySighting = ref(false);
  /** Entry order fixed when the query runs, so edits never reshuffle the grid. */
  let entryRanks = new Map<string, number>();
  const items = ref<ReviewItem[]>([]);
  const dataRevision = ref(0);
  const stale = ref(false);
  const queryGeneration = ref(0);
  const saving = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);
  /** Tracks and media, deliberately outside Vue reactivity (they can be large). */
  const loaded = new Map<string, LoadedDataset>();
  /** Loads still in flight, so a removal during load is honoured. */
  const loadTokens = new Map<string, symbol>();
  const loadPromises = new Map<string, Promise<void>>();
  /** Type colours as the annotator assigns them, seeded from each dataset's custom styles. */
  const styles = new StyleManager({ markChangesPending: () => undefined });
  /** Camera datasets expanded from a multicamera parent. */
  const memberships = new Map<string, CameraMembership>();
  const parentNames = new Map<string, string>();
  const selectedDatasets = computed<ReviewDataset[]>(() => {
    // Keep cameras separate internally for reads, edits, and saves; present one sequence row.
    const groups = new Map<string, ReviewDataset[]>();
    datasets.value.forEach((dataset) => {
      const id = memberships.get(dataset.id)?.parent ?? dataset.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id)!.push(dataset);
    });
    return Array.from(groups, ([id, cameras]) => {
      if (!parentNames.has(id)) return cameras[0];
      const status = (['loading', 'error', 'queued', 'ready'] as ReviewDatasetStatus[])
        .find((value) => cameras.some((camera) => camera.status === value))!;
      const trackIds = new Set(cameras.flatMap((camera) => [...(loaded.get(camera.id)?.tracks.keys() || [])]));
      return {
        id,
        name: parentNames.get(id)!,
        type: 'multi',
        status,
        error: cameras.filter((camera) => camera.error).map((camera) => `${camera.name}: ${camera.error}`).join('\n') || undefined,
        trackCount: trackIds.size,
        croppable: cameras.some((camera) => camera.croppable),
      };
    });
  });

  // Query changes apply as soon as they settle; the grid only reshuffles
  // for those, never for edits made in it.
  const runQuerySettled = debounce(() => runQuery(), 200);
  watch(query, () => {
    stale.value = true;
    runQuerySettled();
  }, { deep: true });

  const chipStore = createChipStore({
    frameSourceFor: (datasetId) => loaded.get(datasetId)?.frameSource ?? null,
  }, {
    padding: grid.padding, size: 256, aspect: 1, outline: CHIP_OUTLINE,
  });

  function fail(reason: unknown, fallback: string) {
    const message = reason instanceof Error ? reason.message : String(reason || fallback);
    error.value = message || fallback;
  }

  function datasetName(id: string) {
    return parentNames.get(id) || datasets.value.find((d) => d.id === id)?.name
      || available.value.find((d) => d.id === id)?.name
      || id;
  }

  function entry(id: string) {
    return datasets.value.find((d) => d.id === id);
  }

  function patch(id: string, changes: Partial<ReviewDataset>) {
    datasets.value = datasets.value.map((d) => (d.id === id ? { ...d, ...changes } : d));
  }

  async function refreshAvailable() {
    const listDatasets = api.listReviewDatasets ?? api.listScoringDatasets;
    if (!listDatasets) return;
    try {
      const result = await requests.run(() => listDatasets());
      if (!disposed) available.value = result;
    } catch (err) {
      fail(err, 'Could not list datasets');
    }
  }

  function loadConfig(id: string) {
    return api.peekConfig ? api.peekConfig(id) : api.loadConfig(id);
  }

  function frameSourceFor(config: DatasetConfig): FrameSource | null {
    try {
      return createFrameSource(config, { cacheSize: 2, cacheBytes: 16 * 1024 * 1024 });
    } catch {
      return null;
    }
  }

  function dropLoaded(id: string) {
    const existing = loaded.get(id);
    if (existing) {
      existing.frameSource?.dispose();
      loaded.delete(id);
    }
  }

  function load(id: string) {
    const promise = runLoad(id).finally(() => {
      if (loadPromises.get(id) === promise) loadPromises.delete(id);
    });
    loadPromises.set(id, promise);
    return promise;
  }

  async function runLoad(id: string) {
    const token = Symbol(id);
    loadTokens.set(id, token);
    const isCurrent = () => loadTokens.get(id) === token && !!entry(id);
    loading.value = true;
    try {
      // Normalize user selections, but keep expanded cameras separate internally
      // so media, annotations, and writes continue using their own folders.
      if (api.resolveReviewDatasetId && !memberships.has(id)) {
        const resolvedId = await requests.run(() => api.resolveReviewDatasetId!(id));
        if (!isCurrent()) return;
        if (resolvedId !== id) {
          datasets.value = datasets.value.filter((d) => d.id !== id);
          await addDataset(resolvedId);
          return;
        }
      }
      const config = await requests.run(() => {
        if (!isCurrent()) throw new Error('Dataset removed');
        return loadConfig(id);
      });
      if (!isCurrent()) return;
      if (config.type === 'multi') {
        // Load each camera separately while exposing the parent as one selected sequence.
        const cameras = [...new Set([
          ...orderedMultiCamCameraNames(config.multiCamMedia),
          ...Object.keys(config.multiCamMedia?.cameras || {}),
        ])];
        const parentName = entry(id)?.name || config.name;
        if (!cameras.length) throw new Error('This sequence has no cameras');
        parentNames.set(id, parentName);
        datasets.value = datasets.value.filter((d) => d.id !== id);
        cameras.forEach((camera, rank) => memberships.set(`${id}/${camera}`, { parent: id, camera, rank }));
        await Promise.all(cameras.map((camera) => addDataset(`${id}/${camera}`, {
          id: `${id}/${camera}`, name: `${parentName} (${camera})`, type: config.multiCamMedia?.cameras[camera]?.type,
        })));
        return;
      }
      const detections = await requests.run(async () => {
        if (!isCurrent()) throw new Error('Dataset removed');
        return api.loadReviewTracks ? api.loadReviewTracks(id) : (await api.loadDetections(id)).tracks;
      });
      if (!isCurrent()) return;
      dropLoaded(id);
      const tracks = new Map<AnnotationId, TrackData>();
      detections.forEach((track) => tracks.set(track.id, track));
      const frameSource = frameSourceFor(config);
      if (config.customTypeStyling) {
        styles.populateTypeStyles({ ...styles.customStyles.value, ...config.customTypeStyling });
      }
      loaded.set(id, {
        config,
        tracks,
        hierarchy: compileHierarchy(config.typeHierarchy || {}),
        frameSource,
        pending: new Set(),
        pendingVersions: new Map(),
        deleted: new Set(),
        sightings: detections.some((track) => trackSightingId(track) !== null),
      });
      patch(id, {
        status: 'ready',
        error: undefined,
        name: entry(id)?.name || config.name,
        type: config.type,
        trackCount: tracks.size,
        croppable: frameSource !== null,
      });
      dataRevision.value += 1;
      // Newly loaded tracks join the grid without any further action.
      runQuery();
    } catch (err) {
      if (!isCurrent()) return;
      patch(id, {
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      loading.value = datasets.value.some((d) => d.status === 'loading');
    }
  }

  /**
   * Add a dataset; with `defer` it only joins the list and loads on the
   * next `loadQueued`, so picking many datasets costs nothing until the
   * results are actually wanted. Deferred picks still resolve camera folders
   * to their sequence so a browse pick cannot sit beside an already-loaded rig.
   */
  async function addDataset(id: string, summary?: ScoringDatasetSummary, options: { defer?: boolean } = {}) {
    if (disposed || !id || entry(id) || selectedDatasets.value.some((dataset) => dataset.id === id)) return;
    let selectedId = id;
    let selectedSummary = summary;
    if (options.defer && api.resolveReviewDatasetId) {
      try {
        const resolvedId = await api.resolveReviewDatasetId(id);
        if (resolvedId !== id) {
          selectedId = resolvedId;
          // Drop the camera-folder summary; the parent owns the sequence name.
          selectedSummary = undefined;
        }
      } catch {
        // Keep the original id; load() will surface the error.
      }
    }
    if (entry(selectedId) || selectedDatasets.value.some((dataset) => dataset.id === selectedId)) return;
    datasets.value = [...datasets.value, {
      id: selectedId,
      name: selectedSummary?.name || datasetName(selectedId),
      type: selectedSummary?.type,
      status: options.defer ? 'queued' : 'loading',
      trackCount: 0,
      croppable: false,
    }];
    if (options.defer) return;
    await load(selectedId);
  }

  /** Load every queued dataset; annotations are read and the query rerun as each arrives. */
  async function loadQueued() {
    const queued = datasets.value.filter((d) => d.status === 'queued').map((d) => d.id);
    queued.forEach((id) => patch(id, { status: 'loading' }));
    await Promise.all(queued.map((id) => load(id)));
  }

  async function addDatasets(ids: string[]) {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    await Promise.all(unique.map((id) => addDataset(id)));
  }

  function cameraIds(id: string) {
    return datasets.value.filter((dataset) => dataset.id === id || memberships.get(dataset.id)?.parent === id)
      .map((dataset) => dataset.id);
  }

  function removeDataset(id: string) {
    const ids = new Set(cameraIds(id));
    datasets.value = datasets.value.filter((dataset) => !ids.has(dataset.id));
    ids.forEach((cameraId) => {
      dropLoaded(cameraId);
      loadTokens.delete(cameraId);
      memberships.delete(cameraId);
    });
    parentNames.delete(id);
    dataRevision.value += 1;
    runQuery();
  }

  async function reloadDataset(id: string) {
    await Promise.all(cameraIds(id).map(async (cameraId) => {
      patch(cameraId, { status: 'loading', error: undefined });
      await load(cameraId);
    }));
  }

  function allTracks(): TrackData[] {
    const all: TrackData[] = [];
    loaded.forEach((dataset) => all.push(...dataset.tracks.values()));
    return all;
  }

  /** Read inside a computed so it re-runs when tracks load or change. */
  function dependOnData(): number {
    return dataRevision.value;
  }

  /** Types the query can ask for: present on the selected datasets at the current threshold. */
  const types = computed(() => {
    dependOnData();
    return collectTypes(allTracks(), query.threshold);
  });

  /** Every type on the selected datasets, offered when assigning a type. */
  const knownTypes = computed(() => {
    dependOnData();
    return collectTypes(allTracks());
  });

  const attributeKeys = computed(() => {
    dependOnData();
    const keys = new Set<string>();
    loaded.forEach((dataset) => {
      collectAttributeKeys(dataset.tracks.values(), dataset.config.attributes).forEach((k) => keys.add(k));
    });
    return Array.from(keys).sort((a, b) => a.localeCompare(b));
  });

  function runQuery() {
    const order = datasets.value.map((d) => d.id);
    const built: ReviewItem[] = [];
    order.forEach((id) => {
      const dataset = loaded.get(id);
      if (dataset) {
        built.push(...buildReviewItems(id, dataset.tracks.values(), { ...query }, grid.maxSequenceFrames));
      }
    });
    if (groupBySighting.value) {
      // Suppression regions are not animals; they only decide what is counted.
      const regionType = clientSettings.typeSettings.suppressionType;
      if (regionType) {
        const animals = built.filter((item) => {
          const track = trackOf(item.datasetId, item.trackId);
          return !track || topPair(track.confidencePairs).type !== regionType;
        });
        built.length = 0;
        built.push(...animals);
      }
      // A matching detection selects its sighting: bring in every other view
      // of that animal, whatever its type or confidence.
      const scopeOf = (id: string) => memberships.get(id)?.parent ?? id;
      const wanted = new Map<string, Set<string>>();
      built.forEach((item) => {
        const track = trackOf(item.datasetId, item.trackId);
        const sighting = track ? trackSightingId(track) : null;
        if (sighting === null) return;
        const scope = scopeOf(item.datasetId);
        if (!wanted.has(scope)) wanted.set(scope, new Set());
        wanted.get(scope)!.add(sighting);
      });
      const have = new Set(built.map((item) => `${item.datasetId}#${item.trackId}`));
      loaded.forEach((dataset, id) => {
        const sightings = wanted.get(scopeOf(id));
        if (!sightings) return;
        const members = Array.from(dataset.tracks.values()).filter((track) => {
          if (have.has(`${id}#${track.id}`)) return false;
          const sighting = trackSightingId(track);
          return sighting !== null && sightings.has(sighting);
        });
        built.push(...buildReviewItems(id, members, {
          ...DEFAULT_REVIEW_QUERY, mode: 'type', type: '', threshold: 0,
        }, grid.maxSequenceFrames));
      });
      items.value = sortReviewItems(built, sort.value, order);
      rankEntries();
      stale.value = false;
      queryGeneration.value += 1;
      return;
    }
    // A matching camera selects the logical track. Include every other camera
    // of that track, even when its label/confidence/attributes do not match.
    const matched = new Map<string, Set<AnnotationId>>();
    built.forEach((item) => {
      const parent = memberships.get(item.datasetId)?.parent;
      if (!parent) return;
      if (!matched.has(parent)) matched.set(parent, new Set());
      matched.get(parent)!.add(item.trackId);
    });
    const included = new Set(built.map((item) => `${item.datasetId}#${item.trackId}`));
    loaded.forEach((dataset, id) => {
      const parent = memberships.get(id)?.parent;
      const trackIds = parent ? matched.get(parent) : undefined;
      if (!trackIds) return;
      const cameras = buildReviewItems(id, dataset.tracks.values(), {
        ...DEFAULT_REVIEW_QUERY, mode: 'type', type: '', threshold: 0,
      }, grid.maxSequenceFrames);
      cameras.forEach((item) => {
        if (trackIds.has(item.trackId) && !included.has(`${id}#${item.trackId}`)) built.push(item);
      });
    });
    items.value = sortReviewItems(built, sort.value, order);
    stale.value = false;
    queryGeneration.value += 1;
  }

  watch(sort, () => {
    items.value = sortReviewItems(items.value, sort.value, datasets.value.map((d) => d.id));
    rankEntries();
  });
  watch(groupBySighting, (grouped) => {
    if (!grouped && sort.value === 'sighting-concern') sort.value = 'confidence-desc';
    runQuery();
  });

  const hasSightings = computed(() => {
    dependOnData();
    return Array.from(loaded.values()).some((dataset) => dataset.sightings);
  });

  function sightingEntries() {
    return groupSightingItems(
      items.value,
      (datasetId) => memberships.get(datasetId),
      (item) => trackOf(item.datasetId, item.trackId),
    );
  }

  /**
   * The views of an entry that reach the query's confidence: the ones a
   * count at that confidence would see. Faint boxes brought in beside them
   * neither disagree nor count. Every view when none reaches it.
   */
  function confidentViews(entry: ReviewEntry): ReviewViewState[] {
    const states = entry.items.map(viewState);
    const minimum = query.mode === 'type' ? query.threshold : 0;
    const confident = states.filter((state) => state.confidence >= minimum);
    return confident.length > 0 ? confident : states;
  }

  /** Fix the order of sighting entries; by how much they need a person when asked for. */
  function rankEntries() {
    entryRanks = new Map();
    if (!groupBySighting.value || sort.value !== 'sighting-concern') return;
    const grouped = sightingEntries();
    const concern = new Map(grouped.map((entry) => [entry.key, sightingConcern(confidentViews(entry))]));
    [...grouped]
      .sort((a, b) => concern.get(b.key)! - concern.get(a.key)!)
      .forEach((entry, rank) => entryRanks.set(entry.key, rank));
  }

  function trackOf(datasetId: string, trackId: AnnotationId) {
    return loaded.get(datasetId)?.tracks.get(trackId);
  }

  async function ensureLoaded(id: string) {
    const current = entry(id);
    if (!current) {
      await addDataset(id);
    } else if (current.status === 'queued' || current.status === 'error') {
      // Retry a previous failure; queued datasets still need their first load.
      patch(id, { status: 'loading', error: undefined });
      await load(id);
    } else {
      await loadPromises.get(id);
    }
    return entry(id)?.status === 'ready';
  }

  function findTrackAt(datasetId: string, frame: number, bounds: RectBounds, minIou = 0.5) {
    const dataset = loaded.get(datasetId);
    return dataset ? findTrackIn(dataset.tracks.values(), frame, bounds, minIou) : undefined;
  }

  function insertTrack(datasetId: string, track: Omit<TrackData, 'id'>) {
    const dataset = loaded.get(datasetId);
    if (!dataset) return undefined;
    let id = 0;
    dataset.tracks.forEach((existing) => { id = Math.max(id, existing.id + 1); });
    dataset.deleted.forEach((deleted) => { id = Math.max(id, deleted + 1); });
    const inserted: TrackData = { ...track, id };
    dataset.tracks.set(id, inserted);
    markPending(dataset, id);
    dataRevision.value += 1;
    return inserted;
  }

  function itemFor(datasetId: string, trackId: AnnotationId, key?: string) {
    const track = trackOf(datasetId, trackId);
    if (!track) return null;
    const [item] = buildReviewItems(datasetId, [track], {
      ...DEFAULT_REVIEW_QUERY, mode: 'type', type: '', threshold: 0,
    }, grid.maxSequenceFrames);
    if (!item) return null;
    return key ? { ...item, key } : item;
  }

  function parentOf(id: string) {
    return memberships.get(id)?.parent ?? id;
  }

  const entries = computed(() => {
    dependOnData();
    if (groupBySighting.value) {
      const grouped = sightingEntries();
      if (entryRanks.size === 0) return grouped;
      // An entry made by an edit (a split view) stays beside where it came from.
      let last = -1;
      const ranked = grouped.map((entry) => {
        const rank = entryRanks.get(entry.key) ?? last + 0.5;
        last = Math.floor(rank);
        return { entry, rank };
      });
      return ranked.sort((a, b) => a.rank - b.rank).map(({ entry }) => entry);
    }
    return groupReviewItems(
      items.value,
      (datasetId) => memberships.get(datasetId),
      (item) => trackOf(item.datasetId, item.trackId),
      grid.maxSequenceFrames,
    );
  });

  function currentType(item: ReviewItem) {
    const track = trackOf(item.datasetId, item.trackId);
    if (!track) return { type: item.type, confidence: item.confidence };
    if (query.mode === 'type' && query.type) {
      // Keep showing the queried pair while it still exists, so an edit that
      // demotes it is visible as such.
      const pair = track.confidencePairs.find(([type]) => type === query.type);
      const top = topPair(track.confidencePairs);
      if (pair && top.type === query.type) return { type: pair[0], confidence: pair[1] };
      return top;
    }
    return topPair(track.confidencePairs);
  }

  function colorFor(type: string) {
    return styles.typeStyling.value.color(type);
  }

  function datasetFps(id: string) {
    const fps = Number(loaded.get(id)?.config.fps);
    return Number.isFinite(fps) && fps > 0 ? fps : 0;
  }

  function isPending(item: ReviewItem) {
    return loaded.get(item.datasetId)?.pending.has(item.trackId) ?? false;
  }

  const pendingCount = computed(() => {
    dependOnData();
    let count = 0;
    loaded.forEach((dataset) => { count += dataset.pending.size + dataset.deleted.size; });
    return count;
  });

  /** Mark a track dirty and bump its edit version so in-flight saves cannot clear it. */
  function markPending(dataset: LoadedDataset, trackId: AnnotationId) {
    dataset.pending.add(trackId);
    dataset.pendingVersions.set(trackId, (dataset.pendingVersions.get(trackId) ?? 0) + 1);
  }

  function updatePairs(item: ReviewItem, update: (pairs: ConfidencePair[], hierarchy: TypeHierarchyIndex) => ConfidencePair[]) {
    const dataset = loaded.get(item.datasetId);
    const track = dataset?.tracks.get(item.trackId);
    if (!dataset || !track) return;
    const next = update(track.confidencePairs.map(([t, c]) => [t, c] as ConfidencePair), dataset.hierarchy);
    track.confidencePairs = next;
    markPending(dataset, item.trackId);
    dataRevision.value += 1;
  }

  function assignType(item: ReviewItem, type: string) {
    const trimmed = type.trim();
    if (!trimmed) return;
    const current = currentType(item);
    if (current.type === trimmed && current.confidence >= 1) return;
    updatePairs(item, (pairs, hierarchy) => reassignPairs(
      hierarchy,
      pairs,
      current.type || trimmed,
      trimmed,
      1,
    ));
  }

  function acceptType(item: ReviewItem) {
    const current = currentType(item);
    if (!current.type) return;
    updatePairs(item, (pairs, hierarchy) => acceptPairAsCorrect(hierarchy, pairs, current.type));
  }

  function tracksOf(datasetId: string) {
    return Array.from(loaded.get(datasetId)?.tracks.values() ?? []);
  }

  function forgetTrack(datasetId: string, trackId: AnnotationId, markDeleted: boolean) {
    const dataset = loaded.get(datasetId);
    if (!dataset || !dataset.tracks.has(trackId)) return;
    dataset.tracks.delete(trackId);
    dataset.pending.delete(trackId);
    dataset.pendingVersions.delete(trackId);
    if (markDeleted) dataset.deleted.add(trackId);
    // The entry leaves the grid at once; everything else stays put.
    items.value = items.value.filter(
      (other) => !(other.datasetId === datasetId && other.trackId === trackId),
    );
    dataRevision.value += 1;
  }

  function discardTrack(datasetId: string, trackId: AnnotationId) {
    forgetTrack(datasetId, trackId, false);
  }

  function deleteTrackById(datasetId: string, trackId: AnnotationId) {
    forgetTrack(datasetId, trackId, true);
  }

  function deleteTrack(item: ReviewItem) {
    deleteTrackById(item.datasetId, item.trackId);
  }

  function addKeyframe(item: ReviewItem, frame: number, bounds: RectBounds) {
    const dataset = loaded.get(item.datasetId);
    const track = dataset?.tracks.get(item.trackId);
    if (!dataset || !track || track.features.some((f) => f.frame === frame && f.bounds)) return;
    const [x1, y1, x2, y2] = bounds;
    const previous = [...track.features].reverse().find((f) => f.frame < frame);
    const feature: Feature = {
      frame,
      keyframe: true,
      interpolate: previous?.interpolate ?? false,
      bounds: [
        Math.round(Math.min(x1, x2)), Math.round(Math.min(y1, y2)),
        Math.round(Math.max(x1, x2)), Math.round(Math.max(y1, y2)),
      ],
    };
    track.features = [...track.features.filter((f) => f.frame !== frame), feature]
      .sort((a, b) => a.frame - b.frame);
    track.begin = Math.min(track.begin, frame);
    track.end = Math.max(track.end, frame);
    markPending(dataset, item.trackId);
    dataRevision.value += 1;
  }

  function updateGeometry(item: ReviewItem, frame: number, edit: ReviewGeometryEdit) {
    const dataset = loaded.get(item.datasetId);
    const track = dataset?.tracks.get(item.trackId);
    const feature = track?.features.find((f) => f.frame === frame);
    if (!dataset || !track || !feature) return;

    if (edit.bounds) {
      const [x1, y1, x2, y2] = edit.bounds;
      feature.bounds = [
        Math.round(Math.min(x1, x2)), Math.round(Math.min(y1, y2)),
        Math.round(Math.max(x1, x2)), Math.round(Math.max(y1, y2)),
      ];
    }
    if (edit.head !== undefined) setKeypoint(feature, 'head', edit.head);
    if (edit.tail !== undefined) setKeypoint(feature, 'tail', edit.tail);
    if (edit.head !== undefined || edit.tail !== undefined) syncHeadTailLine(feature);
    if (edit.polygons) setPolygons(feature, edit.polygons);

    // The grid item mirrors the keyframe; refresh it so overlays and the
    // re-rendered chip follow the edit.
    const refreshed = frameRefFor(feature);
    if (refreshed) {
      item.frames.forEach((ref) => {
        if (ref.frame === frame) Object.assign(ref, refreshed);
      });
      if (item.primary.frame === frame) Object.assign(item.primary, refreshed);
    }
    markPending(dataset, item.trackId);
    dataRevision.value += 1;
    // The chip keeps its crop: the box is drawn over it, so the view does
    // not jump when an edit lands.
  }

  /** Whether a suppression region covers `feature` on its frame in this dataset. */
  function coveredByRegion(dataset: LoadedDataset, feature: Feature | undefined, type: string) {
    if (!feature) return false;
    if (!dataset.regions || dataset.regions.revision !== dataRevision.value || dataset.regions.type !== type) {
      // eslint-disable-next-line no-param-reassign
      dataset.regions = { revision: dataRevision.value, type, byFrame: new Map() };
    }
    let test = dataset.regions.byFrame.get(feature.frame);
    if (!test) {
      const regions: Feature[] = [];
      dataset.tracks.forEach((track) => {
        if (feature.frame < track.begin || feature.frame > track.end) return;
        if (topPair(track.confidencePairs).type !== type) return;
        const region = track.features.find((f) => f.frame === feature.frame);
        if (region) regions.push(region);
      });
      test = createFeatureRegionTester(regions, clientSettings.typeSettings.suppressionThreshold);
      dataset.regions.byFrame.set(feature.frame, test);
    }
    return test(feature);
  }

  function viewFeature(item: ReviewItem) {
    const dataset = loaded.get(item.datasetId);
    const track = dataset?.tracks.get(item.trackId);
    const feature = track?.features.find((f) => f.frame === item.primary.frame);
    return { dataset, track, feature };
  }

  function viewState(item: ReviewItem): ReviewViewState {
    const { dataset, track, feature } = viewFeature(item);
    if (!dataset || !track) {
      return {
        type: item.type, confidence: item.confidence, counted: true, bestView: false, offset: null,
      };
    }
    const type = clientSettings.typeSettings.suppressionType || '';
    const bestView = isBestView(track, feature);
    const flagged = !!type && isTruthyAttribute(detectionAttribute(track, feature, type));
    const covered = !!type && !bestView && coveredByRegion(dataset, feature, type);
    return {
      ...topPair(track.confidencePairs),
      counted: !flagged && !covered,
      bestView,
      offset: sightingOffsetOf(track, feature),
    };
  }

  /** Set (or with undefined, remove) an attribute where the detection already keeps it. */
  function setViewAttribute(item: ReviewItem, key: string, value: unknown) {
    const { dataset, track, feature } = viewFeature(item);
    if (!dataset || !track) return;
    const onTrack = !feature || (track.attributes && key in track.attributes && !(feature.attributes && key in feature.attributes));
    const target: { attributes?: Record<string, unknown> } = onTrack ? track : feature!;
    const next = { ...(target.attributes || {}) };
    if (value === undefined) delete next[key];
    else next[key] = value;
    target.attributes = next;
    if (value === undefined && !onTrack && track.attributes && key in track.attributes) {
      const rest = { ...track.attributes };
      delete rest[key];
      track.attributes = rest;
    }
    if (key === SIGHTING_ATTRIBUTE && value !== undefined) dataset.sightings = true;
    markPending(dataset, item.trackId);
  }

  /** Count or stop counting a view, through the attributes the annotator already honours. */
  function setCounted(item: ReviewItem, counted: boolean) {
    const type = clientSettings.typeSettings.suppressionType || 'Suppressed';
    if (counted) {
      setViewAttribute(item, type, undefined);
      const { dataset, feature } = viewFeature(item);
      // Under a region the view only counts when it is marked as the one to count.
      if (dataset && coveredByRegion(dataset, feature, type)) setViewAttribute(item, BEST_VIEW_ATTRIBUTE, true);
    } else {
      setViewAttribute(item, BEST_VIEW_ATTRIBUTE, undefined);
      setViewAttribute(item, type, true);
    }
  }

  function splitView(item: ReviewItem) {
    const wasCounted = viewState(item).counted;
    // In a ranked grid the split view stays right after the sighting it left.
    const track = trackOf(item.datasetId, item.trackId);
    const sighting = track ? trackSightingId(track) : null;
    const rank = entryRanks.get(`${parentOf(item.datasetId)}#sighting:${sighting}`);
    if (rank !== undefined) entryRanks.set(item.key, rank + 0.5);
    setViewAttribute(item, SIGHTING_ATTRIBUTE, undefined);
    setViewAttribute(item, SIGHTING_OFFSET_ATTRIBUTE, undefined);
    if (!wasCounted) setCounted(item, true);
    dataRevision.value += 1;
  }

  function countView(entry: ReviewEntry, item: ReviewItem) {
    entry.items.forEach((other) => {
      if (other.key !== item.key && viewState(other).counted) setCounted(other, false);
    });
    if (!viewState(item).counted) setCounted(item, true);
    dataRevision.value += 1;
  }

  function mergeEntries(target: ReviewEntry, others: readonly ReviewEntry[]) {
    const moving = others.filter((entry) => entry.key !== target.key).flatMap((entry) => entry.items);
    if (moving.length === 0 || target.items.length === 0) return;
    // eslint-disable-next-line prefer-destructuring
    let sighting: string | number | undefined = target.sighting;
    if (sighting === undefined) {
      const scope = parentOf(target.items[0].datasetId);
      const used: string[] = [];
      loaded.forEach((dataset, id) => {
        if (parentOf(id) !== scope) return;
        dataset.tracks.forEach((track) => {
          const id2 = trackSightingId(track);
          if (id2 !== null) used.push(id2);
        });
      });
      sighting = Number(freshSightingId(used));
      target.items.forEach((item) => setViewAttribute(item, SIGHTING_ATTRIBUTE, sighting));
    } else if (Number.isFinite(Number(sighting))) {
      sighting = Number(sighting);
    }
    let counted = target.items.some((item) => viewState(item).counted);
    moving.forEach((item) => {
      const isCounted = viewState(item).counted;
      setViewAttribute(item, SIGHTING_ATTRIBUTE, sighting);
      setViewAttribute(item, SIGHTING_OFFSET_ATTRIBUTE, undefined);
      // One animal is counted once: the first counted view keeps the count.
      if (isCounted && counted) setCounted(item, false);
      counted = counted || isCounted;
    });
    dataRevision.value += 1;
  }

  async function save() {
    if (saving.value) return;
    saving.value = true;
    error.value = null;
    try {
      const targets = Array.from(loaded.entries())
        .filter(([, d]) => d.pending.size > 0 || d.deleted.size > 0);
      // Snapshot payloads and versions before awaiting so mid-flight edits
      // neither mutate what we send nor get cleared on success.
      const results = await Promise.allSettled(targets.map(async ([id, dataset]) => {
        const submittedVersions = new Map<AnnotationId, number>();
        const upsert: TrackData[] = [];
        dataset.pending.forEach((trackId) => {
          const track = dataset.tracks.get(trackId);
          if (!track) return;
          submittedVersions.set(trackId, dataset.pendingVersions.get(trackId) ?? 0);
          upsert.push(JSON.parse(JSON.stringify(track)) as TrackData);
        });
        const submittedDeleted = Array.from(dataset.deleted);
        await requests.run(() => api.saveDetections(id, {
          tracks: { upsert, delete: submittedDeleted },
          groups: { upsert: [], delete: [] },
        }));
        submittedVersions.forEach((version, trackId) => {
          if (dataset.pendingVersions.get(trackId) === version) {
            dataset.pending.delete(trackId);
            dataset.pendingVersions.delete(trackId);
          }
        });
        submittedDeleted.forEach((trackId) => {
          dataset.deleted.delete(trackId);
        });
      }));
      const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      if (failed) throw failed.reason;
    } catch (err) {
      fail(err, 'Could not save the changed annotations');
    } finally {
      dataRevision.value += 1;
      saving.value = false;
    }
  }

  async function discardChanges() {
    const dirty = Array.from(loaded.entries())
      .filter(([, d]) => d.pending.size > 0 || d.deleted.size > 0).map(([id]) => id);
    await Promise.all(dirty.map((id) => reloadDataset(id)));
    const discarded = dirty.every((id) => !loaded.get(id)?.pending.size && !loaded.get(id)?.deleted.size);
    if (!discarded) error.value = 'Could not discard all changes. Retry when the datasets are available.';
    return discarded;
  }

  /** Reload clean snapshots before the resumed page can edit them. */
  async function refreshOnResume() {
    if (pendingCount.value > 0 || saving.value) {
      error.value = 'Save or discard pending changes before refreshing the review session.';
      return false;
    }
    const ids = datasets.value.filter((dataset) => dataset.status !== 'queued').map((dataset) => dataset.id);
    ids.forEach((id) => dropLoaded(id));
    chipStore.reset();
    dataRevision.value += 1;
    runQuery();
    await Promise.all(ids.map((id) => reloadDataset(id)));
    return ids.every((id) => entry(id)?.status === 'ready');
  }

  function clearError() {
    error.value = null;
  }

  function dispose() {
    disposed = true;
    requests.dispose();
    runQuerySettled.cancel();
    loadTokens.clear();
    loaded.forEach((dataset) => dataset.frameSource?.dispose());
    loaded.clear();
    chipStore.reset();
  }

  return {
    datasets: selectedDatasets,
    available,
    query,
    grid,
    settings,
    sort,
    groupBySighting,
    hasSightings,
    items,
    entries,
    dataRevision,
    stale,
    queryGeneration,
    types,
    knownTypes,
    attributeKeys,
    pendingCount,
    saving,
    loading,
    error,
    chipStore,
    datasetName,
    refreshAvailable,
    addDataset,
    addDatasets,
    loadQueued,
    removeDataset,
    reloadDataset,
    runQuery,
    trackOf,
    currentType,
    colorFor,
    datasetFps,
    parentOf,
    ensureLoaded,
    findTrackAt,
    insertTrack,
    itemFor,
    tracksOf,
    discardTrack,
    deleteTrackById,
    addKeyframe,
    deleteTrack,
    isPending,
    assignType,
    acceptType,
    updateGeometry,
    viewState,
    confidentViews,
    splitView,
    countView,
    mergeEntries,
    save,
    discardChanges,
    refreshOnResume,
    clearError,
    dispose,
  };
}

const ReviewSymbol = Symbol('review');

export function provideReview(service: ReviewService) {
  provide(ReviewSymbol, service);
}

export function useReview(): ReviewService {
  const service = inject<ReviewService | null>(ReviewSymbol, null);
  if (!service) {
    throw new Error('Review service not provided');
  }
  return service;
}
