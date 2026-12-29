import {
  defineComponent, h, nextTick, ref,
} from 'vue';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import { compileHierarchy } from 'dive-common/typeHierarchy';
import { clientSettings } from 'dive-common/store/settings';
import { typeListViewStore } from './typeListViewState';
import TrackFilterControls from '../../TrackFilterControls';
import Track, { Feature } from '../../track';
import BaseFilterControls from '../../BaseFilterControls';
import Group from '../../Group';
import CameraStore from '../../CameraStore';
import FilterList from './FilterList.vue';
import TypeEditor from './TypeEditor.vue';

vi.mock('dive-common/vue-utilities/prompt-service', () => ({
  usePrompt: () => ({ prompt: vi.fn(), visible: () => false }),
}));

const provideMocks = vi.hoisted(() => ({
  seekFrame: vi.fn(),
  frame: 0,
  intervalSearch: vi.fn<(range: [number, number]) => string[]>(() => []),
  getPossible: vi.fn(),
  annotationMap: new Map<number, unknown>(),
  camMapRef: undefined as
    | { value: Map<string, { trackStore: Record<string, unknown> }> }
    | undefined,
  datasetIdRef: undefined as { value: string } | undefined,
}));

/** A shallow stub that still renders its default slot, so button text and dialog content show. */
const SlotStub = (name: string) => defineComponent({
  name,
  inheritAttrs: true,
  setup: (_props, { slots }) => () => h('div', slots.default?.()),
});

function mountFilterList(props: Record<string, unknown>) {
  const wrapper = shallowMount(FilterList, {
    props,
    global: {
      stubs: {
        VBtn: SlotStub('VBtn'),
        VDialog: SlotStub('VDialog'),
        VContainer: SlotStub('VContainer'),
        VRow: SlotStub('VRow'),
        VCol: SlotStub('VCol'),
      },
    },
  });
  const setProps = async (next: Record<string, unknown>) => {
    await wrapper.setProps(next);
    await nextTick();
  };
  return { wrapper, vm: wrapper.vm as unknown as InstanceType<typeof FilterList>, setProps };
}

vi.mock('../../provides', () => ({
  useCameraStore: () => {
    const camMap = ref(new Map([['singleCam', {
      trackStore: {
        annotationMap: provideMocks.annotationMap,
        intervalTree: { search: provideMocks.intervalSearch },
        getPossible: provideMocks.getPossible,
      },
    }]]));
    provideMocks.camMapRef = camMap;
    return { camMap };
  },
  useHandler: () => ({ seekFrame: provideMocks.seekFrame }),
  useDatasetId: () => {
    const datasetId = ref('dataset-a');
    provideMocks.datasetIdRef = datasetId;
    return datasetId;
  },
  useReadOnlyMode: () => ref(false),
  useTime: () => ({ frame: ref(provideMocks.frame) }),
  usePendingSaveCount: () => ref(0),
}));

function makeFilterListFixture({
  tracks,
  hierarchy = null,
  checkedTypes,
  confidenceFilters,
  mutable = false,
}: {
  tracks: Track[];
  hierarchy?: Record<string, string> | null;
  checkedTypes: string[];
  confidenceFilters?: Record<string, number>;
  mutable?: boolean;
}) {
  const cameraStore = new CameraStore({ markChangesPending: vi.fn() });
  const trackStore = cameraStore.camMap.value.get('singleCam')?.trackStore;
  tracks.forEach((track) => trackStore?.insert(track));
  trackStore?.setEnableSorting();
  const filterControls = new TrackFilterControls({
    sorted: cameraStore.sortedTracks,
    remove: vi.fn(),
    removeMany: vi.fn(),
    markChangesPending: vi.fn(),
    removeTypes: vi.fn(() => []),
    lookupGroups: () => [],
    groupFilterControls: { enabledAnnotations: ref([]) } as unknown as BaseFilterControls<Group>,
    getTracks: (id) => tracks.filter((track) => track.id === id),
    renameTrackPair: vi.fn(() => []),
  });
  if (hierarchy) filterControls.setTypeHierarchy(hierarchy);
  filterControls.setConfidenceFilters(confidenceFilters);
  filterControls.updateCheckedTypes(checkedTypes);
  const updateCheckedTypes = vi.spyOn(filterControls, 'updateCheckedTypes');
  if (!mutable) Object.freeze(filterControls);
  const styleManager = Object.freeze({
    customStyles: ref({}),
    typeStyling: ref({
      color: (type: string) => `color:${type}`,
      strokeWidth: () => 1,
      fill: () => false,
      opacity: () => 1,
    }),
  });
  return {
    checkedTypes: filterControls.checkedTypes,
    filterControls,
    styleManager,
    tracks,
    updateCheckedTypes,
  };
}

