import { ref } from 'vue';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import Track from 'vue-media-annotator/track';
import BottomPanel from './BottomPanel.vue';

const state = vi.hoisted(() => ({ acceptTrackType: vi.fn() }));

vi.mock('vue-media-annotator/provides', () => ({
  useCameraStore: () => ({ acceptTrackType: state.acceptTrackType }),
  useTrackFilters: () => ({ hierarchyIndex: ref(undefined) }),
}));

describe('BottomPanel track details classification editing', () => {
  beforeEach(() => state.acceptTrackType.mockClear());

  it('routes Accept Correct Type through the logical-track command', () => {
    const track = new Track(1, {
      confidencePairs: [['root', 0.9], ['leaf', 0.7]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1], keyframe: true }],
    });
    const wrapper = shallowMount(BottomPanel, {
      props: {
        sidebarMode: 'bottom',
        controlsCollapsed: false,
        lineChartData: [],
        eventChartData: {},
        groupChartData: {},
        datasetType: 'video',
        isDefaultImage: false,
        clientSettings: {
          trackSettings: { newTrackSettings: { mode: 'Track', type: 'unknown' } },
          typeSettings: { lockTypes: false, showEmptyTypes: false },
        },
        trackFilters: {
          allTypes: ref(['root', 'leaf']),
          hierarchyActive: ref(true),
          importTypes: vi.fn(),
        },
        attributes: [],
        frameRate: 30,
        readonlyState: false,
        disableAnnotationFilters: false,
        promptVisible: () => false,
        confidenceFilters: { default: 0.1 },
        aggregateSeek: vi.fn(),
        trackStyleManager: {},
        bottomRightPanelView: 'details',
        toggleBottomRightPanel: vi.fn(),
        selectedTrackForDetails: track,
        showConfidenceFirst: true,
        showTrackAttributesFirst: true,
        editIndividual: null,
        setEditIndividual: vi.fn(),
        resetEditIndividual: vi.fn(),
        addAttribute: vi.fn(),
        editAttribute: vi.fn(),
        saveThreshold: vi.fn(),
      },
    });
    expect(wrapper.emitted('controls-mounted')?.[0][0]).toBeTruthy();
    wrapper.vm.acceptTrackType('leaf');

    expect(state.acceptTrackType).toHaveBeenCalledWith(1, 'leaf', undefined);
  });
});
