import {
  nextTick, ref, Ref,
} from 'vue';
import { clientSettings } from 'dive-common/store/settings';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import Track, { Feature } from '../../track';
import TrackList from './TrackList.vue';

interface MockCameraStore {
  camMap: Ref<Map<string, { trackStore: unknown }>>;
  getTrackProjection: (id: number) => Track | undefined;
  getAnyPossibleTrack: (id: number) => Track | undefined;
}

interface MockTrackFilters {
  allTypes: Ref<string[]>;
  checkedIDs: Ref<number[]>;
  filteredAnnotations: Ref<{
    annotation: ReturnType<typeof sortedTrack>;
    context: { confidencePairIndex: number };
  }[]>;
  hierarchyActive: Ref<boolean>;
  checkedTypes: Ref<string[]>;
  annotationIdsBelowThreshold: ReturnType<typeof vi.fn>;
}

const state = vi.hoisted(() => ({
  cameraStore: null as unknown as MockCameraStore,
  trackFilters: null as unknown as MockTrackFilters,
  removeTrack: vi.fn(),
  frame: 0,
}));

vi.mock('dive-common/vue-utilities/prompt-service', () => ({
  usePrompt: () => ({ prompt: vi.fn() }),
}));

vi.mock('../../use/useVirtualScrollTo', () => ({
  default: () => ({ virtualList: ref(null), scrollPreventDefault: vi.fn() }),
}));

vi.mock('../../provides', () => ({
  useEditingMode: () => ref(false),
  useHandler: () => ({
    trackSplit: vi.fn(),
    removeTrack: state.removeTrack,
    trackAdd: vi.fn(),
    trackSelect: vi.fn(),
    trackSelectNext: vi.fn(),
  }),
  useSelectedTrackId: () => ref(null),
  useTrackFilters: () => state.trackFilters,
  useTime: () => ({ frame: ref(state.frame), isPlaying: ref(false) }),
  useReadOnlyMode: () => ref(false),
  useTrackStyleManager: () => ({
    typeStyling: ref({ color: (type: string) => `color:${type}` }),
  }),
  useMultiSelectList: () => ref([]),
  useCameraStore: () => state.cameraStore,
  usePendingSaveCount: () => ref(0),
}));

function sortedTrack(track: Track) {
  return {
    id: track.id,
    begin: track.begin,
    end: track.end,
    confidencePairs: track.confidencePairs,
    getType: (index = 0) => track.confidencePairs[index][0],
  };
}

function mountList(
  tracks: Track[],
  contextIndexes: number[],
  hierarchyActive = true,
  filtered = tracks.map((track, index) => ({
    annotation: sortedTrack(track),
    context: { confidencePairIndex: contextIndexes[index] },
  })),
) {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  state.trackFilters = {
    allTypes: ref(['root', 'child', 'leaf']),
    checkedIDs: ref(tracks.map(({ id }) => id)),
    filteredAnnotations: ref(filtered),
    hierarchyActive: ref(hierarchyActive),
    checkedTypes: ref(['root', 'child']),
    annotationIdsBelowThreshold: vi.fn(() => [3]),
  };
  state.cameraStore = {
    camMap: ref(new Map([['singleCam', {
      trackStore: {
        getPossible: (id: number) => byId.get(id),
        intervalTree: { search: () => [] },
      },
    }]])),
    getTrackProjection: (id: number) => byId.get(id),
    getAnyPossibleTrack: (id: number) => byId.get(id),
  };
  const wrapper = shallowMount(TrackList, {
    props: {
      compact: true,
      newTrackMode: 'Track',
      newTrackType: 'unknown',
      hotkeysDisabled: false,
    },
  });
  return { wrapper, vm: wrapper.vm as unknown as InstanceType<typeof TrackList> };
}

