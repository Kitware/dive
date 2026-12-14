import { ref } from 'vue';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import Track from '../../../track';
import SideBarTrackItemView from './SideBarTrackItemView.vue';

const state = vi.hoisted(() => ({
  assignTrackType: vi.fn(),
  setTrackNotes: vi.fn(),
}));

vi.mock('../../../provides', () => ({
  useHandler: () => ({ trackSeek: vi.fn(), removeTrack: vi.fn() }),
  useReadOnlyMode: () => ref(false),
  useTrackFilters: () => ({
    allTypes: ref(['root', 'leaf']),
    hierarchyIndex: ref(undefined),
    updateCheckedId: vi.fn(),
  }),
  useCameraStore: () => ({
    camMap: ref(new Map([['singleCam', {}]])),
    assignTrackType: state.assignTrackType,
    setTrackNotes: state.setTrackNotes,
  }),
  useTrackStyleManager: () => ({ typeStyling: ref({}) }),
}));

function mountRow(props: Record<string, unknown>) {
  const wrapper = shallowMount(SideBarTrackItemView, { props, global: { directives: { mousetrap: {} } } });
  return { wrapper, vm: wrapper.vm };
}

describe('SideBarTrackItemView classification editing', () => {
  beforeEach(() => vi.clearAllMocks());

  it('routes assignment through the logical-track command', () => {
    const track = new Track(1, {
      confidencePairs: [['root', 0.9], ['leaf', 0.7]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const { vm } = mountRow({
      selected: true,
      trackType: 'leaf',
      itemStyle: {},
      color: '#fff',
      track,
      inputValue: true,
      isTrack: true,
      feature: {},
      keyframeDisabled: false,
      frame: 0,
      toggleKeyframe: vi.fn(),
      clickToggleInterpolation: vi.fn(),
      toggleInterpolation: vi.fn(),
      toggleAllInterpolation: vi.fn(),
      gotoPrevious: vi.fn(),
      gotoNext: vi.fn(),
      editing: false,
    });
    vm.setTrackType('new leaf');

    expect(state.assignTrackType).toHaveBeenCalledWith(1, 'new leaf', {
      hierarchyIndex: undefined,
      replaceType: 'leaf',
    });
  });

  it('routes notes through the logical-track command', () => {
    const track = new Track(1, {
      begin: 0,
      end: 0,
      confidencePairs: [['root', 0.9]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const { vm } = mountRow({
      selected: true,
      trackType: 'root',
      itemStyle: {},
      color: '#fff',
      track,
      inputValue: true,
      isTrack: false,
      feature: {},
      keyframeDisabled: true,
      frame: 0,
      toggleKeyframe: vi.fn(),
      clickToggleInterpolation: vi.fn(),
      toggleInterpolation: vi.fn(),
      toggleAllInterpolation: vi.fn(),
      gotoPrevious: vi.fn(),
      gotoNext: vi.fn(),
      editing: false,
    });
    vm.editNotesValue = ' reviewed ';
    vm.saveNotes();

    expect(state.setTrackNotes).toHaveBeenCalledWith(1, 'reviewed');
  });
});
