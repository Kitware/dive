// @vitest-environment jsdom
/**
 * Functional tests for the Align View cross-camera mirror: drawing/editing a
 * track on one camera while the aligned view is active re-projects the
 * geometry onto every other aligned camera under the same track id.
 */
import {
  nextTick, ref, shallowRef, type Ref,
} from 'vue';
import CameraStore from 'vue-media-annotator/CameraStore';
import { AnnotationHistory } from 'dive-common/use/annotationUndo';
import AlignedViewStore from 'vue-media-annotator/alignedView/AlignedViewStore';
import TrackFilterControls from 'vue-media-annotator/TrackFilterControls';
import GroupFilterControls from 'vue-media-annotator/GroupFilterControls';
import { IDENTITY3 } from 'vue-media-annotator/alignedView/alignedView';
import type { Matrix3 } from 'vue-media-annotator/alignedView/homography';
import type { AggregateMediaController } from 'vue-media-annotator/components/annotators/mediaControllerType';
import type { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import type { MarkChangesPending } from 'vue-media-annotator/BaseAnnotationStore';
import Track from 'vue-media-annotator/track';
import { ROTATION_ATTRIBUTE_NAME } from 'vue-media-annotator/utils';
import { clientSettings } from 'dive-common/store/settings';
import useModeManager, {
  type NewAnnotationGeometryParams,
  type StereoAnnotationCompleteParams,
} from './useModeManager';
import HeadTail from '../recipes/headtail';
import PolygonBase from '../recipes/polygonbase';
import SegmentationPointClick from '../recipes/segmentationpointclick';
import { headTailFeatures } from '../../src/headTail';
import type Recipe from '../../src/recipe';

function translation(tx: number, ty: number): Matrix3 {
  return [[1, 0, tx], [0, 1, ty], [0, 0, 1]];
}

it('undoes a segmentation refinement without the tool reset deleting the restored mask', async () => {
  const recipe = new SegmentationPointClick();
  let history: AnnotationHistory;
  const { cameraStore, modeManager } = makeHarness((change) => history?.record(change), [recipe]);
  history = new AnnotationHistory(cameraStore);
  history.start();
  const id = modeManager.handler.trackAdd();
  const first = [[0, 0], [10, 0], [10, 10]];
  const second = [[0, 0], [20, 0], [20, 20]];
  const predict = (polygon: number[][]) => recipe.bus.$emit('prediction-ready', {
    frameNum: 0, polygon, bounds: null, controlPoints: { points: [[5, 5]], labels: [1] },
  });
  predict(first); await Promise.resolve();
  const before = JSON.parse(JSON.stringify(cameraStore.getTrack(id, 'left').serialize()));
  predict(second); await Promise.resolve();
  expect(history.undo(modeManager.handler.prepareAnnotationUndo)).toBe(true);
  expect(cameraStore.getTrack(id, 'left').serialize()).toEqual(before);
  expect(modeManager.selectedTrackId.value).toBeNull();
  expect(modeManager.editingTrack.value).toBe(false);
  // No stale reset event can remove the restored geometry after undo.
  recipe.bus.$emit('prediction-reset', { frameNum: 0 });
  expect(cameraStore.getTrack(id, 'left').serialize()).toEqual(before);
});

it('commits a pending mask for stereo too when a new detection is started', () => {
  const recipe = new SegmentationPointClick();
  const finalize = vi.fn();
  const { cameraStore, modeManager } = makeHarness(undefined, [recipe], undefined, finalize);
  const id = modeManager.handler.trackAdd();
  recipe.bus.$emit('prediction-ready', {
    frameNum: 0, polygon: [[0, 0], [10, 0], [10, 10]], bounds: null, controlPoints: { points: [[5, 5]], labels: [1] },
  });
  recipe.active.value = true;
  vi.spyOn(recipe, 'hasPendingPrediction').mockReturnValue(true);
  finalize.mockClear();
  modeManager.handler.trackAdd();
  expect(finalize).toHaveBeenCalled();
  expect(cameraStore.getTrack(id, 'left').getPolygonFeatures(0)).toHaveLength(1);
});

function makeHarness(
  markChangesPending: MarkChangesPending = () => undefined,
  recipes: Recipe[] = [],
  onStereoAnnotationComplete: ((params: StereoAnnotationCompleteParams) => void) | undefined = undefined,
  onStereoSegmentationFinalize: (() => void) | undefined = undefined,
  isStereoscopicDataset: Ref<boolean> | undefined = undefined,
) {
  const cameraStore = new CameraStore({ markChangesPending });
  cameraStore.removeCamera('singleCam');
  cameraStore.addCamera('left');
  cameraStore.addCamera('right');

  // right -> reference(left) shifts x by -100, so left -> right adds +100.
  const alignedView = new AlignedViewStore();
  alignedView.setTransforms('left', {
    left: IDENTITY3,
    right: translation(-100, 0),
  });
  alignedView.setEnabled(true);

  const perCamera: Record<string, { frame: ReturnType<typeof ref>; hasFrame: ReturnType<typeof ref> }> = {
    left: { frame: ref(0), hasFrame: ref(true) },
    right: { frame: ref(0), hasFrame: ref(true) },
  };
  const aggregateController = shallowRef({
    frame: ref(0),
    nextFrame: () => undefined,
    seekCameraFrame: () => undefined,
    getController: (name: string) => perCamera[name],
  } as unknown as AggregateMediaController);

  const groupFilterControls = new GroupFilterControls({
    sorted: cameraStore.sortedGroups,
    remove: () => undefined,
    markChangesPending: () => undefined,
    setGroupType: () => undefined,
    removeTypes: () => [],
  });
  const trackFilterControls = new TrackFilterControls({
    sorted: cameraStore.sortedTracks,
    remove: () => undefined,
    markChangesPending: () => undefined,
    lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
    getTracks: (id: AnnotationId) => cameraStore.getTrackAll(id),
    renameTrackPair: (id, currentType, newType) => (
      cameraStore.renameTrackPair(id, currentType, newType)
    ),
    groupFilterControls,
    removeTypes: () => [],
  });

  const readonlyState = ref(false);
  const lassoModeActive = ref(false);
  const lassoDrawing = ref(false);
  const newGeometryEvents: NewAnnotationGeometryParams[] = [];
  const modeManager = useModeManager({
    cameraStore,
    trackFilterControls,
    groupFilterControls,
    aggregateController,
    readonlyState,
    lassoModeActive,
    lassoDrawing,
    onNewAnnotationGeometry: (params) => newGeometryEvents.push(params),
    recipes,
    alignedView,
    isStereoscopicDataset,
    onStereoAnnotationComplete,
    onStereoSegmentationFinalize,
  });
  modeManager.selectedCamera.value = 'left';
  return {
    cameraStore,
    alignedView,
    modeManager,
    aggregateController,
    perCamera,
    newGeometryEvents,
    readonlyState,
    lassoModeActive,
    lassoDrawing,
  };
}

describe('useModeManager aligned-view track mirroring', () => {
  it('mirrors a drawn rectangle onto the other camera, creating the same-id track', () => {
    const { cameraStore, modeManager } = makeHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);

    const mirrored = cameraStore.getPossibleTrack(trackId, 'right');
    expect(mirrored).toBeDefined();
    expect(mirrored?.features[0]?.bounds).toEqual([110, 20, 130, 40]);
    expect(mirrored?.confidencePairs[0][0])
      .toEqual(cameraStore.getTrack(trackId, 'left').confidencePairs[0][0]);
  });

  it('continuously re-mirrors subsequent edits (continuous mirror)', () => {
    const { cameraStore, modeManager } = makeHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);
    modeManager.handler.trackSelect(trackId, true);
    modeManager.handler.updateRectBounds(0, 0, [50, 60, 70, 80]);

    const mirrored = cameraStore.getTrack(trackId, 'right');
    expect(mirrored.features[0]?.bounds).toEqual([150, 60, 170, 80]);
  });

  it('mirrors polygon geometry coordinates into the target camera space', () => {
    const { cameraStore, modeManager } = makeHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.setTrackFeature(0, [0, 0, 4, 4], [{
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 0]]] },
      properties: { key: '' },
    }]);

    const mirrored = cameraStore.getTrack(trackId, 'right');
    expect(mirrored.features[0]?.bounds).toEqual([100, 0, 104, 4]);
    const polygon = mirrored.features[0]?.geometry?.features[0];
    expect(polygon?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [[[100, 0], [104, 0], [104, 4], [100, 0]]],
    });
  });

  it('maps through per-camera local frames when they diverge (aligned timeline)', () => {
    const { cameraStore, modeManager, perCamera } = makeHarness();
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 8;
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(5, 0, [10, 20, 30, 40]);

    const mirrored = cameraStore.getTrack(trackId, 'right');
    expect(mirrored.features[8]?.bounds).toEqual([110, 20, 130, 40]);
    expect(mirrored.features[5]).toBeUndefined();
  });

  it('skips cameras with no frame at the current aligned slot', () => {
    const { cameraStore, modeManager, perCamera } = makeHarness();
    perCamera.right.hasFrame.value = false;
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);

    expect(cameraStore.getPossibleTrack(trackId, 'right')).toBeUndefined();
  });

  it('does not mirror when the aligned view is disabled', () => {
    const { cameraStore, alignedView, modeManager } = makeHarness();
    alignedView.setEnabled(false);
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);

    expect(cameraStore.getPossibleTrack(trackId, 'right')).toBeUndefined();
    expect(cameraStore.getTrack(trackId, 'left').features[0]?.bounds).toEqual([10, 20, 30, 40]);
  });

  it('mirrors the whole source vector onto a newly created counterpart', () => {
    const { cameraStore, modeManager } = makeHarness();
    const trackId = modeManager.handler.trackAdd();
    const source = cameraStore.getTrack(trackId, 'left');
    source.setType('leaf', 0.8);
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);

    const mirrored = cameraStore.getTrack(trackId, 'right');
    expect(mirrored.confidencePairs).toEqual(source.confidencePairs);
    expect(mirrored.confidencePairs).not.toBe(source.confidencePairs);
  });

  it('does not mirror while the aligned view is suspended (registration picking)', () => {
    const { cameraStore, alignedView, modeManager } = makeHarness();
    alignedView.setSuspended(true);
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [10, 20, 30, 40]);

    expect(cameraStore.getPossibleTrack(trackId, 'right')).toBeUndefined();
  });
});