describe('TrackList hierarchy display', () => {
  it.each([
    ['monotone leaf', [['root', 0.9], ['child', 0.8], ['leaf', 0.7]], 2, 'leaf'],
    ['non-monotone leaf', [['root', 0.2], ['child', 0.9], ['leaf', 0.6]], 2, 'leaf'],
    ['unchecked-leaf roll-up', [['root', 0.9], ['child', 0.8], ['leaf', 0.7]], 1, 'child'],
  ] as [string, [string, number][], number, string][])(
    'passes the context-selected type, confidence index, and color for %s',
    (_name, pairs, pairIndex, expectedType) => {
      const track = new Track(1, {
        confidencePairs: pairs,
        features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
      });
      const { wrapper } = mountList([track], [pairIndex]);
      const listView = wrapper.findComponent({ name: 'BottomBarTrackListView' });
      const items = listView.props('virtualListItems') as unknown[];
      const getItemProps = listView.props('getItemProps') as (item: unknown) => Record<string, unknown>;
      expect(getItemProps(items[0])).toMatchObject({
        trackType: expectedType,
        displayPairIndex: pairIndex,
        color: `color:${expectedType}`,
      });
    },
  );

  it('sorts hierarchy confidence by the context pair and flat confidence by pair zero', async () => {
    const first = new Track(1, {
      confidencePairs: [['root', 0.9], ['leaf', 0.4]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const second = new Track(2, {
      confidencePairs: [['root', 0.5], ['leaf', 0.8]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const { wrapper, vm } = mountList([first, second], [1, 1]);
    vm.handleSort('confidence');
    expect(vm.filteredTracks.map(({ annotation }) => annotation.id)).toEqual([2, 1]);

    state.trackFilters.hierarchyActive.value = false;
    await nextTick();
    expect(vm.filteredTracks.map(({ annotation }) => annotation.id)).toEqual([1, 2]);
    const listView = wrapper.findComponent({ name: 'BottomBarTrackListView' });
    const items = listView.props('virtualListItems') as unknown[];
    const getItemProps = listView.props('getItemProps') as (item: unknown) => Record<string, unknown>;
    expect(getItemProps(items[0])).toMatchObject({ displayPairIndex: 0 });
  });

  it('lists interpolated tracks when filtering by frame, but not tracks in a gap', () => {
    const settings = clientSettings.trackSettings.trackListSettings;
    const before = settings.filterDetectionsByFrame;
    state.frame = 3;
    try {
      const tracks = [true, false].map((interpolate, index) => {
        const features: Feature[] = [];
        [0, 5].forEach((frame) => {
          features[frame] = {
            frame, bounds: [0, 0, 1, 1], keyframe: true, interpolate,
          };
        });
        return new Track(index + 1, {
          begin: 0, end: 5, confidencePairs: [['leaf', 1]], features,
        });
      });
      settings.filterDetectionsByFrame = true;
      const { vm } = mountList(tracks, [0, 0], false);
      expect(vm.filteredTracks.map(({ annotation }) => annotation.id)).toEqual([1]);
    } finally {
      settings.filterDetectionsByFrame = before;
      state.frame = 0;
    }
  });

  it('renders no row or fake type for an excluded empty hierarchy vector', () => {
    const track = new Track(1, {
      confidencePairs: [],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const annotation = sortedTrack(track);
    const getType = vi.spyOn(annotation, 'getType');

    const { wrapper } = mountList([track], [-1], true, [{
      annotation,
      context: { confidencePairIndex: -1 },
    }]);
    const listView = wrapper.findComponent({ name: 'BottomBarTrackListView' });
    expect(listView.props('virtualListItems')).toEqual([]);
    expect(getType).not.toHaveBeenCalled();
  });
});

describe('TrackList sorting', () => {
  function tracksFor() {
    const make = (id: number, begin: number, pairs: [string, number][], notes?: string[]) => Track.fromJSON({
      id,
      begin,
      end: begin,
      meta: {},
      attributes: {},
      confidencePairs: pairs,
      features: [{
        frame: begin, bounds: [0, 0, 1, 1], keyframe: true, notes,
      }],
    });
    return [
      make(1, 5, [['root', 0.5]], ['b']),
      make(2, 1, [['child', 0.9]], ['a']),
      make(3, 3, [['root', 0.2]]),
    ];
  }

  // A new key sorts descending; 'id' is already the key, so selecting it flips it to descending.
  it.each([
    ['id', [3, 2, 1]],
    ['start', [1, 3, 2]],
    ['confidence', [2, 1, 3]],
    ['type', [1, 3, 2]],
  ])('sorts by %s from the filtered entries without building projections', (key, expected) => {
    const { vm } = mountList(tracksFor(), [0, 0, 0], false);
    const projection = vi.spyOn(state.cameraStore, 'getTrackProjection');
    vm.handleSort(key as Parameters<typeof vm.handleSort>[0]);
    expect(vm.filteredTracks.map(({ annotation }) => annotation.id)).toEqual(expected);
    expect(projection).not.toHaveBeenCalled();
  });

  it('reads notes from the projections', () => {
    const { vm } = mountList(tracksFor(), [0, 0, 0], false);
    vm.handleSort('notes');
    // Descending: tracks without notes first, then 'b', then 'a'.
    expect(vm.filteredTracks.map(({ annotation }) => annotation.id)).toEqual([3, 1, 2]);
  });
});

describe('TrackList delete of every listed track', () => {
  function mountTwo() {
    const tracks = [1, 2].map((id) => new Track(id, {
      confidencePairs: [['root', 0.9]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    }));
    state.removeTrack.mockClear();
    return mountList(tracks, [0, 0], false);
  }
  type ListVm = {
    data: { showDeleteAll: boolean; deleteAllScope: string };
    multiDelete: () => Promise<void>;
    confirmDeleteAll: () => void;
  };

  it.each([
    ['above', [[1, 2]], 0],
    ['below', [[3]], 1],
    ['all', [[1, 2, 3]], 1],
  ] as [string, number[][], number][])('asks for the threshold scope and applies %s', async (scope, removed, belowCalls) => {
    const vm = mountTwo().vm as unknown as ListVm;
    await vm.multiDelete();
    expect(vm.data.showDeleteAll).toBe(true);
    expect(vm.data.deleteAllScope).toBe('all');
    vm.data.deleteAllScope = scope;
    vm.confirmDeleteAll();
    expect(vm.data.showDeleteAll).toBe(false);
    expect(state.removeTrack.mock.calls.map(([ids]) => ids)).toEqual(removed);
    const below = state.trackFilters.annotationIdsBelowThreshold;
    expect(below).toHaveBeenCalledTimes(belowCalls);
    if (belowCalls) expect(below).toHaveBeenCalledWith(['root', 'child']);
  });

  it('keeps the plain confirmation for a partial selection', async () => {
    const vm = mountTwo().vm as unknown as ListVm;
    state.trackFilters.checkedIDs.value = [1];
    await vm.multiDelete();
    expect(vm.data.showDeleteAll).toBe(false);
  });
});