function makeHierarchyFixture(hierarchy: Record<string, string> = {
  leaf: 'branch', branch: 'root', sibling: 'root',
}) {
  return makeFilterListFixture({
    tracks: [new Track(1, {
      confidencePairs: [['leaf', 1]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    })],
    hierarchy,
    checkedTypes: ['leaf'],
    confidenceFilters: { root: 0.6, default: 0.1 },
  });
}

function featuresAt(frames: number[], suppressedFrames: readonly number[] = []) {
  const features: Feature[] = [];
  frames.forEach((frame) => {
    features[frame] = {
      frame,
      bounds: [0, 0, 1, 1],
      keyframe: true,
      attributes: suppressedFrames.includes(frame) ? { Suppressed: true } : undefined,
    };
  });
  return features;
}

function makeCountHierarchyFixture({
  tracks = [
    new Track(1, {
      confidencePairs: [['leaf', 1]],
      features: featuresAt([0, 5]),
    }),
    new Track(2, {
      confidencePairs: [['branch', 1]],
      features: featuresAt([5]),
    }),
    new Track(3, {
      confidencePairs: [['sibling', 1]],
      features: featuresAt([5]),
    }),
  ],
  hierarchy = { leaf: 'branch', branch: 'root', sibling: 'root' },
  checkedTypes = ['root', 'branch', 'leaf', 'sibling'],
}: {
  tracks?: Track[];
  hierarchy?: Record<string, string> | null;
  checkedTypes?: string[];
} = {}) {
  return makeFilterListFixture({ tracks, hierarchy, checkedTypes });
}

describe('FilterList hierarchy members', () => {
  beforeEach(() => typeListViewStore.clear());
  beforeEach(() => {
    provideMocks.seekFrame.mockReset();
    provideMocks.frame = 0;
    provideMocks.intervalSearch.mockReset().mockReturnValue([]);
    provideMocks.getPossible.mockReset();
    provideMocks.annotationMap.clear();
    provideMocks.camMapRef = undefined;
    provideMocks.datasetIdRef = undefined;
    clientSettings.typeSettings.showTotalCount = true;
    clientSettings.typeSettings.showFrameCount = true;
  });

  it('restores expanded parents and collapsed branches before rendering a returning sequence', async () => {
    const hierarchy = {
      leaf: 'branch', sibling: 'branch', branch: 'parent', parent: 'root',
    };
    const firstFixture = makeHierarchyFixture(hierarchy);
    const first = mountFilterList({ ...firstFixture, showEmptyTypes: true, height: 240 });
    first.vm.toggleSharedLineage();
    first.vm.toggleExpanded('branch');
    first.wrapper.unmount();

    const secondFixture = makeHierarchyFixture(hierarchy);
    const second = mountFilterList({ ...secondFixture, showEmptyTypes: true, height: 240 });
    // Assert immediately, before nextTick: no compact frame should be rendered.
    expect(second.vm.compactSharedLineage).toBe(false);
    expect(second.wrapper.text()).toContain('Compact Parents');
    expect(second.wrapper.text()).not.toContain('Expand Parents');
    expect(second.vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'parent', 'branch']);
    secondFixture.filterControls.typeHierarchy.value = { ...hierarchy };
    secondFixture.filterControls.hierarchyIndex.value = compileHierarchy(hierarchy);
    await nextTick();
    expect(second.vm.compactSharedLineage).toBe(false);
    expect(second.vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'parent', 'branch']);
    second.wrapper.unmount();
  });

  it('restores each dataset independently and does not overwrite its state during hydration', async () => {
    const fixture = makeHierarchyFixture({ leaf: 'branch', branch: 'root' });
    const { wrapper, vm } = mountFilterList({ ...fixture, showEmptyTypes: true, height: 240 });
    vm.toggleSharedLineage();
    if (!provideMocks.datasetIdRef) throw new Error('No dataset ID');
    provideMocks.datasetIdRef.value = 'dataset-b';
    expect(vm.compactSharedLineage).toBe(true);
    provideMocks.datasetIdRef.value = 'dataset-a';
    expect(vm.compactSharedLineage).toBe(false);
    await nextTick();
    expect(vm.compactSharedLineage).toBe(false);
    wrapper.unmount();
  });

  it('discards an open Type Editor draft when the dataset changes', async () => {
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { vm, wrapper } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });
    vm.clickEdit('leaf');
    await nextTick();
    expect(vm.data.showPicker).toBe(true);
    expect(wrapper.findComponent(TypeEditor).exists()).toBe(true);

    if (!provideMocks.datasetIdRef) {
      throw new Error('Dataset ID ref was not initialized');
    }
    provideMocks.datasetIdRef.value = 'dataset-b';
    await nextTick();
    expect(vm.data.showPicker).toBe(false);
    expect(vm.data.selectedType).toBe('');
    expect(wrapper.findComponent(TypeEditor).exists()).toBe(false);
  });

  it('keeps members as ordinary, independently checked flat rows', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    const checkedTypes = ref(['leaf', 'heading']);
    const filterControls = Object.freeze({
      allTypes: ref(['leaf', 'heading']),
      usedTypes: ref(['leaf']),
      configuredTypes: ref(['heading']),
      checkedTypes,
      filteredAnnotations: ref([]),
      confidenceFilters: ref({ default: 0.1 }),
      disableAnnotationFilters: ref(false),
      updateCheckedTypes: (types: string[]) => { checkedTypes.value = types; },
      removeTypeAnnotations: vi.fn(),
    });
    const styleManager = Object.freeze({
      typeStyling: ref({
        color: () => '#fff',
        strokeWidth: () => 1,
        fill: () => false,
        opacity: () => 1,
      }),
    });
    const { vm, setProps } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
      group: false,
    });
    expect(vm.visibleTypes).toEqual(['leaf']);
    expect(vm.virtualHeight).toBe(160);

    await setProps({ showEmptyTypes: true });
    expect(vm.visibleTypes).toEqual(['heading', 'leaf']);
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['heading', 'leaf']);
    vm.updateCheckedType('heading');
    expect(checkedTypes.value).toEqual(['leaf']);
    expect(vm.virtualTypes.find(({ type }) => type === 'heading')?.checked).toBe(false);
    vm.updateCheckedType('heading');
    expect(checkedTypes.value).toEqual(['leaf', 'heading']);
  });

  it('sizes the virtual list from the flex viewport content box', async () => {
    let resizeCallback: ResizeObserverCallback | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }

      observe = observe;

      disconnect = disconnect;
    });
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { wrapper, vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 320,
      headerHeight: 80,
    });
    const viewport = wrapper.find('.type-list-viewport').element as HTMLElement;
    expect(observe).toHaveBeenCalledWith(viewport);
    resizeCallback?.([{
      contentRect: { height: 236 } as DOMRectReadOnly,
    } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();

    expect(vm.virtualHeight).toBe(236);
    wrapper.unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it('counts the type selected by each filtered annotation context', () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    const confidencePairs: [string, number][] = [['root', 0.9], ['leaf', 0.7]];
    const filterControls = Object.freeze({
      allTypes: ref(['root', 'leaf']),
      usedTypes: ref(['root', 'leaf']),
      configuredTypes: ref([]),
      checkedTypes: ref(['root', 'leaf']),
      filteredAnnotations: ref([{
        annotation: {
          id: 1,
          begin: 0,
          end: 1,
          confidencePairs,
          getType: (index = 0) => confidencePairs[index][0],
        },
        context: { confidencePairIndex: 1 },
      }]),
      confidenceFilters: ref({ default: 0.1 }),
      disableAnnotationFilters: ref(false),
      updateCheckedTypes: vi.fn(),
      removeTypeAnnotations: vi.fn(),
    });
    const styleManager = Object.freeze({
      typeStyling: ref({
        color: (type: string) => `color:${type}`,
        strokeWidth: () => 1,
        fill: () => false,
        opacity: () => 1,
      }),
    });
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.find(({ type }) => type === 'leaf')).toEqual(expect.objectContaining({
      displayText: '0 / 1\u00A0 leaf',
      color: 'color:leaf',
    }));
    expect(vm.virtualTypes.find(({ type }) => type === 'root')?.displayText)
      .toBe('0 / 0\u00A0 root');
  });

  it('renders an expanded hierarchy with depth, tri-state, and structural parents', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'root';
    clientSettings.typeSettings.suppressionThreshold = 80;
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { wrapper, vm, setProps } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
      group: false,
    });

    expect(vm.hierarchyActive).toBe(true);
    expect(wrapper.findComponent({ name: 'VVirtualScroll' }).attributes()).toEqual(expect.objectContaining({
      role: 'list',
      'aria-label': 'Track type hierarchy',
    }));
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'branch', 'leaf']);
    expect(vm.virtualTypes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'root', depth: 0, hasChildren: true, expanded: true, indeterminate: true,
      }),
      expect.objectContaining({
        type: 'branch', depth: 1, hasChildren: true, expanded: true, indeterminate: true,
      }),
      expect.objectContaining({
        type: 'leaf', depth: 2, hasChildren: false, checked: true,
      }),
    ]));
    expect(vm.virtualTypes.find(({ type }) => type === 'root')).toEqual(expect.objectContaining({
      confidenceFilterNum: 0.6,
      color: 'color:root',
      isSuppressionType: true,
      suppressionThreshold: 80,
    }));

    await setProps({ showEmptyTypes: true });
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual([
      'root', 'branch', 'leaf', 'sibling',
    ]);

    await setProps({ group: true });
    expect(vm.hierarchyActive).toBe(false);
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual([
      'branch', 'leaf', 'root', 'sibling',
    ]);
    expect(vm.virtualTypes.every(({ tree }) => !tree)).toBe(true);
  });

  it('shows and recompacts a shared lineage without changing branch collapse state', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { filterControls, styleManager } = makeHierarchyFixture({
      leaf: 'branch',
      sibling: 'branch',
      branch: 'class',
      class: 'phylum',
      phylum: 'kingdom',
      kingdom: 'domain',
    });
    const { wrapper, vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.sharedLineage).toEqual(['domain', 'kingdom', 'phylum', 'class', 'branch']);
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['leaf']);
    expect(vm.virtualTypes[0].depth).toBe(0);
    expect(vm.virtualHeight).toBe(130);
    expect(wrapper.find('.shared-lineage-text').classes()).toEqual(expect.arrayContaining([
      'text-body-medium', 'text-grey-lighten-1',
    ]));
    expect(wrapper.find('.shared-lineage-text-inner').text()).toBe(
      'domain › kingdom › phylum › class › branch',
    );
    expect(wrapper.find('.shared-lineage-action').text()).toBe('Expand Parents');

    await wrapper.find('.shared-lineage-action').trigger('click');
    expect(vm.compactSharedLineage).toBe(false);
    expect(wrapper.find('.shared-lineage-text').exists()).toBe(false);
    expect(wrapper.find('.shared-lineage-action').text()).toBe('Compact Parents');
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual([
      'domain', 'kingdom', 'phylum', 'class', 'branch', 'leaf',
    ]);

    vm.toggleExpanded('branch');
    vm.toggleSharedLineage();
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['leaf']);

    vm.toggleSharedLineage();
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual([
      'domain', 'kingdom', 'phylum', 'class', 'branch',
    ]);
  });

  it('restores collapse after search and keeps parent updates complete and atomic', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    const {
      checkedTypes, filterControls, styleManager, updateCheckedTypes,
    } = makeHierarchyFixture();
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    vm.toggleExpanded('root');
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root']);

    vm.data.filterText = 'leaf';
    await nextTick();
    expect(vm.visibleTypes).toEqual(['leaf']);
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'branch', 'leaf']);

    vm.data.filterText = '';
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root']);

    vm.updateCheckedType('root');
    expect(updateCheckedTypes).toHaveBeenCalledTimes(1);
    expect(checkedTypes.value).toEqual(['leaf', 'root', 'branch', 'sibling']);

    vm.updateCheckedType('root');
    expect(updateCheckedTypes).toHaveBeenCalledTimes(2);
    expect(checkedTypes.value).toEqual([]);
  });

  it('ignores hidden disclosure actions while search forces a path open', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    vm.data.filterText = 'leaf';
    await nextTick();
    vm.toggleExpanded('root');
    vm.data.filterText = '';
    await nextTick();

    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'branch', 'leaf']);
  });

  it('preserves collapsed branches when the same dataset hierarchy reloads', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    vm.toggleExpanded('root');
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root']);

    filterControls.typeHierarchy.value = {
      leaf: 'branch', branch: 'root', sibling: 'root',
    };
    await nextTick();

    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root']);
  });

  it('keeps the header query-scoped while a context parent owns its full subtree', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const {
      checkedTypes, filterControls, styleManager, updateCheckedTypes,
    } = makeHierarchyFixture();
    checkedTypes.value = [];
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });

    vm.data.filterText = 'leaf';
    await nextTick();
    expect(vm.visibleTypes).toEqual(['leaf']);
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'branch', 'leaf']);

    vm.headCheckClicked();
    expect(checkedTypes.value).toEqual(['leaf']);
    expect(updateCheckedTypes).toHaveBeenCalledTimes(1);

    vm.updateCheckedType('root');
    expect(checkedTypes.value).toEqual(['leaf', 'root', 'branch', 'sibling']);
    expect(updateCheckedTypes).toHaveBeenCalledTimes(2);
  });

  it('offers only displayed rows for deletion, not every checked type', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { checkedTypes, filterControls, styleManager } = makeHierarchyFixture();
    checkedTypes.value = ['leaf', 'root', 'branch', 'sibling'];
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.deletableTypes).toEqual(['root', 'branch', 'leaf', 'sibling']);

    vm.data.filterText = 'leaf';
    await nextTick();
    expect(vm.deletableTypes).toEqual(['leaf']);
  });

  describe('trash dialog', () => {
    function setup(usage: () => Map<string, Set<number>>) {
      clientSettings.typeSettings.trackSortDir = 'a-z';
      clientSettings.typeSettings.filterTypesByFrame = false;
      const { checkedTypes, filterControls, styleManager } = makeHierarchyFixture();
      checkedTypes.value = ['leaf', 'sibling'];
      // The controls instance is non-extensible, so spy on the prototype.
      const proto = TrackFilterControls.prototype;
      const spies = {
        removeLabels: vi.spyOn(proto, 'removeTypeAnnotations').mockImplementation(() => undefined),
        deleteTypes: vi.spyOn(proto, 'deleteTypesWithTracks').mockImplementation(() => true),
        usage: vi.spyOn(proto, 'typeTrackIds').mockImplementation(usage),
      };
      const { vm } = mountFilterList({
        filterControls, styleManager, showEmptyTypes: true, height: 240, headerHeight: 80,
      });
      return { vm, filterControls, ...spies };
    }
    afterEach(() => vi.restoreAllMocks());

    it('opens with the listed types and requires at least one option', () => {
      const { vm } = setup(() => new Map());
      vm.clickDelete();
      expect(vm.deleteDialog).toMatchObject({
        open: true, types: ['leaf', 'sibling'], visibleAction: 'label', definitions: false, keptAction: 'keep',
      });
      vm.deleteDialog.visibleAction = 'none';
      expect(vm.canConfirmDelete).toBe(false);
      vm.deleteDialog.definitions = true;
      expect(vm.canConfirmDelete).toBe(true);
    });

    it('previews tracks the visible removal would not reach, before confirming', () => {
      // Track 1 is the visible leaf track; track 2 stands in for a hidden one.
      const { vm } = setup(() => new Map([['leaf', new Set([1, 2])]]));
      vm.clickDelete();
      vm.deleteDialog.definitions = true;
      expect(vm.keptPreview).toEqual({ kept: [{ type: 'leaf', tracks: 1 }], trackCount: 1 });
      vm.deleteDialog.visibleAction = 'none';
      expect(vm.keptPreview).toEqual({ kept: [{ type: 'leaf', tracks: 2 }], trackCount: 2 });
    });

    it.each([
      ['keep', 'Delete', [[['sibling'], 'unused']]],
      ['unknown', 'Relabel and delete', [[['sibling'], 'unused'], [['leaf'], 'unknown']]],
      ['delete', 'Delete tracks and types', [[['sibling'], 'unused'], [['leaf'], 'delete']]],
    ] as const)('applies "%s" to types still in use in one confirmation', (action, label, calls) => {
      const { vm, removeLabels, deleteTypes } = setup(() => new Map([['leaf', new Set([2])]]));
      vm.clickDelete();
      vm.deleteDialog.definitions = true;
      vm.deleteDialog.keptAction = action;
      expect(vm.confirmDeleteLabel).toBe(label);
      vm.confirmDelete();
      expect(removeLabels).toHaveBeenCalledWith(['leaf', 'sibling']);
      expect(deleteTypes.mock.calls).toEqual(calls);
      expect(vm.deleteDialog.open).toBe(false);
    });

    it('leaves definitions alone when only visible tracks are chosen', () => {
      const { vm, removeLabels, deleteTypes } = setup(() => new Map());
      vm.clickDelete();
      vm.confirmDelete();
      expect(removeLabels).toHaveBeenCalledTimes(1);
      expect(deleteTypes).not.toHaveBeenCalled();
      expect(vm.deleteDialog.open).toBe(false);
    });

    it('deletes whole visible tracks, keeping the type, when chosen', () => {
      const {
        vm, filterControls, removeLabels, deleteTypes,
      } = setup(() => new Map());
      vm.clickDelete();
      expect(vm.deleteDialog.visibleAction).toBe('label');
      expect(vm.visibleCount).toBe(1);
      vm.deleteDialog.visibleAction = 'track';
      expect(vm.confirmDeleteLabel).toBe('Delete tracks');
      vm.confirmDelete();
      // Track 1 is the only visible track, labeled leaf.
      expect(filterControls.removeMany).toHaveBeenCalledWith([1]);
      expect(filterControls.removeMany).toHaveBeenCalledTimes(1);
      expect(removeLabels).not.toHaveBeenCalled();
      expect(deleteTypes).not.toHaveBeenCalled();
      expect(vm.deleteDialog.open).toBe(false);
    });

    it('stops without touching tracks it did not preview', () => {
      let usage = new Map<string, Set<number>>();
      const { vm, deleteTypes } = setup(() => usage);
      vm.clickDelete();
      vm.deleteDialog.definitions = true;
      vm.deleteDialog.keptAction = 'delete';
      expect(vm.keptPreview.kept).toEqual([]);
      usage = new Map([['leaf', new Set([3])]]);
      vm.confirmDelete();
      expect(deleteTypes.mock.calls).toEqual([[['sibling'], 'unused']]);
      expect(vm.deleteDialog).toMatchObject({
        open: true, types: ['leaf'], visibleAction: 'none', keptAction: 'keep',
      });
      expect(vm.deleteDialog.notice).toContain('leaf');
    });

    it('does not relabel unknown as unknown, and reports a failed deletion', () => {
      const { vm, deleteTypes } = setup(() => new Map([['unknown', new Set([5])]]));
      vm.clickDelete();
      vm.deleteDialog.types = ['unknown'];
      vm.deleteDialog.visibleAction = 'none';
      vm.deleteDialog.definitions = true;
      expect(vm.canRelabelKept).toBe(false);
      vm.deleteDialog.keptAction = 'unknown';
      expect(vm.canConfirmDelete).toBe(false);
      vm.deleteDialog.keptAction = 'delete';
      deleteTypes.mockImplementation(() => false);
      vm.confirmDelete();
      expect(deleteTypes).toHaveBeenCalledWith(['unknown'], 'delete');
      expect(vm.deleteDialog.error).not.toBe('');
      expect(vm.deleteDialog.open).toBe(true);
    });
  });

  it('never offers type-definition deletion in the group list', () => {
    const { filterControls, styleManager } = makeHierarchyFixture();
    const { vm } = mountFilterList({
      filterControls, styleManager, group: true, height: 240, headerHeight: 80,
    });
    expect(vm.canDeleteTypeDefinitions).toBe(false);
  });

  it('reaches the whole branch through a collapsed row', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { checkedTypes, filterControls, styleManager } = makeHierarchyFixture();
    checkedTypes.value = [];
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });

    vm.toggleExpanded('root');
    await nextTick();
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root']);

    vm.headCheckClicked();
    await nextTick();
    expect(checkedTypes.value).toEqual(['root', 'branch', 'leaf', 'sibling']);
    expect(vm.virtualTypes[0]).toMatchObject({ checked: true, indeterminate: false });
    expect(vm.deletableTypes).toEqual(['root', 'branch', 'leaf', 'sibling']);
  });

  it('rolls total and frame counts into ancestors and scopes the header to the frame', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = true;
    clientSettings.typeSettings.suppressionType = '';
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1'] : ['1', '2', '3']
    ));
    const { filterControls, styleManager, tracks } = makeCountHierarchyFixture();
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.typeCounts).toEqual(new Map([
      ['leaf', 1], ['branch', 2], ['root', 3], ['sibling', 1],
    ]));
    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['root', 'branch', 'leaf']);
    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '1 / 3\u00A0 root',
      '1 / 2\u00A0 branch',
      '1 / 1\u00A0 leaf',
    ]);
    expect(vm.visibleTypes).toEqual(['root', 'branch', 'leaf']);

    provideMocks.seekFrame.mockClear();
    vm.goToPeakTrackFrame('branch');
    expect(provideMocks.seekFrame).toHaveBeenLastCalledWith(5);
    vm.goToPeakTrackFrame('root');
    expect(provideMocks.seekFrame).toHaveBeenLastCalledWith(5);
  });

  it.each([
    ['flat type', null, 'leaf'],
    ['hierarchy parent', { leaf: 'root' }, 'root'],
  ] as const)('jumps to the suppression-aware peak for a %s', (
    _view,
    hierarchy,
    targetType,
  ) => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1', '2', '3'] : ['1', '2']
    ));
    const tracks = [
      new Track(1, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0, 5], [0]),
      }),
      new Track(2, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0, 5], [0]),
      }),
      new Track(3, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0]),
      }),
    ];
    const { filterControls, styleManager } = makeCountHierarchyFixture({
      tracks,
      hierarchy,
      checkedTypes: hierarchy ? ['root', 'leaf'] : ['leaf'],
    });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.find(({ type }) => type === targetType)?.displayText)
      .toBe(`1 / 3\u00A0 ${targetType}`);
    const intervalSearchCalls = provideMocks.intervalSearch.mock.calls.length;

    vm.goToPeakTrackFrame(targetType);

    expect(provideMocks.seekFrame).toHaveBeenCalledWith(5);
    expect(provideMocks.intervalSearch).toHaveBeenCalledTimes(intervalSearchCalls);
  });

  it('jumps to a peak that lies between keyframes', () => {
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    const tracks = [[0, 50], [20, 60], [40, 70]].map(([begin, end], id) => {
      const features = featuresAt([begin, end]);
      features[begin].interpolate = true;
      return new Track(id, { confidencePairs: [['leaf', 1]], features });
    });
    const { filterControls, styleManager } = makeCountHierarchyFixture({
      tracks, hierarchy: null, checkedTypes: ['leaf'],
    });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls, styleManager, showEmptyTypes: false, height: 240, headerHeight: 80,
    });

    vm.goToPeakTrackFrame('leaf');

    expect(provideMocks.seekFrame).toHaveBeenCalledWith(40);
  });

  it('counts interpolated boxes on the frame, but not tracks in a gap', () => {
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    provideMocks.intervalSearch.mockReturnValue(['1', '2']);
    provideMocks.frame = 3;
    const tracks = [true, false].map((interpolate, index) => {
      const features = featuresAt([0, 5]);
      features[0].interpolate = interpolate;
      return new Track(index + 1, {
        begin: 0, end: 5, confidencePairs: [['leaf', 1]], features,
      });
    });
    const { filterControls, styleManager } = makeCountHierarchyFixture({
      tracks, hierarchy: null, checkedTypes: ['leaf'],
    });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls, styleManager, showEmptyTypes: false, height: 240, headerHeight: 80,
    });
    expect(vm.virtualTypes[0].displayText).toBe('1 / 2\u00A0 leaf');
  });

  it('finds a region-suppression-aware peak without rescanning each frame', () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    clientSettings.typeSettings.suppressionThreshold = 99;
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1', '2', '3', '4'] : ['1', '2']
    ));
    const tracks = [
      new Track(1, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0, 5]),
      }),
      new Track(2, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0, 5]),
      }),
      new Track(3, {
        confidencePairs: [['leaf', 1]], features: featuresAt([0]),
      }),
      new Track(4, {
        confidencePairs: [['Suppressed', 1]], features: featuresAt([0]),
      }),
    ];
    tracks.forEach((track) => provideMocks.annotationMap.set(track.id, track));
    const { filterControls, styleManager } = makeCountHierarchyFixture({
      tracks,
      hierarchy: null,
      checkedTypes: ['leaf', 'Suppressed'],
    });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.find(({ type }) => type === 'leaf')?.displayText)
      .toBe('0 / 3\u00A0 leaf');
    const intervalSearchCalls = provideMocks.intervalSearch.mock.calls.length;

    vm.goToPeakTrackFrame('leaf');

    expect(provideMocks.seekFrame).toHaveBeenCalledWith(5);
    expect(provideMocks.intervalSearch).toHaveBeenCalledTimes(intervalSearchCalls);
  });

  it('recomputes region suppression on a threshold change when only another camera lists the type', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    clientSettings.typeSettings.suppressionThreshold = 99;
    // Track 4 is a region only in camB's copy; the canonical camA copy, which the
    // type list is built from, never lists the suppression type.
    const camATracks = [
      new Track(1, {
        begin: 0, end: 0, confidencePairs: [['leaf', 1]], features: featuresAt([0]),
      }),
      new Track(4, {
        begin: 0, end: 0, confidencePairs: [['leaf', 1]], features: featuresAt([0]),
      }),
    ];
    const camBTracks = [
      new Track(1, {
        begin: 0, end: 0, confidencePairs: [['leaf', 1]], features: featuresAt([0]),
      }),
      new Track(4, {
        begin: 0, end: 0, confidencePairs: [['Suppressed', 0.5]], features: featuresAt([0]),
      }),
    ];
    const { filterControls, styleManager } = makeFilterListFixture({
      tracks: camATracks,
      checkedTypes: ['leaf'],
      mutable: true,
    });
    filterControls.importTypes(['Suppressed'], false);
    filterControls.updateCheckedTypes(['leaf', 'Suppressed']);
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });
    if (!provideMocks.camMapRef) {
      throw new Error('camMap ref was not captured');
    }
    provideMocks.camMapRef.value = new Map([
      ['camA', {
        trackStore: {
          annotationMap: new Map(camATracks.map((t) => [t.id, t])),
          intervalTree: { search: () => ['1', '4'] },
          getPossible: (id: number) => camATracks.find((track) => track.id === id),
        },
      }],
      ['camB', {
        trackStore: {
          annotationMap: new Map(camBTracks.map((t) => [t.id, t])),
          intervalTree: { search: () => ['1', '4'] },
          getPossible: (id: number) => camBTracks.find((track) => track.id === id),
        },
      }],
    ]);
    await nextTick();
    const leafText = () => vm.virtualTypes.find(({ type }) => type === 'leaf')?.displayText;
    const suppressedText = leafText();
    // camB's region covers track 1, so only track 4 counts as a leaf.
    expect(suppressedText).toMatch(/ \/ 1\u00A0 leaf$/);

    // Above 0.5 the camB copy no longer displays as Suppressed, so track 1 is back.
    filterControls.setConfidenceFilters({ default: 0, Suppressed: 0.9 });
    await nextTick();
    expect(leafText()).toMatch(/ \/ 2\u00A0 leaf$/);
  });

  it('unions current-frame counts across cameras in a multicamera instance', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = true;
    clientSettings.typeSettings.suppressionType = '';
    const camATracks = [
      new Track(1, {
        confidencePairs: [['leaf', 1]],
        features: featuresAt([0]),
      }),
    ];
    const camBTracks = [
      new Track(2, {
        confidencePairs: [['sibling', 1]],
        features: featuresAt([0]),
      }),
    ];
    const allTracks = [...camATracks, ...camBTracks];
    const { filterControls, styleManager } = makeCountHierarchyFixture({
      tracks: allTracks,
      checkedTypes: ['root', 'branch', 'leaf', 'sibling'],
    });
    const camASearch = vi.fn<(range: [number, number]) => string[]>(() => ['1']);
    const camBSearch = vi.fn<(range: [number, number]) => string[]>(() => ['2']);
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });
    if (!provideMocks.camMapRef) {
      throw new Error('camMap ref was not captured');
    }
    provideMocks.camMapRef.value = new Map([
      ['camA', {
        trackStore: {
          annotationMap: new Map(camATracks.map((t) => [t.id, t])),
          intervalTree: { search: camASearch },
          getPossible: (id: number) => camATracks.find((track) => track.id === id),
        },
      }],
      ['camB', {
        trackStore: {
          annotationMap: new Map(camBTracks.map((t) => [t.id, t])),
          intervalTree: { search: camBSearch },
          getPossible: (id: number) => camBTracks.find((track) => track.id === id),
        },
      }],
    ]);
    await nextTick();

    expect(vm.visibleTypes).toEqual(['root', 'branch', 'leaf', 'sibling']);
    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '2 / 2\u00A0 root',
      '1 / 1\u00A0 branch',
      '1 / 1\u00A0 leaf',
      '1 / 1\u00A0 sibling',
    ]);
    expect(camASearch).toHaveBeenCalled();
    expect(camBSearch).toHaveBeenCalled();
  });

  it.each([
    [true, true, ['1 / 3\u00A0 root', '1 / 2\u00A0 branch', '1 / 1\u00A0 leaf', '0 / 1\u00A0 sibling'],
      '1 / 3\u00A0 root'],
    [true, false, ['3\u00A0 root', '2\u00A0 branch', '1\u00A0 leaf', '1\u00A0 sibling'],
      'root - 3 in the dataset'],
    [false, true, ['1\u00A0 root', '1\u00A0 branch', '1\u00A0 leaf', '0\u00A0 sibling'],
      'root - 1 on this frame'],
    [false, false, ['root', 'branch', 'leaf', 'sibling'], 'root'],
  ] as const)('renders rows with total=%s frame=%s', (
    showTotalCount,
    showFrameCount,
    displayTexts,
    rootTooltip,
  ) => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    clientSettings.typeSettings.showTotalCount = showTotalCount;
    clientSettings.typeSettings.showFrameCount = showFrameCount;
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1'] : ['1', '2', '3']
    ));
    const { filterControls, styleManager, tracks } = makeCountHierarchyFixture();
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([...displayTexts]);
    expect(vm.virtualTypes.find(({ type }) => type === 'root')?.displayTooltip)
      .toBe(rootTooltip);
  });

  it('skips the per-frame scan when no frame count is displayed, sorted on, or filtered by', async () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = '';
    clientSettings.typeSettings.showFrameCount = false;
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1'] : ['1', '2', '3']
    ));
    const { filterControls, styleManager, tracks } = makeCountHierarchyFixture();
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    await nextTick();
    provideMocks.intervalSearch.mockClear();
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '3\u00A0 root', '2\u00A0 branch', '1\u00A0 leaf', '1\u00A0 sibling',
    ]);
    expect(provideMocks.intervalSearch).not.toHaveBeenCalled();

    clientSettings.typeSettings.showFrameCount = true;
    await nextTick();

    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '1 / 3\u00A0 root', '1 / 2\u00A0 branch', '1 / 1\u00A0 leaf', '0 / 1\u00A0 sibling',
    ]);
  });

  it('never prints a frame count above the total the fraction is read against', () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    provideMocks.intervalSearch.mockReturnValue(['1', '2', '3']);
    const tracks = [
      new Track(1, { confidencePairs: [['leaf', 1]], features: featuresAt([0, 5]) }),
      /* Present on frame 0 but suppressed there, and unsuppressed on frame 5. */
      new Track(2, { confidencePairs: [['branch', 1]], features: featuresAt([0, 5], [0]) }),
      new Track(3, { confidencePairs: [['sibling', 1]], features: featuresAt([0]) }),
    ];
    tracks.forEach((track) => provideMocks.annotationMap.set(track.id, track));
    const { filterControls, styleManager } = makeCountHierarchyFixture({ tracks });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '2 / 3\u00A0 root', '1 / 2\u00A0 branch', '1 / 1\u00A0 leaf', '1 / 1\u00A0 sibling',
    ]);
    vm.virtualTypes.forEach(({ displayText }) => {
      const [frame, total] = displayText.split('\u00A0')[0].split('/').map(Number);
      expect(frame).toBeLessThanOrEqual(total);
    });
  });

  it.each([
    ['a flat dataset', null, ['leaf'], ['branch', 'sibling']],
    [
      'a hierarchy',
      { leaf: 'branch', branch: 'root', sibling: 'root' },
      ['root', 'branch', 'leaf'],
      ['sibling'],
    ],
  ] as const)('scopes the header toggle to the frame filter on %s', async (
    _view,
    hierarchy,
    onFrame,
    offFrame,
  ) => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = true;
    clientSettings.typeSettings.suppressionType = '';
    /* Only track 1, typed `leaf`, has a detection on frame 0. */
    provideMocks.intervalSearch.mockImplementation(([frame]: [number, number]) => (
      frame === 0 ? ['1'] : ['1', '2', '3']
    ));
    const {
      checkedTypes, filterControls, styleManager, tracks, updateCheckedTypes,
    } = makeCountHierarchyFixture({
      hierarchy,
      checkedTypes: [...onFrame, ...offFrame],
    });
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.visibleTypes).toEqual([...onFrame]);
    expect(vm.headCheckState).toBe(1);

    vm.headCheckClicked();
    expect(updateCheckedTypes).toHaveBeenCalledTimes(1);
    expect(checkedTypes.value).toEqual([...offFrame]);

    /* Frame counts are tallied from the filtered annotations, so unchecking a
       displayed type drops its row exactly as unchecking it from its own row
       does. Turning the frame filter off brings every type back. */
    expect(vm.visibleTypes).toEqual([]);
    clientSettings.typeSettings.filterTypesByFrame = false;
    await nextTick();
    expect(vm.visibleTypes).toEqual(expect.arrayContaining([...onFrame, ...offFrame]));
  });

  it('leaves the header unchecked and disabled on a frame with no types', () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = true;
    clientSettings.typeSettings.suppressionType = '';
    provideMocks.intervalSearch.mockReturnValue([]);
    const { filterControls, styleManager, tracks } = makeCountHierarchyFixture();
    provideMocks.getPossible.mockImplementation((id: number) => (
      tracks.find((track) => track.id === id)
    ));
    const { wrapper, vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes).toEqual([]);
    expect(vm.visibleTypes).toEqual([]);
    expect(vm.headCheckState).toBe(0);
    expect(wrapper.findComponent({ name: 'VCheckbox' }).props('disabled')).toBe(true);
    expect(vm.emptyListText).toBe('No types match the current filters');
  });

  it('separates a dataset with no types from one the filters emptied', () => {
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { filterControls, styleManager } = makeFilterListFixture({
      tracks: [],
      checkedTypes: [],
    });
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes).toEqual([]);
    expect(vm.emptyListText).toBe('No types yet');
  });

  it('counts hierarchy-only types as defined when a search empties the list', async () => {
    clientSettings.typeSettings.filterTypesByFrame = false;
    const { filterControls, styleManager } = makeFilterListFixture({
      tracks: [],
      hierarchy: { leaf: 'branch' },
      checkedTypes: [],
    });
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: true,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['branch', 'leaf']);

    vm.data.filterText = 'zzz';
    await nextTick();
    expect(vm.virtualTypes).toEqual([]);
    expect(vm.emptyListText).toBe('No types match the current filters');
  });

  it('does not restore attribute-suppressed descendants through ancestor roll-up', () => {
    clientSettings.typeSettings.trackSortDir = 'a-z';
    clientSettings.typeSettings.filterTypesByFrame = false;
    clientSettings.typeSettings.suppressionType = 'Suppressed';
    const { filterControls, styleManager, tracks } = makeCountHierarchyFixture();
    tracks[0].attributes.Suppressed = true;
    tracks.forEach((track) => provideMocks.annotationMap.set(track.id, track));
    const { vm } = mountFilterList({
      filterControls,
      styleManager,
      showEmptyTypes: false,
      height: 240,
      headerHeight: 80,
    });

    expect(vm.typeCounts).toEqual(new Map([
      ['branch', 1], ['root', 2], ['sibling', 1],
    ]));
    expect(vm.virtualTypes.map(({ displayText }) => displayText)).toEqual([
      '0 / 2\u00A0 root',
      '0 / 1\u00A0 branch',
      '0 / 0\u00A0 leaf',
      '0 / 1\u00A0 sibling',
    ]);
  });
});

it('keeps the bottom list mounted when an imported hierarchy adds a shared lineage', async () => {
  clientSettings.typeSettings.filterTypesByFrame = false;
  const { filterControls, styleManager } = makeFilterListFixture({
    tracks: [], checkedTypes: [], mutable: true,
  });
  const { wrapper, vm } = mountFilterList({
    filterControls, styleManager, showEmptyTypes: true, height: 130, headerHeight: 50,
  });
  filterControls.importCategoryDefinitions(['Gadus morhua'], {
    'Gadus morhua': 'Gadus', Gadus: 'Gadidae', Gadidae: 'Animalia', Animalia: 'Biota',
  });
  await nextTick();
  expect(wrapper.find('.type-list-root').exists()).toBe(true);
  expect(vm.sharedLineage).toEqual(['Biota', 'Animalia', 'Gadidae', 'Gadus']);
  expect(vm.virtualTypes.map(({ type }) => type)).toEqual(['Gadus morhua']);
  expect(vm.virtualHeight).toBeGreaterThan(0);
  wrapper.unmount();
});