function makeSingleCamHarness() {
  const cameraStore = new CameraStore({ markChangesPending: () => undefined });
  const aggregateController = shallowRef({
    frame: ref(0),
    nextFrame: () => undefined,
    seekCameraFrame: () => undefined,
    getController: () => ({ frame: ref(0), hasFrame: ref(true) }),
  } as unknown as AggregateMediaController);
  const groupFilterControls = new GroupFilterControls({
    sorted: cameraStore.sortedGroups,
    remove: () => undefined,
    markChangesPending: () => undefined,
    setGroupType: () => undefined,
    removeTypes: () => [],
  });
  const trackFilterControls = new TrackFilterControls({
    sorted: cameraStore.sortedTracks,
    remove: () => undefined,
    markChangesPending: () => undefined,
    lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
    getTracks: (id: AnnotationId) => cameraStore.getTrackAll(id),
    renameTrackPair: (id, currentType, newType) => (
      cameraStore.renameTrackPair(id, currentType, newType)
    ),
    groupFilterControls,
    removeTypes: () => [],
  });
  const newGeometryEvents: NewAnnotationGeometryParams[] = [];
  const modeManager = useModeManager({
    cameraStore,
    trackFilterControls,
    groupFilterControls,
    aggregateController,
    readonlyState: ref(false),
    onNewAnnotationGeometry: (params) => newGeometryEvents.push(params),
    recipes: [],
  });
  return { cameraStore, modeManager, trackFilterControls };
}

describe('useModeManager counterpart creation', () => {
  it('copies the source confidence vector onto the counterpart camera track', () => {
    const { cameraStore, modeManager } = makeHarness();
    cameraStore.camMap.value.get('left')?.trackStore.insert(new Track(9, {
      confidencePairs: [['root', 0.9], ['leaf', 0.8]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }));
    modeManager.selectedCamera.value = 'right';
    modeManager.handler.trackAdd(9);

    const source = cameraStore.getTrack(9, 'left');
    const counterpart = cameraStore.getTrack(9, 'right');
    expect(counterpart.confidencePairs).toEqual([['root', 0.9], ['leaf', 0.8]]);
    expect(counterpart.confidencePairs).not.toBe(source.confidencePairs);
    expect(counterpart.confidencePairs[0]).not.toBe(source.confidencePairs[0]);
  });
});

describe('useModeManager track removal', () => {
  it('removes several tracks with one bulk removal', async () => {
    const { cameraStore, modeManager } = makeHarness();
    const { trackStore } = cameraStore.camMap.value.get('left')!;
    [1, 2, 3].forEach((id) => trackStore.insert(new Track(id, {
      confidencePairs: [['fish', 1]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }), { imported: true }));
    const removeMany = vi.spyOn(cameraStore, 'removeMany');
    await modeManager.handler.removeTrack([1, 3], true);
    expect(removeMany.mock.calls).toEqual([[[1, 3], '']]);
    expect(trackStore.annotationIds.value).toEqual([2]);
  });
});

describe('useModeManager multicamera merge', () => {
  it('canonicalizes every target and source replica before removing sources', () => {
    const changes: string[] = [];
    const { cameraStore, modeManager } = makeHarness((change) => {
      changes.push(`${change.action}:${change.track?.id}`);
    });
    const leftStore = cameraStore.camMap.value.get('left')?.trackStore;
    const rightStore = cameraStore.camMap.value.get('right')?.trackStore;
    leftStore?.insert(new Track(1, {
      confidencePairs: [['fish', 0.4]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }), { imported: true });
    leftStore?.insert(Track.fromJSON({
      id: 2,
      begin: 1,
      end: 1,
      attributes: {},
      confidencePairs: [['fish', 0.7]],
      features: [{ frame: 1, bounds: [1, 1, 2, 2], keyframe: true }],
    }), { imported: true });
    leftStore?.insert(Track.fromJSON({
      id: 3,
      begin: 2,
      end: 2,
      attributes: {},
      confidencePairs: [['turtle', 0.8]],
      features: [{ frame: 2, bounds: [2, 2, 3, 3], keyframe: true }],
    }), { imported: true });
    rightStore?.insert(new Track(1, {
      confidencePairs: [['rock', 0.6]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }), { imported: true });
    rightStore?.insert(Track.fromJSON({
      id: 2,
      begin: 1,
      end: 1,
      attributes: {},
      confidencePairs: [['shark', 0.9]],
      features: [{ frame: 1, bounds: [1, 1, 2, 2], keyframe: true }],
    }), { imported: true });
    const leftTarget = cameraStore.getTrack(1, 'left');
    const setConfidencePairs = leftTarget.setConfidencePairs.bind(leftTarget);
    vi.spyOn(leftTarget, 'setConfidencePairs').mockImplementation((pairs) => {
      changes.push('canonical:left');
      setConfidencePairs(pairs);
    });
    const rightTarget = cameraStore.getTrack(1, 'right');
    const setRightConfidencePairs = rightTarget.setConfidencePairs.bind(rightTarget);
    vi.spyOn(rightTarget, 'setConfidencePairs').mockImplementation((pairs) => {
      changes.push('canonical:right');
      setRightConfidencePairs(pairs);
    });
    modeManager.multiSelectList.value = [1, 2, 3];

    modeManager.handler.commitMerge();

    const leftPairs = cameraStore.getTrack(1, 'left').confidencePairs;
    const rightPairs = cameraStore.getTrack(1, 'right').confidencePairs;
    expect(leftPairs).toEqual([
      ['shark', 0.9], ['turtle', 0.8], ['fish', 0.7], ['rock', 0.6],
    ]);
    expect(rightPairs).toEqual(leftPairs);
    expect(rightPairs).not.toBe(leftPairs);
    expect(cameraStore.getPossibleTrack(2, 'left')).toBeUndefined();
    expect(cameraStore.getPossibleTrack(2, 'right')).toBeUndefined();
    expect(cameraStore.getPossibleTrack(3, 'left')).toBeUndefined();
    ['canonical:left', 'canonical:right'].forEach((canonical) => {
      expect(changes.indexOf(canonical)).toBeLessThan(changes.indexOf('delete:2'));
      expect(changes.indexOf(canonical)).toBeLessThan(changes.indexOf('delete:3'));
    });
  });

  it('creates a target replica in a source-only camera without losing local data', () => {
    const { cameraStore, modeManager } = makeHarness();
    const leftStore = cameraStore.camMap.value.get('left')?.trackStore;
    const rightStore = cameraStore.camMap.value.get('right')?.trackStore;
    leftStore?.insert(Track.fromJSON({
      id: 2,
      begin: 4,
      end: 4,
      attributes: { camera: 'left' },
      confidencePairs: [['fish', 0.8]],
      features: [{ frame: 4, bounds: [4, 5, 6, 7], keyframe: true }],
    }), { imported: true });
    rightStore?.insert(new Track(1, {
      confidencePairs: [['shark', 0.9]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }), { imported: true });
    modeManager.multiSelectList.value = [1, 2];

    modeManager.handler.commitMerge();

    const leftTarget = cameraStore.getTrack(1, 'left');
    const rightTarget = cameraStore.getTrack(1, 'right');
    expect(leftTarget.features[4]?.bounds).toEqual([4, 5, 6, 7]);
    expect(leftTarget.attributes).toEqual({ camera: 'left' });
    expect(leftTarget.confidencePairs).toEqual([['shark', 0.9], ['fish', 0.8]]);
    expect(rightTarget.confidencePairs).toEqual(leftTarget.confidencePairs);
    expect(rightTarget.confidencePairs).not.toBe(leftTarget.confidencePairs);
    expect(rightTarget.confidencePairs[0]).not.toBe(leftTarget.confidencePairs[0]);
    expect(cameraStore.getPossibleTrack(2, 'left')).toBeUndefined();
  });
});

describe('TrackFilterControls construction', () => {
  it('provides complete stored-track enumeration for hierarchy renames', () => {
    const { cameraStore, trackFilterControls } = makeSingleCamHarness();
    const trackStore = cameraStore.camMap.value.get('singleCam')?.trackStore;
    trackStore?.insert(new Track(7, {
      confidencePairs: [['leaf', 1], ['root', 0.8]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }));
    trackStore?.setEnableSorting();
    trackFilterControls.setTypeHierarchy({ leaf: 'root' });
    trackFilterControls.updateTypeName({ currentType: 'leaf', newType: 'fin' });
    expect(cameraStore.getTrack(7).confidencePairs).toEqual([
      ['fin', 1], ['root', 0.8],
    ]);
  });
});

describe('useModeManager polygon clip on box resize', () => {
  // Triangle that sticks past x=20; clipping to [0,0,20,40] leaves a non-box shape.
  const stickingOutPolygon = {
    type: 'Feature' as const,
    geometry: {
      type: 'Polygon' as const,
      coordinates: [[[0, 0], [40, 0], [0, 40], [0, 0]]],
    },
    properties: { key: '' },
  };

  it('clips polygons that stick outside a resized axis-aligned box', () => {
    const { cameraStore, modeManager } = makeSingleCamHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.setTrackFeature(0, [0, 0, 40, 40], [stickingOutPolygon]);
    modeManager.handler.trackSelect(trackId, true);
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 20, 40]);

    const poly = cameraStore.getTrack(trackId).features[0]?.geometry?.features[0];
    expect(poly?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [[[0, 0], [20, 0], [20, 20], [0, 40], [0, 0]]],
    });
  });

  it('translates polygons with the box on a pure move (does not clip)', () => {
    const { cameraStore, modeManager } = makeSingleCamHarness();
    const trackId = modeManager.handler.trackAdd();
    // Polygon inset inside the box so a naive clip-on-move would shrink it.
    const insetPolygon = {
      type: 'Feature' as const,
      geometry: {
        type: 'Polygon' as const,
        coordinates: [[[5, 5], [25, 5], [25, 25], [5, 25], [5, 5]]],
      },
      properties: { key: '' },
    };
    modeManager.handler.setTrackFeature(0, [0, 0, 40, 40], [insetPolygon]);
    modeManager.handler.trackSelect(trackId, true);
    modeManager.handler.updateRectBounds(0, 0, [10, 5, 50, 45]);

    const poly = cameraStore.getTrack(trackId).features[0]?.geometry?.features[0];
    expect(poly?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [[[15, 10], [35, 10], [35, 30], [15, 30], [15, 10]]],
    });
  });

  it('does not clip when the detection already has significant stored rotation', () => {
    const { cameraStore, modeManager } = makeSingleCamHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.setTrackFeature(0, [0, 0, 40, 40], [stickingOutPolygon]);
    cameraStore.getTrack(trackId).setFeatureAttribute(0, ROTATION_ATTRIBUTE_NAME, Math.PI / 4);
    modeManager.handler.trackSelect(trackId, true);
    // Omit rotation arg — must still consult the stored attribute
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 20, 40]);

    const poly = cameraStore.getTrack(trackId).features[0]?.geometry?.features[0];
    expect(poly?.geometry).toEqual(stickingOutPolygon.geometry);
  });

  it('clips when rotation is explicitly cleared (0) even if stored rotation existed', () => {
    const { cameraStore, modeManager } = makeSingleCamHarness();
    const trackId = modeManager.handler.trackAdd();
    modeManager.handler.setTrackFeature(0, [0, 0, 40, 40], [stickingOutPolygon]);
    cameraStore.getTrack(trackId).setFeatureAttribute(0, ROTATION_ATTRIBUTE_NAME, Math.PI / 4);
    modeManager.handler.trackSelect(trackId, true);
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 20, 40], 0);

    const poly = cameraStore.getTrack(trackId).features[0]?.geometry?.features[0];
    expect(poly?.geometry).toEqual({
      type: 'Polygon',
      coordinates: [[[0, 0], [20, 0], [20, 20], [0, 40], [0, 0]]],
    });
  });
});

