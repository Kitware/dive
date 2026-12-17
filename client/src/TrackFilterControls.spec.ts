import { nextTick, ref } from 'vue';
import Track, { Feature } from './track';
import TrackFilterControls from './TrackFilterControls';
import GroupFilterControls from './GroupFilterControls';
import type { MarkChangesPendingFilter } from './BaseFilterControls';
import Group from './Group';
import CameraStore from './CameraStore';
import { AnnotationId } from './BaseAnnotation';
import useSave from '../dive-common/use/useSave';
import { clientSettings } from '../dive-common/store/settings';
import { TypeHierarchyError } from '../dive-common/typeHierarchy';
import { AttributeTrackFilter } from './AttributeTrackFilterControls';

const apiMocks = vi.hoisted(() => ({
  saveConfig: vi.fn(),
  saveDetections: vi.fn(),
  saveAttributes: vi.fn(),
  saveAttributeTrackFilters: vi.fn(),
}));

vi.mock('dive-common/apispec', async (importOriginal) => {
  const actual = await importOriginal<typeof import('dive-common/apispec')>();
  return {
    ...actual,
    useApi: () => apiMocks,
  };
});

const markChangesPending = () => null;

/**
 * Tracks need to be initialized with features
 * in order to broadcast notifications
 */
const features: Feature[] = [
  {
    frame: 0,
    bounds: [1, 2, 3, 4],
    head: [1, 2],
    keyframe: true,
  },
];

function makeCameraStore() {
  const cameraStore = new CameraStore({ markChangesPending });
  const t0 = new Track(0, {
    confidencePairs: [['foo', 0.5], ['bar', 0.4]],
    features,
  });
  const t1 = new Track(2, {
    confidencePairs: [['foo', 0.9], ['baz', 0.2]],
    features,
  });
  const t2 = new Track(200, {
    confidencePairs: [['bar', 1], ['baz', 0.8]],
    features,
  });
  const trackStore = cameraStore.camMap.value.get('singleCam')?.trackStore;
  if (trackStore) {
    trackStore.insert(t0);
    trackStore.insert(t1);
    trackStore.insert(t2);
    trackStore.setEnableSorting();
  }
  return cameraStore;
}

function makeGroupFilterControls(store: CameraStore) {
  const setGroupType = (
    id: AnnotationId,
    newType: string,
    confidenceVal?: number,
    currentType?: string,
  ) => {
    store.setGroupType(id, newType, confidenceVal, currentType);
  };
  const removeTypes = (id: AnnotationId, types: string[]) => store.removeGroupTypes(id, types);
  const remove = (id: AnnotationId) => {
    store.removeGroups(id);
  };
  return new GroupFilterControls({
    sorted: store.sortedGroups,
    remove,
    markChangesPending,
    setGroupType,
    removeTypes,
  });
}

function makeTrackFilterControls(markPending: MarkChangesPendingFilter = markChangesPending) {
  const cameraStore = makeCameraStore();
  const groupFilterControls = makeGroupFilterControls(cameraStore);
  const removeTypes = (id: AnnotationId, types: string[]) => cameraStore.removeTypes(id, types);

  const remove = (id: AnnotationId) => {
    cameraStore.removeTracks(id);
  };

  return new TrackFilterControls({
    sorted: cameraStore.sortedTracks,
    remove,
    markChangesPending: markPending,
    groupFilterControls,
    lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
    getTracks: (track: AnnotationId) => cameraStore.getTrackAll(track),
    renameTrackPair: (id, currentType, newType) => (
      cameraStore.renameTrackPair(id, currentType, newType)
    ),
    removeTypes,
  });
}

function makePairFixture(
  confidencePairs: [string, number][][],
  markPending = vi.fn(),
) {
  const cameraStore = new CameraStore({ markChangesPending: markPending });
  const trackStore = cameraStore.camMap.value.get('singleCam')?.trackStore;
  confidencePairs.forEach((pairs, id) => {
    trackStore?.insert(new Track(id, { confidencePairs: pairs, features }));
  });
  trackStore?.setEnableSorting();
  const groupFilterControls = makeGroupFilterControls(cameraStore);
  const filters = new TrackFilterControls({
    sorted: cameraStore.sortedTracks,
    remove: (id) => cameraStore.removeTracks(id),
    removeMany: (ids) => cameraStore.removeMany(ids),
    markChangesPending: markPending,
    groupFilterControls,
    lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
    getTracks: (id) => cameraStore.getTrackAll(id),
    renameTrackPair: (id, currentType, newType) => (
      cameraStore.renameTrackPair(id, currentType, newType)
    ),
    removeTypes: (id, types) => cameraStore.removeTypes(id, types),
  });
  return { cameraStore, filters, markPending };
}

