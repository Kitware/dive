import { ref } from 'vue';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import Track from 'vue-media-annotator/track';
import { createTrackProjection } from 'vue-media-annotator/TrackProjection';
import TrackItem from 'vue-media-annotator/components/Tracks/TrackItem.vue';
import TrackDetailsPanel from './TrackDetailsPanel.vue';

const state = vi.hoisted(() => ({
  displayPairIndex: vi.fn(() => 1),
  track: null as Track | null,
  multiSelectList: [] as number[],
  editingMultiTrack: false,
  acceptTrackType: vi.fn(),
  assignTrackType: vi.fn(),
}));

vi.mock('vue-media-annotator/provides', () => ({
  useSelectedTrackId: () => ref(1),
  useEditingMode: () => ref(false),
  useHandler: () => ({
    trackSelectNext: vi.fn(),
    trackSplit: vi.fn(),
    removeTrack: vi.fn(),
    unstageFromMerge: vi.fn(),
    setAttribute: vi.fn(),
    deleteAttribute: vi.fn(),
    removeGroup: vi.fn(),
    toggleMerge: vi.fn(),
  }),
  useTrackFilters: () => ({
    allTypes: ref(['root', 'leaf']),
    displayPairIndex: state.displayPairIndex,
    hierarchyIndex: ref(undefined),
  }),
  useAttributes: () => ref([]),
  useMultiSelectList: () => ref(state.multiSelectList),
  useTime: () => ({ frame: ref(0) }),
  useReadOnlyMode: () => ref(false),
  useTrackStyleManager: () => ({
    typeStyling: ref({ color: (type: string) => `color:${type}` }),
  }),
  useEditingGroupId: () => ref(null),
  useEditingMultiTrack: () => ref(state.editingMultiTrack),
  useGroupFilterControls: () => ({ allTypes: ref([]) }),
  useCameraStore: () => ({
    camMap: ref(new Map([['singleCam', { groupStore: undefined }]])),
    getAnyTrack: () => state.track,
    getAnyPossibleTrack: () => state.track,
    getTrackProjection: () => createTrackProjection([state.track as Track]),
    acceptTrackType: state.acceptTrackType,
    assignTrackType: state.assignTrackType,
  }),
  useSelectedCamera: () => ref('singleCam'),
}));

function shallowMountPanel() {
  const wrapper = shallowMount(TrackDetailsPanel, {
    props: { hotkeysDisabled: false },
    global: { directives: { mousetrap: () => undefined }, renderStubDefaultSlot: true },
  });
  return { wrapper, vm: wrapper.vm };
}

describe('TrackDetailsPanel hierarchy summary', () => {
  beforeEach(() => {
    state.displayPairIndex.mockReturnValue(1);
    state.multiSelectList = [];
    state.editingMultiTrack = false;
    state.acceptTrackType.mockClear();
    state.assignTrackType.mockClear();
    state.track = new Track(1, {
      confidencePairs: [['root', 0.9], ['leaf', 0.7]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
  });

  it('passes the selected type, confidence index, and color to the summary TrackItem', () => {
    const { wrapper } = shallowMountPanel();
    const item = wrapper.findComponent(TrackItem);
    expect(item.exists()).toBe(true);
    expect(item.props('trackType')).toBe('leaf');
    expect(item.props('displayPairIndex')).toBe(1);
    expect(item.props('color')).toBe('color:leaf');
  });

  it('falls back to the top pair when no pair passes the filters', () => {
    state.displayPairIndex.mockReturnValue(-1);
    const { wrapper } = shallowMountPanel();
    const item = wrapper.findComponent(TrackItem);
    expect(item.exists()).toBe(true);
    expect(item.props('trackType')).toBe('root');
    expect(item.props('displayPairIndex')).toBe(0);
    expect(item.props('lockTypes')).toBe(false);
  });

  it('omits the header only for an empty confidence vector', () => {
    state.track = new Track(1, {
      confidencePairs: [],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const { wrapper } = shallowMountPanel();
    expect(wrapper.findComponent(TrackItem).exists()).toBe(false);
  });

  it('routes Accept Correct Type through the acceptance command', () => {
    const { vm } = shallowMountPanel();
    vm.acceptTrackType('leaf');
    expect(state.acceptTrackType).toHaveBeenCalledWith(1, 'leaf', undefined);
  });

  it('routes bulk assignment through the same hierarchy-aware command', () => {
    state.multiSelectList = [1];
    state.editingMultiTrack = true;
    const { vm } = shallowMountPanel();
    vm.updateMultiTrackType('new leaf');
    vm.updateSelectedTracksType();
    expect(state.assignTrackType).toHaveBeenCalledWith(1, 'new leaf', {
      hierarchyIndex: undefined,
      replaceType: 'leaf',
    });
  });

  it('does not bulk-assign the hidden default during ordinary track selection', () => {
    const { wrapper, vm } = shallowMountPanel();

    vm.updateSelectedTracksType();

    expect(state.assignTrackType).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain('Update type for selected tracks');
  });
});