const prompt = vi.hoisted(() => vi.fn());
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt }) }));

describe('deleting lassoed polygon points', () => {
  const ring: GeoJSON.Position[] = [[0, 0], [50, 0], [100, 0], [100, 50], [50, 50], [0, 50], [0, 0]];

  function editPolygon(extra: GeoJSON.Feature<GeoJSON.Polygon>[] = []) {
    const recipe = new PolygonBase();
    const { cameraStore, modeManager: manager } = makeHarness(undefined, [recipe]);
    const id = manager.handler.trackAdd();
    const track = cameraStore.getTrack(id, 'left');
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 100, 50] }, [
      { type: 'Feature', properties: { key: '' }, geometry: { type: 'Polygon', coordinates: [ring, [[10, 10], [20, 10], [20, 20], [10, 10]]] } },
      ...extra,
    ]);
    recipe.activate();
    const coordinates = () => (
      track.getFeatureGeometry(0, { type: 'Polygon', key: '' })[0].geometry.coordinates);
    return {
      cameraStore, manager, track, id, coordinates,
    };
  }

  it('removes them together, closes the ring, keeps holes and refits the box', () => {
    const { manager, track, coordinates } = editPolygon();
    manager.handler.selectFeatureHandles([2, 3], '');
    manager.handler.removePoint();
    expect(coordinates()).toEqual([
      [[0, 0], [50, 0], [50, 50], [0, 50], [0, 0]],
      [[10, 10], [20, 10], [20, 20], [10, 10]],
    ]);
    expect(track.features[0].bounds).toEqual([0, 0, 50, 50]);
    expect(manager.selectedFeatureHandles.value).toEqual([]);
    expect(manager.editingMode.value).toBe('Polygon');
  });

  it('closes the ring on the new first point', () => {
    const { manager, coordinates } = editPolygon();
    manager.handler.selectFeatureHandles([0, 5], '');
    manager.handler.removePoint();
    expect(coordinates()[0]).toEqual([[50, 0], [100, 0], [100, 50], [50, 50], [50, 0]]);
  });

  it('keeps the box around the detection\'s other polygons', () => {
    const { manager, track } = editPolygon([{
      type: 'Feature', properties: { key: '1' }, geometry: { type: 'Polygon', coordinates: [[[200, 0], [210, 0], [210, 10], [200, 0]]] },
    }]);
    manager.handler.selectFeatureHandles([2, 3], '');
    manager.handler.removePoint();
    expect(track.features[0].bounds).toEqual([0, 0, 210, 50]);
  });

  it('refuses to leave fewer than 3 points, and keeps the selection', () => {
    const { manager, coordinates } = editPolygon();
    manager.handler.selectFeatureHandles([0, 1, 2, 3], '');
    manager.handler.removePoint();
    expect(coordinates()[0]).toEqual(ring);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(manager.selectedFeatureHandles.value).toEqual([0, 1, 2, 3]);
  });

  it('mirrors the result to aligned cameras', () => {
    const { cameraStore, manager, id } = editPolygon();
    manager.handler.selectFeatureHandles([2, 3], '');
    manager.handler.removePoint();
    expect(cameraStore.getTrack(id, 'right').features[0].bounds).toEqual([100, 0, 150, 50]);
  });

  it('forgets lassoed points when a single point is picked', () => {
    const { manager } = editPolygon();
    manager.handler.selectFeatureHandles([2, 3], '');
    manager.handler.selectFeatureHandle(1, '');
    expect(manager.selectedFeatureHandles.value).toEqual([]);
    expect(manager.selectedFeatureHandle.value).toBe(1);
  });
});

describe('centerline editing continuity', () => {
  it('keeps the saved line editable after deleting an interior vertex', () => {
    const recipe = new HeadTail();
    const { cameraStore, modeManager: manager } = makeHarness(undefined, [recipe]);
    const id = manager.handler.trackAdd();
    const track = cameraStore.getTrack(id, 'left');
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 100, 100] }, headTailFeatures([[10, 10], [50, 50], [90, 10]]));
    recipe.activate();
    manager.handler.selectFeatureHandle(1, 'HeadTails');
    manager.handler.removePoint();
    expect(manager.selectedKey.value).toBe('HeadTails');
    expect(manager.editingMode.value).toBe('LineString');
    expect(manager.editingDetails.value).toBe('Editing');
    expect(manager.selectedFeatureHandle.value).toBe(-1);
    expect(track.getFeatureGeometry(0, { key: 'HeadTails' })[0].geometry.coordinates).toEqual([[10, 10], [90, 10]]);
    // Move an endpoint through the same update path, without reactivating a tool.
    manager.handler.updateGeoJSON('editing', 0, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[20, 20], [90, 10]] },
    }, manager.selectedKey.value);
    expect(track.getFeatureGeometry(0, { key: 'HeadTails' })[0].geometry.coordinates).toEqual([[20, 20], [90, 10]]);
    expect(track.features[0].bounds).toEqual([0, 0, 100, 100]);
  });
});

describe('length of a line moved without automatic updates', () => {
  const { updateLengthsOnModify, autoComputeOtherCamera } = clientSettings.stereoSettings;
  beforeEach(() => {
    clientSettings.stereoSettings.updateLengthsOnModify = false;
    clientSettings.stereoSettings.autoComputeOtherCamera = false;
  });
  afterEach(() => {
    Object.assign(clientSettings.stereoSettings, { updateLengthsOnModify, autoComputeOtherCamera });
  });

  it.each([[true, undefined], [false, 42]])('stereo dataset %s: the other camera has length %s', (stereo, expected) => {
    const { cameraStore, alignedView, modeManager: manager } = makeHarness(
      undefined,
      [new HeadTail()],
      undefined,
      undefined,
      ref(stereo),
    );
    alignedView.setEnabled(false); // it mirrors edits to the other camera itself
    ['left', 'right'].forEach((camera) => {
      const track = new Track(0, { confidencePairs: [['fish', 1]], begin: 0, end: 0 });
      track.setFeature({
        frame: 0, keyframe: true, bounds: [0, 0, 100, 100], fishLength: 42, attributes: { length: 42 },
      }, headTailFeatures([[10, 10], [90, 10]]));
      cameraStore.camMap.value.get(camera)?.trackStore.insert(track);
    });
    manager.selectedCamera.value = 'left';
    manager.handler.trackEdit(0);
    manager.handler.setAnnotationState({ editing: 'LineString', key: 'HeadTails' });
    manager.handler.updateGeoJSON('editing', 0, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[20, 20], [90, 10]] },
    }, 'HeadTails');
    expect(cameraStore.getTrack(0, 'left').features[0].attributes?.length).toBeUndefined();
    expect(cameraStore.getTrack(0, 'right').features[0].attributes?.length).toBe(expected);
  });
});