describe('useAnnotationFilters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMocks.saveConfig.mockResolvedValue(undefined);
    apiMocks.saveDetections.mockResolvedValue(undefined);
    apiMocks.saveAttributes.mockResolvedValue(undefined);
    apiMocks.saveAttributeTrackFilters.mockResolvedValue(undefined);
  });

  afterEach(() => {
    clientSettings.typeSettings.preventCascadeTypes = false;
  });

  it('deletes multicamera groups without mutating a colliding track id', () => {
    const cameraStore = new CameraStore({ markChangesPending });
    cameraStore.removeCamera('singleCam');
    cameraStore.addCamera('left');
    cameraStore.addCamera('right');
    cameraStore.camMap.value.forEach(({ trackStore, groupStore }) => {
      trackStore.insert(new Track(3, {
        confidencePairs: [['track-type', 1]],
        features,
      }), { imported: true });
      groupStore.insert(new Group(3, {
        confidencePairs: [['group-type', 1]],
        members: {},
      }), { imported: true });
      groupStore.setEnableSorting();
    });
    const filters = makeGroupFilterControls(cameraStore);
    filters.checkedTypes.value = ['group-type'];

    filters.removeTypeAnnotations(['group-type']);

    cameraStore.camMap.value.forEach(({ trackStore, groupStore }) => {
      expect(trackStore.get(3).confidencePairs).toEqual([['track-type', 1]]);
      expect(groupStore.getPossible(3)).toBeUndefined();
    });
  });

  it('loads absent and valid hierarchy state without creating a save instruction', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy(undefined);
    expect(tf.hierarchyActive.value).toBe(false);
    expect(tf.invalidHierarchyReason.value).toBeNull();
    expect(tf.consumeLoadWarning()).toBeNull();
    expect(tf.typeHierarchySavePatch()).toEqual({});

    tf.setTypeHierarchy({ shark: 'fish', 'great white shark': 'shark' });
    expect(tf.hierarchyActive.value).toBe(true);
    expect(tf.allTypes.value).toEqual([
      'foo', 'bar', 'baz', 'great white shark', 'shark', 'fish',
    ]);
    expect(tf.checkedTypes.value).toEqual(expect.arrayContaining([
      'great white shark', 'shark', 'fish',
    ]));
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('disables an invalid stored hierarchy and emits its load warning once', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ fish: 'fish' });

    expect(tf.hierarchyActive.value).toBe(false);
    expect(tf.invalidHierarchyReason.value).toBe('self edge "fish -> fish"');
    expect(tf.typeHierarchySavePatch()).toEqual({});
    expect(tf.consumeLoadWarning()).toBe(
      'The saved type hierarchy is invalid: self edge "fish -> fish". '
      + 'Hierarchical type selection is disabled until the configuration is corrected.',
    );
    expect(tf.consumeLoadWarning()).toBeNull();
  });

  it('re-arms hierarchy load warnings and removes stale hierarchy-only choices on reset', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ shark: 'fish' });
    expect(tf.checkedTypes.value).toEqual(expect.arrayContaining(['shark', 'fish']));

    tf.setTypeHierarchy(undefined);
    expect(tf.allTypes.value).toEqual(['foo', 'bar', 'baz']);
    expect(tf.checkedTypes.value).not.toEqual(expect.arrayContaining(['shark', 'fish']));

    tf.setTypeHierarchy({ fish: 'fish' });
    expect(tf.consumeLoadWarning()).not.toBeNull();
  });

  it('queues each dataset load warning once and resets the channel on a new load', () => {
    const tf = makeTrackFilterControls();
    const warning = '2 tracks have divergent per-camera classifications (tracks 2, 5)';
    tf.queueLoadWarning(warning);
    tf.queueLoadWarning(warning);

    expect(tf.consumeLoadWarning()).toBe(warning);
    expect(tf.consumeLoadWarning()).toBeNull();

    tf.setTypeHierarchy(undefined);
    tf.queueLoadWarning(warning);
    expect(tf.consumeLoadWarning()).toBe(warning);
  });

  it('retains a hierarchy save patch until persistence succeeds', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });

    const expected = { typeHierarchy: { foo: 'heading' } };
    expect(tf.typeHierarchySavePatch()).toEqual(expected);
    expect(tf.typeHierarchySavePatch()).toEqual(expected);
    tf.markTypeHierarchyPersisted(expected);
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('keeps a hierarchy edit made while an earlier save was in flight', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });

    const inFlight = tf.typeHierarchySavePatch();
    tf.updateTypeName({ currentType: 'heading', newType: 'later' });
    tf.markTypeHierarchyPersisted(inFlight);

    expect(tf.typeHierarchySavePatch()).toEqual({ typeHierarchy: { foo: 'later' } });
  });

  it('keeps a mid-flight hierarchy edit pending for the next config save', async () => {
    const saveControls = useSave(ref('single-dataset'), ref(false));
    const tf = makeTrackFilterControls(
      saveControls.markChangesPending as MarkChangesPendingFilter,
    );
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });

    let resolveFirstSave = () => {};
    apiMocks.saveConfig
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveFirstSave = resolve;
      }))
      .mockResolvedValue(undefined);
    const firstPatch = tf.typeHierarchySavePatch();
    const firstSave = saveControls.save(firstPatch);

    tf.updateTypeName({ currentType: 'heading', newType: 'later' });
    resolveFirstSave();
    const firstResult = await firstSave;
    if (firstResult.canonicalConfigPersisted) {
      tf.markTypeHierarchyPersisted(firstPatch);
    }

    const secondPatch = { typeHierarchy: { foo: 'later' } };
    expect(tf.typeHierarchySavePatch()).toEqual(secondPatch);
    expect(saveControls.pendingSaveCount.value).toBe(1);
    const hasUnsavedChanges = saveControls.pendingSaveCount.value > 0;
    expect(hasUnsavedChanges).toBe(true);

    const secondResult = await saveControls.save(tf.typeHierarchySavePatch());
    if (secondResult.canonicalConfigPersisted) {
      tf.markTypeHierarchyPersisted(secondPatch);
    }
    expect(apiMocks.saveConfig.mock.calls).toEqual([
      ['single-dataset', firstPatch],
      ['single-dataset', secondPatch],
    ]);
    expect(saveControls.pendingSaveCount.value).toBe(0);
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('does not acknowledge a dirty hierarchy during a detections-only save', async () => {
    const saveControls = useSave(ref('single-dataset'), ref(false));
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });
    const patch = tf.typeHierarchySavePatch();
    saveControls.markChangesPending({
      action: 'upsert',
      track: new Track(99, { confidencePairs: [['foo', 1]], features }),
    });

    const result = await saveControls.save(patch);
    if (result.canonicalConfigPersisted) {
      tf.markTypeHierarchyPersisted(patch);
    }

    expect(result.canonicalConfigPersisted).toBe(false);
    expect(apiMocks.saveConfig).not.toHaveBeenCalled();
    expect(tf.typeHierarchySavePatch()).toEqual(patch);
  });

  it('reports a completed hierarchy write when a parallel detection save fails', async () => {
    const saveControls = useSave(ref('single-dataset'), ref(false));
    const tf = makeTrackFilterControls(
      saveControls.markChangesPending as MarkChangesPendingFilter,
    );
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });
    const patch = tf.typeHierarchySavePatch();
    saveControls.markChangesPending({
      action: 'upsert',
      track: new Track(99, { confidencePairs: [['foo', 1]], features }),
    });
    apiMocks.saveDetections.mockRejectedValueOnce(new Error('detection save failed'));

    const error = await saveControls.save(patch).catch((reason) => reason);
    if (error.canonicalConfigPersisted) {
      tf.markTypeHierarchyPersisted(patch);
    }

    expect(error.canonicalConfigPersisted).toBe(true);
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('retries every multicamera hierarchy target after the parent save fails', async () => {
    const datasetId = 'multicam-dataset';
    const saveControls = useSave(ref(datasetId), ref(false));
    saveControls.removeCamera('singleCam');
    saveControls.addCamera('left');
    saveControls.addCamera('right');
    const tf = makeTrackFilterControls(
      saveControls.markChangesPending as MarkChangesPendingFilter,
    );
    tf.setTypeHierarchy({ foo: 'root' });
    tf.updateTypeName({ currentType: 'root', newType: 'heading' });
    const expected = { typeHierarchy: { foo: 'heading' } };
    expect(saveControls.pendingSaveCount.value).toBe(1);
    let rejectParent = true;
    apiMocks.saveConfig.mockImplementation(async (id: string) => {
      if (id === datasetId && rejectParent) {
        rejectParent = false;
        throw new Error('parent save failed');
      }
    });

    const firstPatch = tf.typeHierarchySavePatch();
    expect(saveControls.pendingSaveCount.value).toBe(1);
    await expect(saveControls.save(firstPatch)).rejects.toThrow('parent save failed');
    expect(tf.typeHierarchySavePatch()).toEqual(expected);

    const retryPatch = tf.typeHierarchySavePatch();
    expect(retryPatch).toEqual(firstPatch);
    expect(saveControls.pendingSaveCount.value).toBe(1);
    await saveControls.save(retryPatch);
    expect(apiMocks.saveConfig.mock.calls).toEqual([
      [`${datasetId}/left`, {}],
      [`${datasetId}/right`, {}],
      [datasetId, expected],
      [datasetId, expected],
    ]);

    tf.markTypeHierarchyPersisted(retryPatch);
    expect(saveControls.pendingSaveCount.value).toBe(0);
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('accepts corrected replacement and clear loads after invalid storage', () => {
    const tf = makeTrackFilterControls();
    tf.setTypeHierarchy({ fish: 'fish' });
    tf.setTypeHierarchy({ shark: 'fish' });
    expect(tf.hierarchyActive.value).toBe(true);
    expect(tf.invalidHierarchyReason.value).toBeNull();
    tf.setTypeHierarchy({});
    expect(tf.hierarchyActive.value).toBe(false);
    expect(tf.typeHierarchySavePatch()).toEqual({});
  });

  it('updateTypeName', async () => {
    const tf = makeTrackFilterControls();
    tf.setConfidenceFilters({ baz: 0.1, bar: 0.2, default: 0.1 });
    tf.updateTypeName({ currentType: 'foo', newType: 'baz' });
    expect(tf.allTypes.value).toEqual(['baz', 'bar']);
    expect(tf.filteredAnnotations.value.filter(({ annotation }) => annotation.getType() === 'baz').length).toBe(2);
    tf.updateTypeName({ currentType: 'baz', newType: 'newtype' });
    await nextTick(); // must wait a tick for confidence to settle when newtype is added.
    expect(tf.allTypes.value).toEqual(['newtype', 'bar']);
    expect(tf.filteredAnnotations.value.length).toBe(3);
    expect(tf.confidenceFilters.value).toEqual({ bar: 0.2, newtype: 0.1, default: 0.1 });
  });

  it('replaces the declared type list on a dataset load', () => {
    const tf = makeTrackFilterControls();
    tf.importTypes(['Sebastes', 'Sebastes melanops'], false);
    tf.checkedTypes.value = ['foo', 'Sebastes', 'Sebastes melanops'];

    // An Overwrite species-list import dropped melanops and declared caurinus.
    tf.setConfiguredTypes(['Sebastes', 'Sebastes caurinus']);

    expect(tf.allTypes.value).toEqual(['foo', 'bar', 'baz', 'Sebastes', 'Sebastes caurinus']);
    expect(tf.checkedTypes.value).toEqual(['foo', 'Sebastes']);

    // A type a track still uses is listed whether or not it is declared.
    tf.setConfiguredTypes([]);
    expect(tf.allTypes.value).toEqual(['foo', 'bar', 'baz']);
  });

  it('deleteType', () => {
    const tf = makeTrackFilterControls();
    tf.setConfidenceFilters({ baz: 0.1, bar: 0.2 });
    tf.deleteType('bar'); // delete type only deletes the defaultType, doesn't touch tracks.
    expect(tf.sorted.value).toHaveLength(3);
    expect(tf.allTypes.value).toEqual(['foo', 'bar', 'baz']);
    expect(tf.confidenceFilters.value).toEqual({ baz: 0.1 });
  });

  it('removes annotations by the complete displayed type name', () => {
    const { cameraStore, filters } = makePairFixture([
      [['bar', 1]],
      [['bar', 0.8], ['baz', 0.7]],
    ]);

    filters.removeTypeAnnotations(['bar']);

    expect(cameraStore.getPossibleTrack(0)).toBeUndefined();
    expect(cameraStore.getTrack(1).confidencePairs).toEqual([['baz', 0.7]]);
  });

  it('selects whole hidden tracks without stripping their other class scores', () => {
    const { cameraStore, filters } = makePairFixture([
      [['fish', 0.9], ['shark', 0.1]],
      [['fish', 0.2], ['shark', 0.1]],
      [['shark', 0.1]],
      [['fish', 0.5]],
    ]);
    filters.setConfidenceFilters({ default: 0.5 });
    filters.updateCheckedTypes(['fish']);
    const ids = filters.annotationIdsBelowThreshold(['fish']);
    expect(ids).toEqual([1]);
    expect(cameraStore.getTrack(1).confidencePairs).toEqual([['fish', 0.2], ['shark', 0.1]]);
    ids.forEach((id) => cameraStore.removeTracks(id));
    expect(cameraStore.getPossibleTrack(1)).toBeUndefined();
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['fish', 0.9], ['shark', 0.1]]);
    expect(cameraStore.getPossibleTrack(2)).toBeDefined();
    expect(cameraStore.getPossibleTrack(3)).toBeDefined();
  });

  it('does not classify a visible track by its low-scoring secondary class', () => {
    const { filters } = makePairFixture([
      [['fish', 0.9], ['shark', 0.1]],
      [['fish', 0.2], ['shark', 0.7]],
      [['fish', 0.2], ['shark', 0.1]],
    ]);
    filters.setConfidenceFilters({ default: 0.5 });
    expect(filters.annotationIdsBelowThreshold(['fish', 'shark'])).toEqual([2]);
    expect(filters.annotationIdsBelowThreshold([])).toEqual([]);
  });

  it('limits below-threshold delete to the active time filter', () => {
    const cameraStore = new CameraStore({ markChangesPending });
    const trackStore = cameraStore.camMap.value.get('singleCam')?.trackStore;
    const lateFeatures: Feature[] = [];
    lateFeatures[10] = { frame: 10, bounds: [0, 0, 1, 1], keyframe: true };
    trackStore?.insert(new Track(0, {
      begin: 0,
      end: 0,
      confidencePairs: [['fish', 0.2]],
      features,
    }));
    trackStore?.insert(new Track(1, {
      begin: 10,
      end: 10,
      confidencePairs: [['fish', 0.2]],
      features: lateFeatures,
    }));
    trackStore?.setEnableSorting();
    const groupFilterControls = makeGroupFilterControls(cameraStore);
    const filters = new TrackFilterControls({
      sorted: cameraStore.sortedTracks,
      remove: (id) => cameraStore.removeTracks(id),
      markChangesPending,
      groupFilterControls,
      lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
      getTracks: (id) => cameraStore.getTrackAll(id),
      renameTrackPair: (id, currentType, newType) => (
        cameraStore.renameTrackPair(id, currentType, newType)
      ),
      removeTypes: (id, types) => cameraStore.removeTypes(id, types),
    });
    filters.setConfidenceFilters({ default: 0.5 });
    filters.setTimeFilters([0, 5]);
    expect(filters.annotationIdsBelowThreshold(['fish'])).toEqual([0]);
    filters.setTimeFilters(null);
    expect(filters.annotationIdsBelowThreshold(['fish'])).toEqual([0, 1]);
  });

  it('limits below-threshold delete to enabled groups', () => {
    const cameraStore = new CameraStore({ markChangesPending });
    const cam = cameraStore.camMap.value.get('singleCam');
    cam?.trackStore.insert(new Track(0, {
      confidencePairs: [['fish', 0.2]],
      features,
    }));
    cam?.trackStore.insert(new Track(1, {
      confidencePairs: [['fish', 0.2]],
      features,
    }));
    cam?.trackStore.setEnableSorting();
    cam?.groupStore.insert(new Group(10, {
      confidencePairs: [['school', 1]],
      members: { 0: { ranges: [[0, 0]] } },
    }), { imported: true });
    cam?.groupStore.insert(new Group(11, {
      confidencePairs: [['pod', 1]],
      members: { 1: { ranges: [[0, 0]] } },
    }), { imported: true });
    cam?.groupStore.setEnableSorting();
    const groupFilterControls = makeGroupFilterControls(cameraStore);
    groupFilterControls.checkedTypes.value = ['school'];
    const filters = new TrackFilterControls({
      sorted: cameraStore.sortedTracks,
      remove: (id) => cameraStore.removeTracks(id),
      markChangesPending,
      groupFilterControls,
      lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
      getTracks: (id) => cameraStore.getTrackAll(id),
      renameTrackPair: (id, currentType, newType) => (
        cameraStore.renameTrackPair(id, currentType, newType)
      ),
      removeTypes: (id, types) => cameraStore.removeTypes(id, types),
    });
    filters.setConfidenceFilters({ default: 0.5 });
    expect(filters.annotationIdsBelowThreshold(['fish'])).toEqual([0]);
  });

  it('limits below-threshold delete with attribute filters', () => {
    const { cameraStore, filters } = makePairFixture([
      [['fish', 0.2]],
      [['fish', 0.2]],
    ]);
    cameraStore.getTrack(0).attributes.quality = 'good';
    cameraStore.getTrack(1).attributes.quality = 'bad';
    filters.setConfidenceFilters({ default: 0.5 });
    filters.loadTrackAttributesFilter([{
      name: 'fish quality',
      type: 'track',
      typeFilter: ['fish'],
      attribute: 'quality',
      filter: { op: '=', val: 'good' },
      enabled: true,
    }]);
    expect(filters.annotationIdsBelowThreshold(['fish'])).toEqual([0]);
  });

  it('returns the caller fallback without recomputing flat pair selection', () => {
    const { cameraStore, filters } = makePairFixture([
      [['root', 0.1], ['leaf', 0.9]],
    ]);
    const track = cameraStore.getTrack(0);
    filters.checkedTypes.value = [];
    filters.setConfidenceFilters({ default: 1 });
    filters.disableAnnotationFilters.value = true;
    expect(filters.displayPairIndex(track, 1)).toBe(1);
    expect(filters.displayPairIndex(track, -1)).toBe(-1);
  });

  it('preserves the complete flat filter matrix', () => {
    const { filters } = makePairFixture([
      [['top', 0.5], ['fallback', 0.8]],
      [],
    ]);
    filters.setConfidenceFilters({ top: 0.5, fallback: 0.8, default: 0.1 });
    filters.checkedTypes.value = ['top', 'fallback'];
    expect(filters.filteredAnnotations.value.map(({ context }) => context.confidencePairIndex))
      .toEqual([0, -1]);

    filters.checkedTypes.value = ['fallback'];
    expect(filters.filteredAnnotations.value.map(({ context }) => context.confidencePairIndex))
      .toEqual([1, -1]);

    const zeroThreshold = makePairFixture([[['zero', 0]]]).filters;
    zeroThreshold.setConfidenceFilters({ default: 0.1, zero: 0 });
    expect(zeroThreshold.filteredAnnotations.value.map(({ context }) => context.confidencePairIndex))
      .toEqual([0]);

    const cascadeFixture = makePairFixture([
      [['top', 0.5], ['fallback', 0.8]],
    ]).filters;
    cascadeFixture.setConfidenceFilters({ top: 0.51, fallback: 0.8, default: 0.1 });
    cascadeFixture.checkedTypes.value = ['top', 'fallback'];
    clientSettings.typeSettings.preventCascadeTypes = true;
    expect(cascadeFixture.filteredAnnotations.value).toHaveLength(0);
    cascadeFixture.setConfidenceFilters({ top: 0.5, fallback: 0.8, default: 0.1 });
    expect(cascadeFixture.filteredAnnotations.value.map(({ context }) => context.confidencePairIndex))
      .toEqual([0]);

    cascadeFixture.disableAnnotationFilters.value = true;
    expect(cascadeFixture.filteredAnnotations.value.map(({ context }) => context.confidencePairIndex))
      .toEqual([0]);
  });

  it('selects deepest qualifying hierarchy pairs for monotone and non-monotone scores', () => {
    const { cameraStore, filters } = makePairFixture([
      [['root', 0.9], ['child', 0.8], ['leaf', 0.7]],
      [['root', 0.2], ['child', 0.9], ['leaf', 0.6]],
    ]);
    filters.setTypeHierarchy({ leaf: 'child', child: 'root' });
    filters.setConfidenceFilters({ default: 0.5 });
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(2);
    expect(filters.displayPairIndex(cameraStore.getTrack(1), 0)).toBe(2);

    filters.setConfidenceFilters({ leaf: 0.7, default: 0.5 });
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(2);
    filters.setConfidenceFilters({ leaf: 0.71, default: 0.5 });
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(1);

    const zeroFixture = makePairFixture([[['root', 0.9], ['leaf', 0]]]);
    zeroFixture.filters.setTypeHierarchy({ leaf: 'root' });
    zeroFixture.filters.setConfidenceFilters({ default: 0.1, leaf: 0 });
    expect(zeroFixture.filters.displayPairIndex(zeroFixture.cameraStore.getTrack(0), 0)).toBe(1);
  });

  it('rolls up unchecked leaves and ignores Prevent Cascade in hierarchy mode', () => {
    const { cameraStore, filters } = makePairFixture([
      [['root', 0.9], ['child', 0.8], ['leaf', 0.7]],
    ]);
    filters.setTypeHierarchy({ leaf: 'child', child: 'root' });
    filters.checkedTypes.value = ['root', 'child'];
    clientSettings.typeSettings.preventCascadeTypes = false;
    const withoutPrevent = filters.displayPairIndex(cameraStore.getTrack(0), 0);
    clientSettings.typeSettings.preventCascadeTypes = true;
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(withoutPrevent);
    expect(withoutPrevent).toBe(1);
  });

  it('does not synthesize an unstored parent when the stored child cannot qualify', () => {
    const { cameraStore, filters } = makePairFixture([[['leaf', 0.8]]]);
    filters.setTypeHierarchy({ leaf: 'root' });

    filters.updateCheckedTypes(['root']);
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(-1);
    expect(filters.filteredAnnotations.value).toEqual([]);

    filters.updateCheckedTypes(['root', 'leaf']);
    filters.setConfidenceFilters({ leaf: 0.9, default: 0.1 });
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(-1);
    expect(filters.filteredAnnotations.value).toEqual([]);
  });

  it('keeps empty flat-mode annotations when Prevent Cascade is enabled', () => {
    const { filters } = makePairFixture([[]]);
    clientSettings.typeSettings.preventCascadeTypes = true;

    expect(filters.filteredAnnotations.value.map(({ annotation, context }) => ({
      id: annotation.id,
      confidencePairIndex: context.confidencePairIndex,
    }))).toEqual([{ id: 0, confidencePairIndex: -1 }]);
  });

  it.each(['track', 'detection'] as const)(
    'applies %s attribute type filters to the resolved hierarchy display type',
    (type) => {
      const { cameraStore, filters } = makePairFixture([
        [['root', 0.9], ['leaf', 0.8]],
      ]);
      const track = cameraStore.getTrack(0);
      if (type === 'track') {
        track.attributes.quality = 'bad';
      } else {
        track.features[0].attributes = { quality: 'bad' };
      }
      const attributeFilter: AttributeTrackFilter = {
        name: `${type} quality`,
        type,
        typeFilter: ['leaf'],
        attribute: 'quality',
        filter: { op: '=', val: 'good' },
        enabled: true,
      };
      filters.setTypeHierarchy({ leaf: 'root' });
      filters.setConfidenceFilters({ default: 0.5 });
      filters.loadTrackAttributesFilter([attributeFilter]);

      // The leaf is selected despite root's greater score, so the failing
      // leaf-only attribute filter applies and excludes the track.
      expect(filters.filteredAnnotations.value).toEqual([]);

      // Hiding leaf changes the resolved display type to root. The leaf-only
      // filter is skipped for both track- and detection-scoped attributes.
      filters.checkedTypes.value = ['root'];
      expect(filters.filteredAnnotations.value.map(({ annotation }) => annotation.id)).toEqual([0]);
    },
  );

  it('applies each track attribute filter independently on a flat dataset', () => {
    const { cameraStore, filters } = makePairFixture([[['fish', 0.9]]]);
    const track = cameraStore.getTrack(0);
    track.attributes.quality = 'bad';
    filters.loadTrackAttributesFilter([
      {
        name: 'other-type quality',
        type: 'track',
        typeFilter: ['bird'],
        attribute: 'quality',
        filter: { op: '=', val: 'good' },
        enabled: true,
      },
      {
        name: 'fish quality',
        type: 'track',
        typeFilter: ['fish'],
        attribute: 'quality',
        filter: { op: '=', val: 'good' },
        enabled: true,
      },
    ]);

    // The non-matching first filter is skipped rather than passing the whole track,
    // so the matching second filter still excludes it.
    expect(filters.filteredAnnotations.value).toEqual([]);
  });

  it('skips a non-matching detection attribute type filter on a flat dataset', () => {
    const { cameraStore, filters } = makePairFixture([[['fish', 0.9]]]);
    const track = cameraStore.getTrack(0);
    track.features[0].attributes = { quality: 'bad' };
    filters.loadTrackAttributesFilter([{
      name: 'other-type quality',
      type: 'detection',
      typeFilter: ['bird'],
      attribute: 'quality',
      filter: { op: '=', val: 'good' },
      enabled: true,
    }]);

    expect(filters.filteredAnnotations.value.map(({ annotation }) => annotation.id)).toEqual([0]);
  });

  it('uses the first configured camera for multicamera attribute filters', () => {
    const cameraStore = new CameraStore({ markChangesPending });
    cameraStore.removeCamera('singleCam');
    cameraStore.addCamera('left');
    cameraStore.addCamera('right');
    cameraStore.camMap.value.get('left')?.trackStore.insert(new Track(8, {
      confidencePairs: [['fish', 1]],
      attributes: { quality: 'good' },
      features,
    }), { imported: true });
    cameraStore.camMap.value.get('right')?.trackStore.insert(new Track(8, {
      confidencePairs: [['fish', 1]],
      attributes: { quality: 'bad' },
      features,
    }), { imported: true });
    cameraStore.camMap.value.forEach(({ trackStore }) => trackStore.setEnableSorting());
    const groupFilters = makeGroupFilterControls(cameraStore);
    const filters = new TrackFilterControls({
      sorted: cameraStore.sortedTracks,
      remove: (id) => cameraStore.removeTracks(id),
      markChangesPending,
      groupFilterControls: groupFilters,
      lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
      getTracks: (id) => cameraStore.getTrackAll(id),
      renameTrackPair: (id, currentType, newType) => (
        cameraStore.renameTrackPair(id, currentType, newType)
      ),
      removeTypes: (id, types) => cameraStore.removeTypes(id, types),
    });
    filters.loadTrackAttributesFilter([{
      name: 'quality',
      type: 'track',
      typeFilter: ['fish'],
      attribute: 'quality',
      filter: { op: '=', val: 'good' },
      enabled: true,
    }]);

    expect(filters.filteredAnnotations.value.map(({ annotation }) => annotation.id)).toEqual([8]);
  });

  it('uses pair zero for the active-hierarchy disabled-filter bypass', () => {
    const { cameraStore, filters } = makePairFixture([[['root', 0.1], ['leaf', 0.9]]]);
    filters.setTypeHierarchy({ leaf: 'root' });
    filters.checkedTypes.value = [];
    filters.disableAnnotationFilters.value = true;
    expect(filters.displayPairIndex(cameraStore.getTrack(0), -1)).toBe(0);
  });

  it('excludes empty and entirely non-passing hierarchy vectors without inventing a pair', () => {
    const { cameraStore, filters } = makePairFixture([[], [['root', 0.1]]]);
    filters.setTypeHierarchy({ leaf: 'root' });
    filters.setConfidenceFilters({ default: 0.5 });
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(-1);
    expect(filters.displayPairIndex(cameraStore.getTrack(1), 0)).toBe(-1);
    expect(filters.filteredAnnotations.value).toEqual([]);

    filters.disableAnnotationFilters.value = true;
    expect(filters.displayPairIndex(cameraStore.getTrack(0), 0)).toBe(-1);
    expect(filters.filteredAnnotations.value.map(({ annotation, context }) => ({
      id: annotation.id,
      confidencePairIndex: context.confidencePairIndex,
    }))).toEqual([{ id: 1, confidencePairIndex: 0 }]);
  });

  it('compiles only when hierarchy content changes', () => {
    const { filters } = makePairFixture([[['root', 1]]]);
    filters.setTypeHierarchy({ leaf: 'root' });
    const firstIndex = filters.hierarchyIndex.value;
    filters.setConfidenceFilters({ default: 0.9 });
    filters.checkedTypes.value = ['root'];
    expect(filters.hierarchyIndex.value).toBe(firstIndex);
    filters.setTypeHierarchy({ leaf: 'root' });
    expect(filters.hierarchyIndex.value).toBe(firstIndex);
    filters.setTypeHierarchy({ leaf: 'root', fin: 'root' });
    expect(filters.hierarchyIndex.value).not.toBe(firstIndex);
  });

  it('keeps hierarchy-only members out of configured style persistence', () => {
    const { filters } = makePairFixture([[['leaf', 1]]]);
    filters.importTypes(['configured'], false);
    filters.setTypeHierarchy({ leaf: 'heading' });
    expect(filters.allTypes.value).toEqual(['leaf', 'configured', 'heading']);
    expect(filters.usedPlusConfiguredTypes.value).toEqual(['leaf', 'configured']);
    expect(filters.checkedTypes.value).toEqual(expect.arrayContaining(['heading']));
    filters.setTypeHierarchy(undefined);
    expect(filters.allTypes.value).toEqual(['leaf', 'configured']);
    expect(filters.checkedTypes.value).not.toContain('heading');
  });

  it('does not recheck an unchecked hierarchy member when style promotion configures it', () => {
    const { filters } = makePairFixture([[['leaf', 1]]]);
    filters.setTypeHierarchy({ leaf: 'heading' });
    filters.updateCheckedTypes(['leaf']);
    filters.importTypes(['heading'], false);
    expect(filters.configuredTypes.value).toContain('heading');
    expect(filters.checkedTypes.value).toEqual(['leaf']);
  });

  it('preserves an unchecked used type when hierarchy loading makes it a member', () => {
    const { filters } = makePairFixture([[['leaf', 1]]]);
    filters.updateCheckedTypes([]);
    filters.setTypeHierarchy({ leaf: 'heading' });
    expect(filters.checkedTypes.value).toEqual(['heading']);
  });

  it('keeps generic group type imports checkbox-neutral', () => {
    const cameraStore = makeCameraStore();
    const groupFilters = makeGroupFilterControls(cameraStore);
    groupFilters.updateCheckedTypes([]);
    groupFilters.importTypes(['unused group'], false);
    expect(groupFilters.allTypes.value).toContain('unused group');
    expect(groupFilters.checkedTypes.value).toEqual([]);
  });

  it('retains renamed configured track types without changing group rename behavior', () => {
    const { filters } = makePairFixture([[['used', 0.8]]]);
    filters.importTypes(['unused'], false);
    filters.updateTypeName({ currentType: 'unused', newType: 'renamed' });
    expect(filters.configuredTypes.value).not.toContain('unused');
    expect(filters.configuredTypes.value).toContain('renamed');

    const cameraStore = makeCameraStore();
    const groupFilters = makeGroupFilterControls(cameraStore);
    groupFilters.importTypes(['unused group'], false);
    groupFilters.updateTypeName({ currentType: 'unused group', newType: 'renamed group' });
    expect(groupFilters.configuredTypes.value).not.toContain('unused group');
    expect(groupFilters.configuredTypes.value).not.toContain('renamed group');
  });

  it('creates the first parent edge without changing stored pairs', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 0.8], ['root', 0.4]],
    ], markPending);
    markPending.mockClear();

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: 'root',
    });

    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['leaf', 0.8], ['root', 0.4],
    ]);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { leaf: 'root' } });
    expect(markPending).toHaveBeenCalledTimes(1);
    expect(markPending).toHaveBeenCalledWith({ action: 'meta' });
  });

  it('reparents a used type without changing stored pairs and can detach the final edge', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 0.8], ['root', 0.4], ['animal', 0.2]],
    ], markPending);
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: 'animal',
    });
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'animal' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['leaf', 0.8], ['root', 0.4], ['animal', 0.2],
    ]);

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: undefined,
    });
    expect(filters.typeHierarchy.value).toBeUndefined();
    expect(filters.hierarchyActive.value).toBe(false);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: null });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['leaf', 0.8], ['root', 0.4], ['animal', 0.2],
    ]);
    expect(markPending).toHaveBeenCalledTimes(2);
  });

  it('keeps a hierarchy-only leaf when detaching its final parent edge', () => {
    const { filters } = makePairFixture([[['used', 1]]]);
    filters.setTypeHierarchy({ leaf: 'root' });

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: undefined,
    });

    expect(filters.typeHierarchy.value).toBeUndefined();
    expect(filters.configuredTypes.value).toContain('leaf');
    expect(filters.configuredTypes.value).toContain('root');
    expect(filters.allTypes.value).toContain('leaf');
    expect(filters.allTypes.value).toContain('root');
  });

  it('renames and reparents through one validated update', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 0.8], ['root', 0.4], ['animal', 0.2]],
    ], markPending);
    filters.importTypes(['leaf'], false);
    filters.setConfidenceFilters({ leaf: 0.5, default: 0.1 });
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'fin',
      parent: 'animal',
    });

    expect(filters.typeHierarchy.value).toEqual({ fin: 'animal' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['fin', 0.8], ['root', 0.4], ['animal', 0.2],
    ]);
    expect(filters.configuredTypes.value).toEqual(['fin']);
    expect(filters.confidenceFilters.value).toEqual({ fin: 0.5, default: 0.1 });
    expect(filters.checkedTypes.value).toContain('fin');
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { fin: 'animal' } });
    expect(markPending.mock.calls.filter(([data]) => data?.action === 'meta')).toHaveLength(1);
  });

  it('validates only the final map when a parent edit resolves a rename conflict', () => {
    const { filters } = makePairFixture([
      [['cod', 0.8], ['bird', 0.2]],
      [['haddock', 0.7]],
    ]);
    filters.setTypeHierarchy({
      cod: 'fish',
      haddock: 'animal',
      sole: 'cod',
    });

    filters.updateTypeDefinition({
      currentType: 'cod',
      newType: 'haddock',
      parent: 'bird',
    });

    expect(filters.typeHierarchy.value).toEqual({
      haddock: 'bird',
      sole: 'haddock',
    });
  });

  it('does nothing when the name and parent are unchanged', () => {
    const markPending = vi.fn();
    const { filters } = makePairFixture([[['leaf', 1], ['root', 0.8]]], markPending);
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: 'root',
    });

    expect(filters.typeHierarchySavePatch()).toEqual({});
    expect(markPending).not.toHaveBeenCalled();
  });

  it('repairs invalid stored hierarchy by assigning an available parent', () => {
    const markPending = vi.fn();
    const { filters } = makePairFixture([[['leaf', 1], ['root', 0.8]]], markPending);
    filters.setTypeHierarchy({ leaf: 'leaf' });
    expect(filters.invalidHierarchyReason.value).not.toBeNull();
    markPending.mockClear();

    filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'leaf',
      parent: 'root',
    });

    expect(filters.invalidHierarchyReason.value).toBeNull();
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { leaf: 'root' } });
    expect(markPending).toHaveBeenCalledTimes(1);
  });

  it('renames assigned group pairs across camera replicas without collapsing the vector', () => {
    const cameraStore = new CameraStore({ markChangesPending });
    cameraStore.removeCamera('singleCam');
    cameraStore.addCamera('left');
    cameraStore.addCamera('right');
    cameraStore.camMap.value.forEach(({ groupStore }) => {
      groupStore.insert(new Group(7, {
        confidencePairs: [['school', 0.7], ['other', 0.4]],
        members: {},
      }), { imported: true });
      groupStore.setEnableSorting();
    });
    const groupFilters = makeGroupFilterControls(cameraStore);

    groupFilters.updateTypeName({ currentType: 'school', newType: 'shoal' });

    cameraStore.camMap.value.forEach(({ groupStore }) => {
      expect(groupStore.get(7).confidencePairs).toEqual([
        ['shoal', 0.7], ['other', 0.4],
      ]);
    });
  });

  it('renames a flat confidence-1 pair without collapsing the vector', () => {
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 1], ['other', 0.4]],
    ]);
    filters.updateTypeName({ currentType: 'leaf', newType: 'fin' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['fin', 1], ['other', 0.4],
    ]);
  });

  it('rewrites hierarchy, annotations, configured types, filters, and checks on rename', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([[['leaf', 0.8], ['root', 0.7]]], markPending);
    filters.importTypes(['leaf'], false);
    filters.setConfidenceFilters({ leaf: 0.4, default: 0.1 });
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();
    filters.updateTypeName({ currentType: 'leaf', newType: 'fin' });
    expect(filters.typeHierarchy.value).toEqual({ fin: 'root' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['fin', 0.8], ['root', 0.7]]);
    expect(filters.configuredTypes.value).toEqual(['fin']);
    expect(filters.confidenceFilters.value).toEqual({ fin: 0.4, default: 0.1 });
    expect(filters.checkedTypes.value).toContain('fin');
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { fin: 'root' } });
  });

  it('preserves an existing destination parent during a rename-only merge', () => {
    const { filters } = makePairFixture([
      [['heading', 0.8]],
      [['animal', 0.7]],
    ]);
    filters.setTypeHierarchy({ leaf: 'heading', animal: 'root' });

    filters.updateTypeName({ currentType: 'heading', newType: 'animal' });

    expect(filters.typeHierarchy.value).toEqual({ animal: 'root', leaf: 'animal' });
  });

  it('preserves the landed conflicting-parent rejection for rename-only callers', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['cod', 0.8]],
      [['haddock', 0.7]],
    ], markPending);
    filters.setTypeHierarchy({ cod: 'fish', haddock: 'animal' });
    markPending.mockClear();

    expect(() => filters.updateTypeName({ currentType: 'cod', newType: 'haddock' }))
      .toThrow('conflicting parents for "haddock"');
    expect(filters.typeHierarchy.value).toEqual({ cod: 'fish', haddock: 'animal' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['cod', 0.8]]);
    expect(cameraStore.getTrack(1).confidencePairs).toEqual([['haddock', 0.7]]);
    expect(markPending).not.toHaveBeenCalled();
  });

  it('does not configure a hierarchy-only heading during a name-only rename', () => {
    const { filters } = makePairFixture([[['leaf', 1]]]);
    filters.setTypeHierarchy({ leaf: 'heading' });
    filters.updateTypeName({ currentType: 'heading', newType: 'renamed heading' });
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'renamed heading' });
    expect(filters.allTypes.value).toEqual(['leaf', 'renamed heading']);
    expect(filters.usedPlusConfiguredTypes.value).toEqual(['leaf']);
  });

  it('renames without collapsing, reordering, or rescoring a confidence-1 vector', () => {
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 1], ['root', 0.8], ['other', 0.2]],
    ]);
    filters.setTypeHierarchy({ leaf: 'root' });
    filters.updateTypeName({ currentType: 'leaf', newType: 'fin' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([
      ['fin', 1], ['root', 0.8], ['other', 0.2],
    ]);
  });

  it('renames from the canonical vector and synchronizes every camera', () => {
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 1], ['root', 0.8]],
    ]);
    cameraStore.addCamera('right');
    cameraStore.camMap.value.get('right')?.trackStore.insert(new Track(0, {
      confidencePairs: [['other', 0.6], ['leaf', 0.4]],
      features,
    }));
    filters.setTypeHierarchy({ leaf: 'root' });
    filters.updateTypeName({ currentType: 'leaf', newType: 'fin' });
    expect(cameraStore.getTrack(0, 'singleCam').confidencePairs).toEqual([
      ['fin', 1], ['root', 0.8],
    ]);
    expect(cameraStore.getTrack(0, 'right').confidencePairs).toEqual([
      ['fin', 1], ['root', 0.8],
    ]);
    expect(cameraStore.getTrack(0, 'singleCam').confidencePairs)
      .not.toBe(cameraStore.getTrack(0, 'right').confidencePairs);
  });

  it('rejects invalid hierarchy renames before any mutation or pending event', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([[['leaf', 0.8]]], markPending);
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();
    expect(() => filters.updateTypeName({ currentType: 'leaf', newType: 'root' }))
      .toThrow(TypeHierarchyError);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['leaf', 0.8]]);
    expect(markPending).not.toHaveBeenCalled();
  });

  it('rejects an invalid combined rename and parent before changing any state', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([[['leaf', 0.8]]], markPending);
    filters.importTypes(['leaf'], false);
    filters.setConfidenceFilters({ leaf: 0.4, default: 0.1 });
    filters.setTypeHierarchy({ leaf: 'root', child: 'leaf' });
    const checkedBefore = [...filters.checkedTypes.value];
    markPending.mockClear();

    expect(() => filters.updateTypeDefinition({
      currentType: 'leaf',
      newType: 'fin',
      parent: 'child',
    })).toThrow(TypeHierarchyError);

    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['leaf', 0.8]]);
    expect(filters.typeHierarchy.value).toEqual({ child: 'leaf', leaf: 'root' });
    expect(filters.configuredTypes.value).toEqual(['leaf']);
    expect(filters.confidenceFilters.value).toEqual({ leaf: 0.4, default: 0.1 });
    expect(filters.checkedTypes.value).toEqual(checkedBefore);
    expect(filters.typeHierarchySavePatch()).toEqual({});
    expect(markPending).not.toHaveBeenCalled();
  });

  it('preflights all type-definition restrictions without changing state', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 0.8], ['fin', 0.7]],
    ], markPending);
    filters.setTypeHierarchy({ leaf: 'root', child: 'leaf' });
    markPending.mockClear();

    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'leaf', parent: 'child',
    })).toEqual({
      field: 'parent', reason: 'cycle child -> leaf -> child',
    });
    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'fin', parent: 'root',
    })).toEqual({
      field: 'name', reason: 'track 0 already contains both "leaf" and "fin"',
    });
    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'renamed', parent: 'missing',
    })).toEqual({
      field: 'parent', reason: 'parent "missing" is not an existing type',
    });
    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'renamed', parent: 'leaf',
    })).toEqual({
      field: 'parent',
      reason: 'the original type "leaf" cannot be its renamed type\'s parent',
    });
    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'root', parent: 'root',
    })).toEqual({
      field: 'name', reason: 'self edge "root -> root"',
    });
    expect(filters.validateTypeDefinition({
      currentType: 'leaf', newType: 'leaf', parent: 'root',
    })).toBeUndefined();

    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['leaf', 0.8], ['fin', 0.7]]);
    expect(filters.typeHierarchy.value).toEqual({ child: 'leaf', leaf: 'root' });
    expect(filters.typeHierarchySavePatch()).toEqual({});
    expect(markPending).not.toHaveBeenCalled();
  });

  it('rejects a rename when one track already has both names', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 0.8], ['fin', 0.7]],
    ], markPending);
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();
    expect(() => filters.updateTypeName({ currentType: 'leaf', newType: 'fin' }))
      .toThrow('track 0 already contains both "leaf" and "fin"');
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['leaf', 0.8], ['fin', 0.7]]);
    expect(markPending).not.toHaveBeenCalled();
  });

  it('rejects a collision in another camera before changing any stored vector', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['leaf', 1], ['root', 0.8]],
    ], markPending);
    cameraStore.addCamera('right');
    cameraStore.camMap.value.get('right')?.trackStore.insert(new Track(0, {
      confidencePairs: [['leaf', 0.6], ['fin', 0.5]],
      features,
    }));
    filters.setTypeHierarchy({ leaf: 'root' });
    markPending.mockClear();

    expect(() => filters.updateTypeName({ currentType: 'leaf', newType: 'fin' }))
      .toThrow('track 0 already contains both "leaf" and "fin"');
    expect(cameraStore.getTrack(0, 'singleCam').confidencePairs).toEqual([
      ['leaf', 1], ['root', 0.8],
    ]);
    expect(cameraStore.getTrack(0, 'right').confidencePairs).toEqual([
      ['leaf', 0.6], ['fin', 0.5],
    ]);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(markPending).not.toHaveBeenCalled();
  });

  it('deletes an unused parent, promotes its child, and clears type settings', () => {
    const markPending = vi.fn();
    const { filters } = makePairFixture([[['used', 1]]], markPending);
    filters.importTypes(['parent'], false);
    filters.setConfidenceFilters({ parent: 0.4, default: 0.1 });
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    markPending.mockClear();

    expect(filters.deleteType('parent')).toBe(true);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { leaf: 'root' } });
    expect(filters.configuredTypes.value).not.toContain('parent');
    expect(filters.confidenceFilters.value).not.toHaveProperty('parent');
    expect(filters.checkedTypes.value).not.toContain('parent');
    expect(markPending).toHaveBeenCalledTimes(1);
  });

  it('allows a used descendant when deleting its unused parent', () => {
    const { cameraStore, filters } = makePairFixture([[['leaf', 1]]]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });

    expect(filters.deleteType('parent')).toBe(true);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['leaf', 1]]);
  });

  it('keeps a hierarchy-only child when deleting its top-level parent', () => {
    const { filters } = makePairFixture([[['used', 1]]]);
    filters.setTypeHierarchy({ leaf: 'root' });

    expect(filters.deleteType('root')).toBe(true);
    expect(filters.typeHierarchy.value).toBeUndefined();
    expect(filters.configuredTypes.value).toContain('leaf');
    expect(filters.allTypes.value).toContain('leaf');
    expect(filters.allTypes.value).not.toContain('root');
  });

  it('keeps flat deletion behavior for a configured type outside the hierarchy', () => {
    const markPending = vi.fn();
    const { filters } = makePairFixture([[['leaf', 1]]], markPending);
    filters.setTypeHierarchy({ leaf: 'root' });
    filters.importTypes(['configured'], false);
    markPending.mockClear();

    expect(filters.deleteType('configured')).toBe(true);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(filters.typeHierarchySavePatch()).toEqual({});
    expect(filters.configuredTypes.value).not.toContain('configured');
    expect(markPending).toHaveBeenCalledTimes(1);
  });

  it('blocks deleting a type that a divergent camera still uses', () => {
    const markPending = vi.fn();
    const { cameraStore, filters } = makePairFixture([
      [['fish', 0.9], ['tuna', 0.7]],
    ], markPending);
    cameraStore.addCamera('right');
    cameraStore.camMap.value.get('right')?.trackStore.insert(new Track(0, {
      confidencePairs: [['shark', 1]],
      features,
    }));
    filters.importTypes(['shark'], false);
    filters.setConfidenceFilters({ shark: 0.4, default: 0.1 });
    filters.setTypeHierarchy({ shark: 'fish' });
    markPending.mockClear();

    expect(filters.usedTypes.value).toEqual(['fish', 'tuna']);
    expect(filters.typeInUseOnAnyCamera('shark')).toBe(true);
    expect(filters.deleteType('shark')).toBe(false);
    expect(filters.typeHierarchy.value).toEqual({ shark: 'fish' });
    expect(filters.configuredTypes.value).toContain('shark');
    expect(filters.confidenceFilters.value).toHaveProperty('shark', 0.4);
    expect(markPending).not.toHaveBeenCalled();
  });

  it('deletes the final edge and restores flat behavior', () => {
    const { filters } = makePairFixture([[['used', 1]]]);
    filters.setTypeHierarchy({ leaf: 'root' });
    expect(filters.deleteType('leaf')).toBe(true);
    expect(filters.hierarchyActive.value).toBe(false);
    expect(filters.typeHierarchy.value).toBeUndefined();
    expect(filters.configuredTypes.value).toContain('root');
    expect(filters.allTypes.value).toContain('root');
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: null });
  });
});