describe('successive auto-populate triggers', () => {
  it('emits a new box for each track, but not again when that box is edited', () => {
    const { modeManager: manager, newGeometryEvents } = makeHarness();
    const first = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    manager.handler.updateRectBounds(0, 0, [1, 1, 11, 11]);
    const second = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [20, 20, 30, 30]);
    expect(newGeometryEvents.map((event) => [event.trackId, event.source])).toEqual([
      [first, 'box'], [second, 'box'],
    ]);
  });

  it('emits again when the same track gets a new box on a later frame', () => {
    const { modeManager: manager, newGeometryEvents } = makeHarness();
    const trackId = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    manager.handler.updateRectBounds(1, 0, [20, 20, 30, 30]);
    manager.handler.updateRectBounds(1, 0, [21, 21, 31, 31]);
    expect(newGeometryEvents.map((event) => [event.trackId, event.frameNum, event.source])).toEqual([
      [trackId, 0, 'box'], [trackId, 1, 'box'],
    ]);
  });

  it('emits both completed lines when annotations are drawn one after another', () => {
    const recipe = new HeadTail();
    const { modeManager: manager, newGeometryEvents } = makeHarness(undefined, [recipe]);
    const draw = (coordinates: number[][]) => manager.handler.updateGeoJSON('in-progress', 0, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates },
    }, 'HeadTails');
    const first = manager.handler.trackAdd();
    recipe.activate();
    draw([[0, 0]]);
    draw([[0, 0], [10, 10]]);
    const second = manager.handler.trackAdd();
    recipe.activate();
    draw([[20, 20]]);
    draw([[20, 20], [30, 30]]);
    expect(newGeometryEvents.map((event) => [event.trackId, event.source])).toEqual([
      [first, 'line'], [second, 'line'],
    ]);
  });

  it('emits again when the same track gets a new line on a later frame', () => {
    const recipe = new HeadTail();
    const { modeManager: manager, newGeometryEvents } = makeHarness(undefined, [recipe]);
    const draw = (frame: number, coordinates: number[][]) => manager.handler.updateGeoJSON('in-progress', frame, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates },
    }, 'HeadTails');
    const trackId = manager.handler.trackAdd();
    recipe.activate();
    draw(0, [[0, 0]]);
    draw(0, [[0, 0], [10, 10]]);
    draw(1, [[20, 20]]);
    draw(1, [[20, 20], [30, 30]]);
    // Endpoint edit on frame 1 must not re-emit.
    manager.handler.updateGeoJSON('editing', 1, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[21, 21], [30, 30]] },
    }, manager.selectedKey.value);
    expect(newGeometryEvents.map((event) => [event.trackId, event.frameNum, event.source])).toEqual([
      [trackId, 0, 'line'], [trackId, 1, 'line'],
    ]);
  });
});

describe('auto-populate of point-segmented masks', () => {
  const polygon: [number, number][] = [[0, 0], [10, 0], [10, 10]];
  const confirm = (recipe: SegmentationPointClick) => recipe.bus.$emit('prediction-confirmed-multi', {
    frames: new Map([[0, { polygon, bounds: null, frameNum: 0 }]]),
  });

  it('emits the mask of a brand-new detection on every click, but not on restore, confirm or a refinement of an existing one without head/tail', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager: manager, newGeometryEvents } = makeHarness(undefined, [recipe]);
    const fresh = manager.handler.trackAdd();
    const click = () => recipe.bus.$emit('prediction-ready', {
      polygon, bounds: null, frameNum: 0, controlPoints: { points: [[5, 5]], labels: [1] },
    });
    click();
    click();
    recipe.bus.$emit('prediction-ready', { polygon, bounds: null, frameNum: 0 });
    confirm(recipe);
    const event = {
      camera: 'left', trackId: fresh, frameNum: 0, source: 'mask', polygons: [{ exterior: polygon, holes: [] }],
    };
    expect(newGeometryEvents).toMatchObject([event, event]);
    expect(newGeometryEvents).toHaveLength(2);

    manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    newGeometryEvents.length = 0;
    click();
    confirm(recipe);
    expect(newGeometryEvents).toEqual([]);

    // An existing detection with a head/tail line: the line may need to follow
    // the new mask, so the mask it replaces goes along; the box keeps the line.
    const lined = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    cameraStore.getTrack(lined, 'left').setFeature({ frame: 0, keyframe: true }, [
      { type: 'Feature', properties: { key: 'old' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [4, 0], [4, 4], [0, 0]]] } },
      ...headTailFeatures([[30, 40], [1, 1]]),
    ]);
    newGeometryEvents.length = 0;
    click();
    expect(newGeometryEvents).toMatchObject([{
      trackId: lined, source: 'mask', replaces: [{ exterior: [[0, 0], [4, 0], [4, 4], [0, 0]], holes: [] }],
    }]);
    const [feature] = cameraStore.getTrack(lined, 'left').getFeature(0);
    const { maskBounds } = newGeometryEvents[0] as { maskBounds: number[] };
    expect(feature?.bounds).toEqual([
      Math.min(maskBounds[0], 1), Math.min(maskBounds[1], 1), Math.max(maskBounds[2], 30), Math.max(maskBounds[3], 40),
    ]);
  });

  it('boxes every vertex of a loaded line on the first click, and leaves a deleted line deleted', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager: manager, newGeometryEvents } = makeHarness(undefined, [recipe]);
    const id = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    const track = cameraStore.getTrack(id, 'left');
    track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[1, 1], [60, 70], [2, 2]]));
    // As loaded from CSV: the line geometry alone, no head/tail fields.
    delete track.features[0].head;
    delete track.features[0].tail;
    newGeometryEvents.length = 0;
    const click = () => recipe.bus.$emit('prediction-ready', {
      polygon, bounds: null, frameNum: 0, controlPoints: { points: [[5, 5]], labels: [1] },
    });
    click();
    const [, , right, bottom] = track.getFeature(0)[0]!.bounds!;
    expect(right).toBeGreaterThanOrEqual(60);
    expect(bottom).toBeGreaterThanOrEqual(70);
    expect(newGeometryEvents).toHaveLength(1);

    new HeadTail().delete(0, track, 'HeadTails', 'LineString');
    click();
    expect(newGeometryEvents).toHaveLength(1);
  });
});

describe('useModeManager point segmentation masks', () => {
  const components = [
    { exterior: [[0, 0], [10, 0], [10, 10]] as [number, number][], holes: [[[2, 2], [4, 2], [4, 4]] as [number, number][]] },
    { exterior: [[20, 0], [30, 0], [30, 10]] as [number, number][], holes: [] },
  ];

  it('stores every component with its holes, then drops the ones a refinement loses', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager } = makeHarness(undefined, [recipe]);
    const trackId = modeManager.handler.trackAdd();
    const predicted = (polygons: typeof components) => recipe.bus.$emit('prediction-ready', {
      polygon: polygons[0].exterior,
      polygons,
      bounds: null,
      frameNum: 0,
      controlPoints: { points: [[5, 5]], labels: [1] },
    });

    predicted(components);
    const track = cameraStore.getTrack(trackId, 'left');
    expect(track.getPolygonFeatures(0).map((p) => [p.key, p.holeCount])).toEqual([
      ['SegmentationPolygon', 1], ['SegmentationPolygon-1', 0],
    ]);
    expect(track.getFeature(0)[0]?.bounds).toEqual([0, 0, 30, 10]);

    predicted([components[1]]);
    expect(track.getPolygonFeatures(0).map((p) => p.key)).toEqual(['SegmentationPolygon']);
    expect(track.getFeature(0)[0]?.bounds).toEqual([20, 0, 30, 10]);

    recipe.bus.$emit('prediction-reset', { frameNum: 0 });
    expect(track.getFeature(0)[0]).toBeNull();
  });

  it('lets the emptied detection be deleted after a reset (interval tree stays in sync)', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager } = makeHarness(undefined, [recipe]);
    const trackId = modeManager.handler.trackAdd();
    recipe.bus.$emit('prediction-ready', {
      polygon: [[0, 0], [10, 0], [10, 10]],
      bounds: null,
      frameNum: 0,
      controlPoints: { points: [[5, 5]], labels: [1] },
    });
    recipe.bus.$emit('prediction-ready', {
      polygon: [[0, 0], [20, 0], [20, 20]],
      bounds: null,
      frameNum: 0,
      controlPoints: { points: [[5, 5], [8, 8]], labels: [1, 1] },
    });
    recipe.bus.$emit('prediction-reset', { frameNum: 0 });
    const track = cameraStore.getTrack(trackId, 'left');
    expect(track.begin).toBe(Infinity);
    expect(track.end).toBe(0);
    expect(() => modeManager.handler.removeTrack([trackId], true)).not.toThrow();
    expect(cameraStore.getPossibleTrack(trackId, 'left')).toBeUndefined();
  });

  it('clears the pending mask on every Reset, including a second segmentation pass', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager } = makeHarness(undefined, [recipe]);
    const trackId = modeManager.handler.trackAdd();
    const predict = (polygon: [number, number][]) => recipe.bus.$emit('prediction-ready', {
      polygon, bounds: null, frameNum: 0, controlPoints: { points: [[5, 5]], labels: [1] },
    });

    predict([[0, 0], [10, 0], [10, 10]]);
    expect(cameraStore.getTrack(trackId, 'left').getPolygonFeatures(0)).toHaveLength(1);
    recipe.resetPoints();
    expect(cameraStore.getTrack(trackId, 'left').getFeature(0)[0]).toBeNull();
    expect(recipe.hasPoints()).toBe(false);
    expect(recipe.hasPendingPrediction()).toBe(false);

    predict([[0, 0], [20, 0], [20, 20]]);
    expect(cameraStore.getTrack(trackId, 'left').getPolygonFeatures(0)).toHaveLength(1);
    recipe.resetPoints();
    expect(cameraStore.getTrack(trackId, 'left').getFeature(0)[0]).toBeNull();
  });
});

describe('stereo mapping of a line being drawn', () => {
  it('waits for both ends instead of mapping the first one alone', () => {
    const wasAutoCompute = clientSettings.stereoSettings.autoComputeOtherCamera;
    clientSettings.stereoSettings.autoComputeOtherCamera = true;
    try {
      const recipe = new HeadTail();
      const events: StereoAnnotationCompleteParams[] = [];
      const { modeManager: manager } = makeHarness(undefined, [recipe], (params) => events.push(params));
      manager.handler.trackAdd();
      recipe.activate();
      const draw = (coordinates: number[][]) => manager.handler.updateGeoJSON('in-progress', 0, 0, {
        type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates },
      }, 'HeadTails');
      draw([[10, 10]]);
      expect(events).toEqual([]);
      draw([[10, 10], [90, 10]]);
      expect(events.map((e) => e.type)).toEqual(['line']);
    } finally {
      clientSettings.stereoSettings.autoComputeOtherCamera = wasAutoCompute;
    }
  });
});

describe('a point segmentation of a detection that already has a polygon', () => {
  const existing: GeoJSON.Feature = {
    type: 'Feature',
    properties: { key: '' },
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [40, 0], [40, 40], [0, 0]]] },
  };

  it('replaces the polygon with the mask, and a reset brings it back', () => {
    const recipe = new SegmentationPointClick();
    const { cameraStore, modeManager: manager } = makeHarness(undefined, [recipe]);
    const trackId = manager.handler.trackAdd();
    const track = cameraStore.getTrack(trackId, 'left');
    track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 40, 40] }, [existing as never]);
    expect(track.getPolygonFeatures(0).map((p) => p.key)).toEqual(['']);

    recipe.bus.$emit('prediction-ready', {
      polygon: [[5, 5], [20, 5], [20, 20]], bounds: null, frameNum: 0, controlPoints: { points: [[10, 10]], labels: [1] },
    });
    expect(track.getPolygonFeatures(0).map((p) => p.key)).toEqual(['SegmentationPolygon']);

    recipe.bus.$emit('prediction-reset', { frameNum: 0 });
    expect(track.getPolygonFeatures(0).map((p) => p.key)).toEqual(['']);
    expect(track.getFeature(0)[0]?.bounds).toEqual([0, 0, 40, 40]);
  });
});

describe('entering polygon editing', () => {
  const polygon = (key: string): GeoJSON.Feature<GeoJSON.Polygon> => ({
    type: 'Feature',
    properties: { key },
    geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
  });

  it('lands on the keyed mask a detection already has', () => {
    const { cameraStore, modeManager: manager } = makeHarness();
    const id = manager.handler.trackAdd();
    cameraStore.getTrack(id, 'left').setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 10, 10] }, [polygon('SegmentationPolygon')]);
    manager.handler.setAnnotationState({ editing: 'LineString', key: 'HeadTails' });
    manager.handler.setAnnotationState({ editing: 'Polygon', key: '' });
    expect(manager.selectedKey.value).toBe('SegmentationPolygon');
  });

  it('keeps the default polygon and an explicitly requested new key', () => {
    const { cameraStore, modeManager: manager } = makeHarness();
    const id = manager.handler.trackAdd();
    cameraStore.getTrack(id, 'left').setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 10, 10] }, [polygon(''), polygon('1')]);
    manager.handler.setAnnotationState({ editing: 'Polygon', key: '' });
    expect(manager.selectedKey.value).toBe('');
    manager.handler.setAnnotationState({ editing: 'Polygon', key: '2' });
    expect(manager.selectedKey.value).toBe('2');
  });
});

describe('confirming a point segmentation', () => {
  it('deselects the detection, and removes one with nothing drawn', () => {
    const recipe = new SegmentationPointClick();
    const { modeManager: manager, cameraStore } = makeHarness(undefined, [recipe]);
    recipe.activate();
    const drawn = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    manager.handler.trackEdit(drawn);
    recipe.resetPoints();
    manager.handler.confirmRecipe();
    expect(manager.selectedTrackId.value).toBeNull();
    expect(manager.editingTrack.value).toBe(false);
    expect(recipe.active.value).toBe(true);
    expect(cameraStore.getPossibleTrack(drawn, 'left')).toBeDefined();

    const empty = manager.handler.trackAdd();
    recipe.resetPoints();
    manager.handler.confirmRecipe();
    expect(manager.selectedTrackId.value).toBeNull();
    expect(cameraStore.getPossibleTrack(empty, 'left')).toBeUndefined();
    expect(cameraStore.getPossibleTrack(drawn, 'left')).toBeDefined();
  });
});

describe('confirming a point segmentation and leaving segmentation mode', () => {
  it('keeps the mask and the selection, and stays out of segmentation on the next edit', async () => {
    const recipe = new SegmentationPointClick();
    const polygon: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    const predictFn = vi.fn().mockResolvedValue({ success: true, polygon, bounds: [0, 0, 10, 10] });
    recipe.initialize({ predictFn, getImagePath: () => 'image.png' });
    const { modeManager: manager, cameraStore } = makeHarness(undefined, [recipe]);
    recipe.activate();
    const id = manager.selectedTrackId.value!;
    const track = cameraStore.getTrack(id, 'left');
    manager.handler.updateGeoJSON('editing', 0, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [5, 5] },
    }, 'SegmentationPolygon');
    await vi.waitFor(() => expect(track.getPolygonFeatures(0)).toHaveLength(1));
    expect(recipe.hasPendingPrediction()).toBe(true);

    manager.handler.segmentationConfirmAndExit();
    expect(recipe.active.value).toBe(false);
    expect(manager.selectedTrackId.value).toBe(id);
    expect(manager.editingTrack.value).toBe(false);
    expect(manager.segmentationPoints.value.points).toEqual([]);
    // Nothing is left to roll back once confirmed.
    recipe.resetPoints();
    expect(track.getPolygonFeatures(0)).toHaveLength(1);

    manager.handler.trackEdit(id);
    expect(manager.editingMode.value).toBe('rectangle');
    expect(recipe.active.value).toBe(false);
  });

  it('removes a detection with nothing drawn', () => {
    const recipe = new SegmentationPointClick();
    const { modeManager: manager, cameraStore } = makeHarness(undefined, [recipe]);
    recipe.activate();
    const id = manager.selectedTrackId.value!;
    manager.handler.segmentationConfirmAndExit();
    expect(manager.selectedTrackId.value).toBeNull();
    expect(cameraStore.getPossibleTrack(id, 'left')).toBeUndefined();
    expect(recipe.active.value).toBe(false);
  });
});

describe('stereo copy of a point-segmented mask', () => {
  it('runs once per click and not again when the mask is confirmed', () => {
    const wasAutoCompute = clientSettings.stereoSettings.autoComputeOtherCamera;
    clientSettings.stereoSettings.autoComputeOtherCamera = true;
    try {
      const recipe = new SegmentationPointClick();
      const events: StereoAnnotationCompleteParams[] = [];
      const { modeManager: manager } = makeHarness(undefined, [recipe], (params) => events.push(params));
      manager.handler.trackAdd();
      const result = {
        polygon: [[0, 0], [10, 0], [10, 10]] as [number, number][],
        bounds: null,
        frameNum: 0,
        controlPoints: { points: [[5, 5]] as [number, number][], labels: [1] },
      };
      recipe.bus.$emit('prediction-ready', result);
      expect(events.map((e) => e.type)).toEqual(['segmentation']);
      recipe.bus.$emit('prediction-confirmed', result);
      recipe.bus.$emit('prediction-confirmed-multi', { frames: new Map([[0, result]]) });
      expect(events.map((e) => e.type)).toEqual(['segmentation']);
    } finally {
      clientSettings.stereoSettings.autoComputeOtherCamera = wasAutoCompute;
    }
  });
});