describe('category definition imports', () => {
  it('merges types and hierarchy and marks metadata for persistence', () => {
    const pending = vi.fn();
    const filters = makeTrackFilterControls(pending);
    filters.importTypes(['existing'], false);
    filters.setTypeHierarchy({ fish: 'animal' });
    filters.importCategoryDefinitions(['shark'], { shark: 'fish' });
    expect(filters.configuredTypes.value).toEqual(['existing', 'shark']);
    expect(filters.allTypes.value).toEqual(expect.arrayContaining(['animal', 'fish', 'shark']));
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { fish: 'animal', shark: 'fish' } });
    expect(pending).toHaveBeenCalledWith({ action: 'meta' });
    filters.importCategoryDefinitions(['other']);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { fish: 'animal', shark: 'fish' } });
  });

  it.each<Record<string, string>>([{ fish: 'other' }, { animal: 'fish' }])('rejects conflicts atomically: %j', (hierarchy) => {
    const pending = vi.fn();
    const filters = makeTrackFilterControls(pending);
    filters.setTypeHierarchy({ fish: 'animal' });
    expect(() => filters.importCategoryDefinitions(['new'], hierarchy)).toThrow(TypeHierarchyError);
    expect(filters.configuredTypes.value).not.toContain('new');
    expect(filters.typeHierarchy.value).toEqual({ fish: 'animal' });
    expect(filters.typeHierarchySavePatch()).toEqual({});
    expect(pending).not.toHaveBeenCalled();
  });

  it('does not modify annotations when adding hierarchy relationships', () => {
    const { filters, cameraStore } = makePairFixture([[['fish', 0.8], ['animal', 0.3]]]);
    const before = cameraStore.sortedTracks.value.map((track) => track.confidencePairs);
    filters.importCategoryDefinitions(['fish'], { fish: 'animal' });
    expect(cameraStore.sortedTracks.value.map((track) => track.confidencePairs)).toEqual(before);
  });
});

describe('WoRMS import provenance', () => {
  const sources = { 3: { aphiaId: 3, scientificName: 'salmon', rank: 'Species' } };
  it('stages provenance with types and preserves imports made while saving', () => {
    const filters = makeTrackFilterControls();
    filters.setTaxonomySources({ 2: { aphiaId: 2, scientificName: 'fish', rank: 'Class' } });
    filters.importCategoryDefinitions(['salmon'], { salmon: 'fish' }, sources);
    const patch = filters.taxonomySavePatch();
    expect(patch.taxonomySources).toEqual({ ...filters.taxonomySources.value });
    expect(Object.keys(patch.taxonomySources!)).toEqual(['2', '3']);
    filters.importCategoryDefinitions(['shark'], undefined, { 4: { aphiaId: 4, scientificName: 'shark', rank: 'Species' } });
    filters.markTaxonomyPersisted(patch);
    expect(filters.taxonomySavePatch().taxonomySources?.['4']).toBeDefined();
    filters.markTaxonomyPersisted(filters.taxonomySavePatch());
    expect(filters.taxonomySavePatch()).toEqual({});
  });

  it('saves provenance once on the multicamera parent with the imported hierarchy', async () => {
    apiMocks.saveConfig.mockReset().mockResolvedValue(undefined);
    const saveControls = useSave(ref('multi'), ref(false));
    saveControls.removeCamera('singleCam');
    saveControls.addCamera('left');
    saveControls.addCamera('right');
    const filters = makeTrackFilterControls(saveControls.markChangesPending as MarkChangesPendingFilter);
    filters.importCategoryDefinitions(['salmon'], { salmon: 'fish' }, sources);
    const patch = { ...filters.typeHierarchySavePatch(), ...filters.taxonomySavePatch() };
    const saved = await saveControls.save(patch);
    expect(saved.canonicalConfigPersisted).toBe(true);
    expect(apiMocks.saveConfig.mock.calls).toEqual([
      ['multi/left', {}], ['multi/right', {}], ['multi', patch],
    ]);
  });

  it('does not apply provenance when hierarchy validation fails', () => {
    const filters = makeTrackFilterControls();
    filters.setTypeHierarchy({ salmon: 'other' });
    expect(() => filters.importCategoryDefinitions(['salmon'], { salmon: 'fish' }, sources)).toThrow();
    expect(filters.taxonomySources.value).toEqual({});
    expect(filters.taxonomySavePatch()).toEqual({});
  });
});