describe('a right-click that enters point segmentation editing', () => {
  const press = () => document.dispatchEvent(new MouseEvent('mousedown', { button: 2 }));
  it('is not finalized by the contextmenu that follows it, unlike a later right-click or a user reset', () => {
    const recipe = new SegmentationPointClick();
    const { modeManager: manager } = makeHarness(undefined, [recipe]);
    recipe.activate();
    const first = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    const second = manager.handler.trackAdd();
    manager.handler.updateRectBounds(0, 0, [20, 20, 30, 30]);
    expect(manager.selectedTrackId.value).toBe(second);
    // Selecting another detection clears the recipe, but not as a user reset.
    press();
    manager.handler.trackEdit(first);
    expect(manager.selectedTrackId.value).toBe(first);
    expect(manager.editingTrack.value).toBe(true);
    expect(recipe.wasReset).toBe(false);
    // On Windows the contextmenu of that right-click arrives after edit mode began.
    manager.handler.confirmRecipe();
    expect(manager.selectedTrackId.value).toBe(first);
    expect(manager.editingTrack.value).toBe(true);
    // A later right-click with no points placed finalizes and deselects it.
    press();
    manager.handler.confirmRecipe();
    expect(manager.selectedTrackId.value).toBeNull();
    expect(manager.editingTrack.value).toBe(false);
    // So does one after a reset by the user, even within the same press.
    press();
    manager.handler.trackEdit(second);
    recipe.resetPoints();
    expect(recipe.wasReset).toBe(true);
    manager.handler.confirmRecipe();
    expect(manager.selectedTrackId.value).toBeNull();
    expect(manager.editingTrack.value).toBe(false);
    // With nothing selected a right-click changes nothing.
    press();
    manager.handler.confirmRecipe();
    expect(recipe.active.value).toBe(true);
  });
});

describe('continuous detection creation', () => {
  const { newTrackSettings } = clientSettings.trackSettings;
  const { mode } = newTrackSettings;
  const { continuous } = newTrackSettings.modeSettings.Detection;
  beforeEach(() => {
    newTrackSettings.mode = 'Detection';
    newTrackSettings.modeSettings.Detection.continuous = true;
  });
  afterEach(() => {
    newTrackSettings.mode = mode;
    newTrackSettings.modeSettings.Detection.continuous = continuous;
  });

  const polygon = {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
  };

  it.each(['rectangle', 'Polygon'] as const)('commits a finished %s once while it is still on the edit layer', (editing) => {
    const recipe = new PolygonBase();
    const { cameraStore, modeManager } = makeHarness(undefined, [recipe]);
    const { handler } = modeManager;
    // Like the edit layer, which holds the finished shape until it is reset.
    const commit = vi.fn(() => {
      if (commit.mock.calls.length > 5) return;
      if (editing === 'rectangle') handler.updateRectBounds(0, 0, [1, 2, 10, 20]);
      else handler.updateGeoJSON('editing', 0, 0, polygon, '');
    });
    const id = handler.trackAdd();
    handler.setAnnotationState({ editing });
    recipe.active.value = editing === 'Polygon';
    handler.registerFinalizeCreation('left', commit);
    commit();
    expect(commit).toHaveBeenCalledOnce();
    expect(cameraStore.getTrack(id, 'left').features[0].bounds).toBeDefined();
    expect(modeManager.selectedTrackId.value).not.toBe(id);
    expect(modeManager.editingMode.value).toBe(editing);
    expect(modeManager.editingDetails.value).toBe('Creating');
    expect(cameraStore.camMap.value.get('left')!.trackStore.annotationIds.value).toHaveLength(2);
  });

  it('still finalizes a shape in progress when the user starts another detection', () => {
    const { modeManager } = makeHarness();
    const finalize = vi.fn();
    modeManager.handler.registerFinalizeCreation('left', finalize);
    modeManager.handler.trackAdd();
    expect(finalize).toHaveBeenCalledOnce();
  });
});

describe('editing a new detection on the other camera', () => {
  /** Each camera's edit layer commits its shape to its own camera, as the app's do. */
  function stereoHarness(mountOrder: string[]) {
    const harness = makeHarness();
    harness.alignedView.setEnabled(false);
    const { handler, selectedCamera } = harness.modeManager;
    const drawn: Record<string, boolean> = {};
    mountOrder.forEach((camera) => handler.registerFinalizeCreation(camera, () => {
      if (!drawn[camera]) return;
      selectedCamera.value = camera;
      handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    }));
    return { ...harness, drawn };
  }

  it.each([
    [['left', 'right']],
    [['right', 'left']],
  ])('keeps what was drawn when the cameras mounted as %s', (mountOrder) => {
    const { cameraStore, modeManager, drawn } = stereoHarness(mountOrder);
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    drawn.left = true;
    modeManager.selectedCamera.value = 'right';
    modeManager.handler.trackEdit(id);

    expect(modeManager.selectedCamera.value).toBe('right');
    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(modeManager.editingTrack.value).toBe(true);
    expect(cameraStore.getTrack(id, 'left').featureIndex).toEqual([0]);
    expect(cameraStore.getTrack(id, 'right').featureIndex).toEqual([]);
    expect(cameraStore.camMap.value.get('left')!.trackStore.annotationIds.value).toEqual([id]);
  });

  it('selects a track that is already on the camera instead of adding it again', () => {
    const { cameraStore, modeManager } = stereoHarness([]);
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    const track = cameraStore.getTrack(id, 'left');
    expect(modeManager.handler.trackAdd(id)).toBe(id);
    expect(cameraStore.getTrack(id, 'left')).toBe(track);
    expect(cameraStore.camMap.value.get('left')!.trackStore.annotationIds.value).toEqual([id]);
    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(modeManager.editingTrack.value).toBe(true);
  });

  it('finishes a half-drawn shape on its own camera and keeps that detection selected', () => {
    const { cameraStore, modeManager } = stereoHarness([]);
    const { handler } = modeManager;
    const other = vi.fn();
    const id = handler.trackAdd();
    // As in continuous mode, committing moves on to the next detection.
    const commit = vi.fn(() => {
      handler.registerFinalizeCreation('left', () => undefined);
      handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
      handler.trackAdd();
    });
    handler.registerFinalizeCreation('left', commit);
    handler.registerFinalizeCreation('right', other);
    handler.finalizeDrawing();
    expect(commit).toHaveBeenCalledWith(true);
    expect(other).not.toHaveBeenCalled();
    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(cameraStore.camMap.value.get('left')!.trackStore.annotationIds.value).toEqual([id]);
    expect(cameraStore.getTrack(id, 'left').featureIndex).toEqual([0]);
  });
});

describe('annotation toolbar creation', () => {
  it.each(['rectangle', 'Polygon', 'LineString', 'Point'] as const)('starts a new annotation in %s mode without a selected track', (editing) => {
    const { cameraStore, modeManager } = makeHarness();
    modeManager.handler.setAnnotationState({ editing });
    const id = modeManager.selectedTrackId.value!;
    expect(cameraStore.getPossibleTrack(id, 'left')).toBeDefined();
    expect(modeManager.editingMode.value).toBe(editing);
    expect(modeManager.editingDetails.value).toBe('Creating');
    modeManager.handler.trackAbort();
    expect(cameraStore.getPossibleTrack(id, 'left')).toBeUndefined();
  });

  it('activates a line recipe and preserves its geometry key during creation', () => {
    const recipe = new HeadTail();
    const { modeManager } = makeHarness(undefined, [recipe]);
    recipe.activate();
    expect(modeManager.selectedTrackId.value).not.toBeNull();
    expect(modeManager.editingMode.value).toBe('LineString');
    expect(modeManager.selectedKey.value).toBe('HeadTails');
    expect(recipe.active.value).toBe(true);
  });

  it('switches the selected annotation into editing without adding another track', () => {
    const { cameraStore, modeManager } = makeHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [1, 2, 10, 20]);
    modeManager.handler.trackSelect(id, false);
    const count = cameraStore.sortedTracks.value.length;
    modeManager.handler.setAnnotationState({ editing: 'Polygon' });
    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(modeManager.editingMode.value).toBe('Polygon');
    expect(cameraStore.sortedTracks.value).toHaveLength(count);
  });

  it('does not create annotations in read-only or multi-select mode', () => {
    const { cameraStore, modeManager, readonlyState } = makeHarness();
    readonlyState.value = true;
    modeManager.handler.setAnnotationState({ editing: 'rectangle' });
    expect(cameraStore.sortedTracks.value).toHaveLength(0);
    readonlyState.value = false;
    modeManager.multiSelectList.value = [1, 2];
    modeManager.handler.setAnnotationState({ editing: 'Polygon' });
    expect(cameraStore.sortedTracks.value).toHaveLength(0);
    expect(modeManager.multiSelectList.value).toEqual([1, 2]);
  });

  it.each(['lassoModeActive', 'lassoDrawing'] as const)(
    'does not create annotations while %s',
    (flag) => {
      const harness = makeHarness();
      harness[flag].value = true;
      harness.modeManager.handler.setAnnotationState({ editing: 'rectangle' });
      expect(harness.cameraStore.sortedTracks.value).toHaveLength(0);
      expect(harness.modeManager.editingMode.value).toBe(false);
    },
  );
});

it.each(['Detection', 'Track'] as const)('toolbar creation uses the configured %s settings', (mode) => {
  const previous = JSON.parse(JSON.stringify(clientSettings.trackSettings.newTrackSettings));
  try {
    const settings = clientSettings.trackSettings.newTrackSettings;
    settings.mode = mode;
    settings.type = 'toolbar-type';
    settings.modeSettings.Track.interpolate = true;
    const { cameraStore, modeManager } = makeHarness();
    modeManager.handler.setAnnotationState({ editing: 'rectangle' });
    const id = modeManager.selectedTrackId.value!;
    modeManager.handler.updateRectBounds(0, 0, [1, 2, 10, 20]);
    const track = cameraStore.getTrack(id, 'left');
    expect(track.confidencePairs[0][0]).toBe('toolbar-type');
    expect(track.features[0].interpolate).toBe(mode === 'Track');
  } finally {
    clientSettings.trackSettings.newTrackSettings = previous;
  }
});