describe('type management deletion', () => {
  it('transfers hidden tracks to unknown while keeping other labels and promoting children', () => {
    const { filters, cameraStore, markPending } = makePairFixture([
      [['parent', 0.8], ['unknown', 0.9], ['other', 0.4]],
      [['child', 1]],
    ]);
    filters.setTypeHierarchy({ parent: 'root', child: 'parent' });
    filters.importTypes(['parent']);
    filters.checkedTypes.value = [];
    filters.setTimeFilters([100, 200]);
    expect(filters.typeTrackIds().get('parent')?.size).toBe(1);
    expect(filters.deleteTypeWithTracks('parent', 'unknown')).toBe(true);
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['unknown', 0.9], ['other', 0.4]]);
    expect(cameraStore.getTrack(1).confidencePairs).toEqual([['child', 1]]);
    expect(filters.typeHierarchy.value).toEqual({ child: 'root' });
    expect(filters.allTypes.value).not.toContain('parent');
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { child: 'root' } });
    expect(markPending).toHaveBeenCalled();
  });

  it('rechecks unused labels before deleting any definitions or touching tracks', () => {
    const { filters, cameraStore } = makePairFixture([[['used', 1]]]);
    filters.importTypes(['typo']);
    expect(filters.deleteTypesWithTracks(['typo', 'used'], 'unused')).toBe(false);
    expect(filters.configuredTypes.value).toContain('typo');
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['used', 1]]);
  });

  it('deletes every track of the types in one bulk removal', () => {
    const { filters, cameraStore } = makePairFixture([[['a', 1]], [['b', 1]], [['keep', 1]]]);
    const removeMany = vi.spyOn(cameraStore, 'removeMany');
    expect(filters.deleteTypesWithTracks(['a', 'b'], 'delete')).toBe(true);
    expect(removeMany.mock.calls).toEqual([[[0, 1]]]);
    expect(cameraStore.camMap.value.get('singleCam')!.trackStore.annotationIds.value).toEqual([2]);
  });

  it('transfers several types per camera and promotes children past every removed ancestor', () => {
    const { filters, cameraStore } = makePairFixture([[['parent', 0.8], ['child', 0.9], ['keep', 0.4]]]);
    filters.setTypeHierarchy({ parent: 'root', child: 'parent', leaf: 'child' });
    cameraStore.addCamera('right');
    const right = cameraStore.camMap.value.get('right')!.trackStore;
    right.insert(new Track(0, { confidencePairs: [['child', 0.7], ['unknown', 0.95]], features }));
    right.setEnableSorting();
    expect(filters.deleteTypesWithTracks(['parent', 'child'], 'unknown')).toBe(true);
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['unknown', 0.9], ['keep', 0.4]]);
    expect(right.get(0).confidencePairs).toEqual([['unknown', 0.95]]);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: { leaf: 'root' } });
  });

  it('counts secondary-camera labels and preserves each camera vector on transfer', () => {
    const { filters, cameraStore } = makePairFixture([[['other', 1]]]);
    cameraStore.addCamera('right');
    const store = cameraStore.camMap.value.get('right')!.trackStore;
    store.insert(new Track(0, { confidencePairs: [['fish', 0.7]], features }));
    store.setEnableSorting();
    expect(filters.typeTrackIds().get('fish')?.size).toBe(1);
    expect(filters.deleteTypeWithTracks('fish', 'unknown')).toBe(true);
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['other', 1]]);
    expect(store.get(0).confidencePairs).toEqual([['unknown', 0.7]]);
    expect(filters.typeTrackIds().has('fish')).toBe(false);
  });

  it('deletes whole matching tracks across cameras but keeps descendant-only tracks', () => {
    const { filters, cameraStore } = makePairFixture([
      [['parent', 0.2], ['other', 1]], [['child', 1]],
    ]);
    cameraStore.addCamera('right');
    const store = cameraStore.camMap.value.get('right')!.trackStore;
    store.insert(new Track(0, { confidencePairs: [['other', 1]], features }));
    store.setEnableSorting();
    filters.setTypeHierarchy({ child: 'parent' });
    filters.checkedTypes.value = [];
    expect(filters.deleteTypeWithTracks('parent', 'delete')).toBe(true);
    expect(cameraStore.getTrackAll(0)).toEqual([]);
    expect(cameraStore.getTrackAll(1)).toHaveLength(1);
    expect(filters.allTypes.value).toContain('child');
    expect(filters.allTypes.value).not.toContain('parent');
  });

  it('does not allow transferring unknown to itself', () => {
    const { filters, cameraStore } = makePairFixture([[['unknown', 1]]]);
    expect(filters.deleteTypeWithTracks('unknown', 'unknown')).toBe(false);
    expect(cameraStore.getTrack(0).confidencePairs).toEqual([['unknown', 1]]);
  });

  it('keeps unused flat types when renamed', () => {
    const { filters } = makePairFixture([]);
    filters.importTypes(['old']);
    filters.updateTypeDefinition({ currentType: 'old', newType: 'new', parent: undefined });
    expect(filters.allTypes.value).toEqual(['new']);
  });
});