it('auto-populates only the drawn keyframe, never the frames it interpolates across', () => {
  const previous = JSON.parse(JSON.stringify(clientSettings.trackSettings.newTrackSettings));
  try {
    const settings = clientSettings.trackSettings.newTrackSettings;
    settings.mode = 'Track';
    settings.modeSettings.Track.interpolate = true;
    const { modeManager, newGeometryEvents } = makeHarness();
    modeManager.handler.setAnnotationState({ editing: 'rectangle' });
    const trackId = modeManager.selectedTrackId.value!;
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    expect(newGeometryEvents).toMatchObject([{ frameNum: 0, source: 'box' }]);
    expect(newGeometryEvents[0].interpolated).toBeUndefined();
    newGeometryEvents.length = 0;
    modeManager.handler.updateRectBounds(4, 0, [40, 0, 50, 10]);
    expect(newGeometryEvents).toEqual([{
      camera: 'left', trackId, frameNum: 4, source: 'box', bounds: [40, 0, 50, 10],
    }]);
  } finally {
    clientSettings.trackSettings.newTrackSettings = previous;
  }
});

it('waits for segmentation initialization before creating an annotation', async () => {
  const recipe = new SegmentationPointClick();
  let initialize: () => void = () => {};
  recipe.initialize({
    predictFn: vi.fn(),
    getImagePath: () => '',
    initializeServiceFn: () => new Promise<void>((resolve) => { initialize = resolve; }),
  });
  const { modeManager } = makeHarness(undefined, [recipe]);
  recipe.activate();
  expect(modeManager.selectedTrackId.value).toBeNull();
  initialize();
  await Promise.resolve();
  expect(modeManager.selectedTrackId.value).not.toBeNull();
  expect(modeManager.editingMode.value).toBe('Point');
  expect(recipe.active.value).toBe(true);
});

it('cancels async segmentation activation if lasso starts before init finishes', async () => {
  const recipe = new SegmentationPointClick();
  let initialize: () => void = () => {};
  recipe.initialize({
    predictFn: vi.fn(),
    getImagePath: () => '',
    initializeServiceFn: () => new Promise<void>((resolve) => { initialize = resolve; }),
  });
  const { cameraStore, modeManager, lassoModeActive } = makeHarness(undefined, [recipe]);
  recipe.activate();
  expect(modeManager.selectedTrackId.value).toBeNull();
  lassoModeActive.value = true;
  initialize();
  await Promise.resolve();
  expect(cameraStore.sortedTracks.value).toHaveLength(0);
  expect(modeManager.selectedTrackId.value).toBeNull();
  expect(modeManager.editingMode.value).toBe(false);
  expect(recipe.active.value).toBe(false);
});

it.each([true, false])('a new track made by point segmentation follows the new-track Interpolate setting (%s)', (interpolate) => {
  const previous = JSON.parse(JSON.stringify(clientSettings.trackSettings.newTrackSettings));
  try {
    const settings = clientSettings.trackSettings.newTrackSettings;
    settings.mode = 'Track';
    settings.modeSettings.Track.interpolate = interpolate;
    const recipe = new SegmentationPointClick();
    const { modeManager, cameraStore } = makeHarness(undefined, [recipe]);
    const trackId = modeManager.handler.trackAdd();
    [0, 4].forEach((frameNum) => recipe.bus.$emit('prediction-ready', {
      polygon: [[0, 0], [10, 0], [10, 10]], bounds: [0, 0, 10, 10], frameNum,
    }));
    const track = cameraStore.getPossibleTrack(trackId, 'left')!;
    expect(track.features[0].interpolate).toBe(interpolate);
    expect(track.getFeature(2)[0] !== null).toBe(interpolate);
  } finally {
    clientSettings.trackSettings.newTrackSettings = previous;
  }
});

it.each([true, false])('keeps an interpolation toggle when a pending mask is applied again (setting %s)', (setting) => {
  const previous = JSON.parse(JSON.stringify(clientSettings.trackSettings.newTrackSettings));
  try {
    const settings = clientSettings.trackSettings.newTrackSettings;
    settings.mode = 'Track';
    settings.modeSettings.Track.interpolate = setting;
    const recipe = new SegmentationPointClick();
    const { modeManager, cameraStore } = makeHarness(undefined, [recipe]);
    const trackId = modeManager.handler.trackAdd();
    const show = (frameNum: number) => recipe.bus.$emit('prediction-ready', {
      polygon: [[0, 0], [10, 0], [10, 10]], bounds: [0, 0, 10, 10], frameNum,
    });
    show(0);
    show(10);
    const track = cameraStore.getPossibleTrack(trackId, 'left')!;
    track.toggleInterpolation(5);
    // Going back to the frame re-emits its unconfirmed mask.
    show(0);
    expect(track.features[0].interpolate).toBe(!setting);
  } finally {
    clientSettings.trackSettings.newTrackSettings = previous;
  }
});

describe('a detection drawn in Detection mode', () => {
  const previous = JSON.parse(JSON.stringify(clientSettings.trackSettings.newTrackSettings));
  beforeEach(() => {
    clientSettings.trackSettings.newTrackSettings.mode = 'Detection';
  });
  afterEach(() => {
    clientSettings.trackSettings.newTrackSettings = JSON.parse(JSON.stringify(previous));
  });

  /** Two cameras without mirroring, where seeking moves both. */
  function makeStereoHarness() {
    const harness = makeHarness();
    harness.alignedView.setEnabled(false);
    harness.aggregateController.value.seekCameraFrame = (_camera, frame) => {
      harness.perCamera.left.frame.value = frame;
      harness.perCamera.right.frame.value = frame;
    };
    return harness;
  }

  it('stops being edited once the frame moves off it, and stays editable on its own frame', async () => {
    const { modeManager, perCamera } = makeHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    expect(modeManager.editingTrack.value).toBe(true);
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 5;
    await nextTick();
    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(modeManager.editingTrack.value).toBe(false);
  });

  it('is not extended by a tool picked on another frame, which starts a new detection', async () => {
    const { cameraStore, modeManager, perCamera } = makeHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 5;
    await nextTick();
    modeManager.handler.setAnnotationState({ editing: 'rectangle' });
    const second = modeManager.selectedTrackId.value!;
    expect(second).not.toBe(id);
    modeManager.handler.updateRectBounds(5, 0, [20, 20, 30, 30]);
    expect(cameraStore.getTrack(id, 'left').featureIndex).toEqual([0]);
    expect(cameraStore.getTrack(second, 'left').featureIndex).toEqual([5]);
  });

  it('leaves a new detection with nothing drawn yet in edit mode across frames', async () => {
    const { modeManager, perCamera } = makeHarness();
    modeManager.handler.trackAdd();
    perCamera.left.frame.value = 5;
    await nextTick();
    expect(modeManager.editingTrack.value).toBe(true);
  });

  it('leaves an existing multi-frame track in edit mode across frames', async () => {
    const { cameraStore, modeManager, perCamera } = makeHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    cameraStore.getTrack(id, 'left').setFeature({ frame: 2, bounds: [0, 0, 10, 10], keyframe: true });
    modeManager.handler.trackSelect(id, true);
    perCamera.left.frame.value = 5;
    await nextTick();
    expect(modeManager.editingTrack.value).toBe(true);
  });

  it('leaves no empty copy on another camera when the frame changes before drawing there', async () => {
    const { cameraStore, modeManager, perCamera } = makeStereoHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    modeManager.selectedCamera.value = 'right';
    modeManager.handler.trackEdit(id);
    expect(cameraStore.getPossibleTrack(id, 'right')).toBeDefined();
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 5;
    await nextTick();
    expect(modeManager.editingTrack.value).toBe(false);
    expect(cameraStore.getPossibleTrack(id, 'right')).toBeUndefined();
    expect(cameraStore.getTrack(id, 'left').featureIndex).toEqual([0]);
  });

  it('returns to its own frame when edited on another camera from a different frame', async () => {
    const { cameraStore, modeManager, perCamera } = makeStereoHarness();
    const id = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 5;
    await nextTick();
    modeManager.selectedCamera.value = 'right';
    modeManager.handler.trackEdit(id);
    await nextTick();
    expect(perCamera.right.frame.value).toBe(0);
    expect(modeManager.editingTrack.value).toBe(true);
    modeManager.handler.updateRectBounds(perCamera.right.frame.value as number, 0, [0, 0, 10, 10]);
    expect(cameraStore.getTrack(id, 'left').featureIndex).toEqual([0]);
    expect(cameraStore.getTrack(id, 'right').featureIndex).toEqual([0]);
  });

  it('stops being edited when its camera has no image at the current time', async () => {
    const { modeManager, perCamera } = makeStereoHarness();
    modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
    // An aligned timeline leaves a camera on its last local frame in a gap.
    perCamera.left.hasFrame.value = false;
    modeManager.selectedCamera.value = 'right';
    perCamera.right.frame.value = 5;
    await nextTick();
    expect(modeManager.editingTrack.value).toBe(false);
  });

  // The viewer also tells the recipe about the new frame, before or after this.
  it.each(['before', 'after'])('keeps an unconfirmed mask when the frame changes (recipe told %s)', async (order) => {
    const recipe = new SegmentationPointClick();
    recipe.initialize({
      predictFn: async () => ({
        success: true, polygon: [[0, 0], [10, 0], [10, 10]], bounds: [0, 0, 10, 10],
      }),
      getImagePath: () => 'frame.png',
    });
    const { cameraStore, modeManager, perCamera } = makeHarness(undefined, [recipe]);
    const other = modeManager.handler.trackAdd();
    modeManager.handler.updateRectBounds(0, 0, [50, 50, 60, 60]);
    const id = modeManager.handler.trackAdd();
    recipe.activate();
    const track = cameraStore.getTrack(id, 'left');
    const ready = new Promise((resolve) => { recipe.bus.$once('prediction-ready', resolve); });
    recipe.update('editing', 0, track, [{
      type: 'Feature', geometry: { type: 'Point', coordinates: [5, 5] }, properties: {},
    }]);
    await ready;
    expect(recipe.hasPendingPrediction()).toBe(true);

    if (order === 'before') recipe.handleFrameChange(5);
    perCamera.left.frame.value = 5;
    perCamera.right.frame.value = 5;
    await nextTick();
    if (order === 'after') recipe.handleFrameChange(5);

    expect(modeManager.selectedTrackId.value).toBe(id);
    expect(modeManager.editingTrack.value).toBe(false);
    expect(recipe.active.value).toBe(false);

    modeManager.handler.trackSelect(other, false);
    expect(track.featureIndex).toEqual([0]);
    expect(track.getPolygonFeatures(0)).toHaveLength(1);
  });
});