describe('optional empty parent deletion', () => {
  it('keeps empty ancestors by default', () => {
    const { filters } = makePairFixture([]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('leaf', 'delete');
    expect(filters.allTypes.value).toEqual(expect.arrayContaining(['parent', 'root']));
  });

  it.each(['unknown', 'delete'] as const)('removes the empty ancestor chain after %s', (mode) => {
    const { filters, cameraStore } = makePairFixture([[['leaf', 1]]]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.importTypes(['leaf', 'parent', 'root']);
    filters.deleteTypeWithTracks('leaf', mode, true);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: null });
    expect(filters.allTypes.value).toEqual(mode === 'unknown' ? ['unknown'] : []);
    expect(cameraStore.getTrackAll(0)).toHaveLength(mode === 'unknown' ? 1 : 0);
  });

  it('stops at parents with other children, including unused siblings', () => {
    const { filters } = makePairFixture([]);
    filters.setTypeHierarchy({ leaf: 'parent', sibling: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('leaf', 'delete', true);
    expect(filters.typeHierarchy.value).toEqual({ sibling: 'parent', parent: 'root' });
  });

  it('keeps parents with usage on a secondary camera', () => {
    const { filters, cameraStore } = makePairFixture([[['other', 1]]]);
    cameraStore.addCamera('right');
    const store = cameraStore.camMap.value.get('right')!.trackStore;
    store.insert(new Track(0, { confidencePairs: [['parent', 1]], features }));
    store.setEnableSorting();
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('leaf', 'delete', true);
    expect(filters.typeHierarchy.value).toEqual({ parent: 'root' });
    expect(store.get(0).confidencePairs).toEqual([['parent', 1]]);
  });

  it('keeps ancestors receiving promoted children', () => {
    const { filters } = makePairFixture([]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('parent', 'delete', true);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
  });
});

describe('optional empty child deletion', () => {
  it('keeps empty descendants by default', () => {
    const { filters } = makePairFixture([]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('parent', 'delete');
    expect(filters.allTypes.value).toEqual(expect.arrayContaining(['leaf', 'root']));
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
  });

  it.each(['unknown', 'delete'] as const)('removes empty descendants after %s', (mode) => {
    const { filters, cameraStore } = makePairFixture([[['parent', 1]]]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.importTypes(['parent', 'leaf', 'root']);
    filters.deleteTypeWithTracks('parent', mode, false, true);
    expect(filters.typeHierarchySavePatch()).toEqual({ typeHierarchy: null });
    expect(filters.allTypes.value).toEqual(mode === 'unknown' ? ['unknown', 'root'] : ['root']);
    expect(cameraStore.getTrackAll(0)).toHaveLength(mode === 'unknown' ? 1 : 0);
  });

  it('stops at descendants with child types still in the hierarchy', () => {
    const { filters } = makePairFixture([[['heavy', 1]]]);
    filters.setTypeHierarchy({
      empty: 'mid', heavy: 'mid', mid: 'parent', parent: 'root',
    });
    filters.deleteTypeWithTracks('parent', 'delete', false, true);
    expect(filters.typeHierarchy.value).toEqual({ heavy: 'mid', mid: 'root' });
    expect(filters.allTypes.value).not.toContain('empty');
  });

  it('keeps descendants with direct track usage', () => {
    const { filters } = makePairFixture([[['leaf', 1]]]);
    filters.setTypeHierarchy({ leaf: 'parent', parent: 'root' });
    filters.deleteTypeWithTracks('parent', 'delete', false, true);
    expect(filters.typeHierarchy.value).toEqual({ leaf: 'root' });
    expect(filters.allTypes.value).toContain('leaf');
  });
});