it('keeps editing across frames in Track mode', async () => {
  const { modeManager, perCamera } = makeHarness();
  modeManager.handler.trackAdd();
  modeManager.handler.updateRectBounds(0, 0, [0, 0, 10, 10]);
  perCamera.left.frame.value = 5;
  await nextTick();
  expect(modeManager.editingTrack.value).toBe(true);
});

describe('going to a track with gaps between keyframes', () => {
  function setup(tracks: { camera: string; id: number; frames: number[]; interpolate?: boolean }[]) {
    const harness = makeHarness();
    tracks.forEach(({
      camera, id, frames, interpolate = false,
    }) => {
      harness.cameraStore.camMap.value.get(camera)!.trackStore.insert(Track.fromJSON({
        id,
        attributes: {},
        begin: frames[0],
        end: frames[frames.length - 1],
        confidencePairs: [['fish', 1]],
        features: frames.map((frame) => ({
          frame, interpolate, keyframe: true, bounds: [0, 0, 10, 10],
        })),
      }), { imported: true });
    });
    const seek = vi.spyOn(harness.aggregateController.value, 'seekCameraFrame');
    return { ...harness, seek };
  }

  it('seeks to the closest keyframe when clicking the track', () => {
    const { modeManager, perCamera, seek } = setup([{ camera: 'left', id: 1, frames: [0, 38, 200] }]);
    perCamera.left.frame.value = 39;
    modeManager.handler.trackSeek(1);
    expect(seek.mock.calls).toEqual([['left', 38]]);
    expect(modeManager.selectedTrackId.value).toBe(1);
  });

  it('seeks to the closest keyframe when stepping to the next track', () => {
    const { modeManager, perCamera, seek } = setup([
      { camera: 'left', id: 0, frames: [0, 100] },
      { camera: 'left', id: 1, frames: [0, 70, 100] },
    ]);
    perCamera.left.frame.value = 60;
    modeManager.handler.trackSelect(0, false);
    modeManager.handler.trackSelectNext(1, [{ id: 0 }, { id: 1 }] as never);
    expect(modeManager.selectedTrackId.value).toBe(1);
    expect(seek.mock.calls).toEqual([['left', 70]]);
  });

  it('stays put on an interpolated frame', () => {
    const { modeManager, perCamera, seek } = setup([
      {
        camera: 'left', id: 1, frames: [0, 100], interpolate: true,
      },
    ]);
    perCamera.left.frame.value = 50;
    modeManager.handler.trackSeek(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('stays put when only another camera shows the track', () => {
    const { modeManager, perCamera, seek } = setup([
      { camera: 'left', id: 1, frames: [0, 100] },
      { camera: 'right', id: 1, frames: [0, 50, 100] },
    ]);
    perCamera.left.frame.value = 50;
    perCamera.right.frame.value = 50;
    modeManager.handler.trackSeek(1);
    expect(seek).not.toHaveBeenCalled();
  });

  it('seeks the camera with the closest keyframe, in its own frame numbers', () => {
    const { modeManager, perCamera, seek } = setup([
      { camera: 'left', id: 1, frames: [0, 100] },
      { camera: 'right', id: 1, frames: [0, 45, 100] },
    ]);
    perCamera.left.frame.value = 50;
    perCamera.right.frame.value = 47;
    modeManager.handler.trackSeek(1);
    expect(seek.mock.calls).toEqual([['right', 45]]);
  });

  it('does not leave the current frame when editing, so a keyframe can be added in a gap', () => {
    const { modeManager, perCamera, seek } = setup([{ camera: 'left', id: 1, frames: [0, 100] }]);
    perCamera.left.frame.value = 50;
    modeManager.handler.trackEdit(1);
    expect(seek).not.toHaveBeenCalled();
  });
});

describe('a line with only a head or a tail', () => {
  function setup() {
    const recipe = new HeadTail();
    const { cameraStore, modeManager: manager } = makeHarness(undefined, [recipe]);
    const id = manager.handler.trackAdd();
    const track = cameraStore.getTrack(id, 'left');
    const click = (...coordinates: number[][]) => manager.handler.updateGeoJSON(
      coordinates.length > 1 ? 'editing' : 'in-progress',
      0,
      0,
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } },
      'HeadTails',
    );
    const drag = (key: string, x: number, y: number) => manager.handler.updateGeoJSON('editing', 0, 0, {
      type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [x, y] },
    }, key);
    const at = (key: string) => track.getFeatureGeometry(0, { key })[0]?.geometry.coordinates;
    return {
      recipe, manager, id, track, click, drag, at,
    };
  }

  it('waits for the second point until Done keeps the first one', () => {
    const {
      recipe, manager, click, at,
    } = setup();
    recipe.activate();
    click([50, 50]);
    expect(manager.placingLinePoint.value).toBe(true);
    expect(manager.loneLinePoint.value).toBe('head');
    expect(manager.editingDetails.value).toBe('Creating');
    manager.handler.finishLinePoint();
    expect(manager.placingLinePoint.value).toBe(false);
    expect(manager.editingDetails.value).toBe('Editing');
    expect(at('head')).toEqual([50, 50]);
    expect(at('tail')).toBeUndefined();
  });

  it('moves the placeholder box with the point instead of growing it', () => {
    const {
      recipe, manager, track, click, drag, at,
    } = setup();
    recipe.activate();
    click([50, 50]);
    manager.handler.finishLinePoint();
    drag('head', 200, 50);
    drag('head', 100.4, 300);
    expect(at('head')).toEqual([100.4, 300]);
    expect(at('tail')).toBeUndefined();
    expect(track.features[0].bounds).toEqual([95, 295, 105, 305]);
  });

  it('keeps a real box, growing it only to hold the point', () => {
    const {
      recipe, manager, track, click, drag,
    } = setup();
    manager.handler.updateRectBounds(0, 0, [0, 0, 100, 100]);
    recipe.activate();
    click([50, 50]);
    manager.handler.finishLinePoint();
    drag('head', 20, 20);
    expect(track.features[0].bounds).toEqual([0, 0, 100, 100]);
    drag('head', 120, 20);
    expect(track.features[0].bounds).toEqual([0, 0, 120, 100]);
  });

  it('adds the missing end only on request, and boxes the finished line', () => {
    const {
      recipe, manager, id, track, click, at,
    } = setup();
    recipe.activate();
    click([50, 50]);
    manager.handler.trackAbort();
    expect(manager.placingLinePoint.value).toBe(false);
    manager.handler.trackEdit(id);
    expect(manager.placingLinePoint.value).toBe(false);
    expect(manager.editingDetails.value).toBe('Editing');
    manager.handler.placeLinePoint();
    click([150, 50]);
    expect(at('HeadTails')).toEqual([[50, 50], [150, 50]]);
    expect(manager.placingLinePoint.value).toBe(false);
    expect(manager.loneLinePoint.value).toBeNull();
    expect(track.features[0].bounds).toEqual([40, 40, 160, 60]);
  });

  it('uses the H and T keys to place only the end that is missing', () => {
    const { recipe, manager, click } = setup();
    const press = (key: string) => recipe.mousetrap().find((m) => m.bind === key)!.handler();
    press('h');
    click([50, 50]);
    manager.handler.finishLinePoint();
    press('h');
    expect(manager.placingLinePoint.value).toBe(false);
    press('t');
    expect(manager.placingLinePoint.value).toBe(true);
  });

  it('keeps the first point as the tail when a line is started with T', () => {
    const { recipe, click, at } = setup();
    recipe.mousetrap().find((m) => m.bind === 't')!.handler();
    click([50, 50]);
    click([50, 50], [150, 50]);
    expect(at('tail')).toEqual([50, 50]);
    expect(at('head')).toEqual([150, 50]);
  });

  it('deletes the only point when its handle is selected', () => {
    const {
      recipe, manager, track, click,
    } = setup();
    recipe.activate();
    click([50, 50]);
    manager.handler.finishLinePoint();
    manager.handler.selectFeatureHandle(0, 'HeadTails');
    manager.handler.removePoint();
    expect(track.getFeatureGeometry(0, {})).toEqual([]);
    expect(manager.loneLinePoint.value).toBeNull();
  });
});
