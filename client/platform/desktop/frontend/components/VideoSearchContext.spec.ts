// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file -- lightweight Vuetify test doubles */
import { mount, shallowMount, toArray } from 'vue-media-annotator/testing/testUtils';
import {
  defineComponent, h, reactive, ref,
} from 'vue';
import { videoSearchListIndexes } from '../api';
import VideoSearchContext from './VideoSearchContext.vue';
import { takeQueryLaunch } from '../queryLaunch';

const mocks = vi.hoisted(() => ({
  search: null as unknown,
  push: vi.fn(async (location: unknown) => location),
  cameraStore: {} as unknown,
  selectedTrackId: null as number | null,
}));
vi.mock('vue-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue-router')>(),
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock('../api', () => ({ videoSearchListIndexes: vi.fn() }));
vi.mock('../useVideoSearch', () => ({ useVideoSearch: () => mocks.search }));
vi.mock('../useSearchChips', () => ({ createSearchChips: () => ({ chips: ref({}), dispose: vi.fn() }) }));
vi.mock('../store/jobs', () => ({ runningJobs: ref([]) }));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: vi.fn() }) }));
vi.mock('vue-media-annotator/provides', () => ({
  useCameraStore: () => mocks.cameraStore,
  useHandler: () => ({}),
  useSelectedCamera: () => ref('left'),
  useSelectedTrackId: () => ref(mocks.selectedTrackId),
  useTime: () => ({ frame: ref(0) }),
}));
vi.mock('./VideoSearchResultsGrid.vue', () => ({ default: {} }));

// Stubs that keep their slot text and classes, so assertions can read button labels.
const slotStub = (tag: string) => defineComponent({
  inheritAttrs: false,
  setup(_props, { slots, attrs }) {
    return () => h(tag, { class: attrs.class }, slots.default?.());
  },
});
const stubs = {
  'v-btn': slotStub('button'),
  'v-alert': slotStub('div'),
  'v-select': defineComponent({ setup: () => () => h('div', { class: 'v-select-stub' }) }),
  'v-divider': true,
  'v-progress-linear': true,
};

it.each([0, 2])('offers index creation on the Query Datasets page with %s indexes', async (count) => {
  mocks.search = {
    datasetId: 'current-sequence',
    state: reactive({
      installed: true, status: { datasetCount: count }, results: [], busy: null, selectedStream: null,
    }),
    refreshStatus: vi.fn(),
    selectIndex: vi.fn(),
  };
  vi.mocked(videoSearchListIndexes).mockResolvedValue([
    {
      name: 'Alpha', datasetId: 'a', streamName: 'a-stream', method: 'detections',
    },
    {
      name: 'Beta', datasetId: 'b', streamName: 'b-stream', method: 'detections',
    },
  ]);
  const wrapper = mount(VideoSearchContext, { global: { stubs } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const link = toArray(wrapper.findAll('button')).find((button) => button.text().includes(count ? 'Build a new index' : 'Create index'));
  expect(link).toBeDefined();
  expect((wrapper.vm as unknown as { buildLocation: unknown }).buildLocation).toEqual({
    name: 'query', query: { datasetIds: 'current-sequence', view: 'datasets' },
  });
  expect(wrapper.findAll('.v-select-stub').length).toBe(count ? 1 : 0);
  expect(wrapper.text()).not.toContain('Add to index');
  expect(wrapper.text()).not.toContain('Remove');
  if (count) {
    expect((wrapper.vm as unknown as { indexChoices: unknown }).indexChoices).toEqual([
      { title: 'All indexed sequences', value: '' },
      { title: 'Alpha', value: 'a-stream' },
      { title: 'Beta', value: 'b-stream' },
    ]);
  } else expect(wrapper.text()).toContain('No search index is available yet');
  wrapper.unmount();
});

it('launches an image query on the Query page without querying or rendering results in the sidebar', async () => {
  const queryFromImage = vi.fn();
  mocks.search = {
    datasetId: 'current',
    state: reactive({
      installed: true, status: { datasetCount: 1 }, selectedStream: 'a-stream', results: [], busy: null,
    }),
    refreshStatus: vi.fn(),
    selectIndex: vi.fn(),
    queryFromImage,
  };
  window.diveDesktop = { showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/image.jpg'] })) } as never;
  const wrapper = mount(VideoSearchContext, { global: { stubs } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await (wrapper.vm as unknown as { queryFromImageFile(): Promise<void> }).queryFromImageFile();
  const location = mocks.push.mock.calls.at(-1)?.[0] as unknown as { name: string; query: { launch: string } };
  expect(location.name).toBe('query');
  expect(takeQueryLaunch(location.query.launch)).toMatchObject({ imagePath: '/image.jpg', streamName: 'a-stream' });
  expect(takeQueryLaunch(location.query.launch)).toBeUndefined();
  expect(queryFromImage).not.toHaveBeenCalled();
  expect(wrapper.find('.results-list').exists()).toBe(false);
  expect(wrapper.findAll('.query-launch-button')).toHaveLength(4);
  wrapper.unmount();
});

it('launches a whole-track query with frames sampled along the selected track', async () => {
  mocks.selectedTrackId = 3;
  mocks.cameraStore = {
    getTrack: () => ({
      featureIndex: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      getFeature: (f: number) => [{ bounds: [f, f, f + 5, f + 5] }],
    }),
  };
  mocks.search = {
    datasetId: 'current',
    state: reactive({
      installed: true, status: { datasetCount: 1 }, selectedStream: null, results: [], busy: null,
    }),
    refreshStatus: vi.fn(),
    selectIndex: vi.fn(),
    exemplarImageForFrame: vi.fn(async (f: number) => `/f${f}.png`),
  };
  vi.mocked(videoSearchListIndexes).mockResolvedValue([{
    name: 'Alpha', datasetId: 'a', streamName: 'a-stream', method: 'detections',
  }]);
  const wrapper = shallowMount(VideoSearchContext, { global: { stubs: ['v-btn', 'v-select', 'v-divider', 'v-alert', 'v-progress-linear'] } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  await (wrapper.vm as unknown as { queryFromWholeTrack(): Promise<void> }).queryFromWholeTrack();
  const location = mocks.push.mock.calls.at(-1)?.[0] as unknown as { query: { launch: string } };
  const launch = takeQueryLaunch(location.query.launch);
  expect(launch?.exemplars?.map((e) => e.imagePath)).toEqual(
    ['/f0.png', '/f2.png', '/f4.png', '/f5.png', '/f7.png', '/f9.png'],
  );
  expect(launch).toMatchObject({ imagePath: '/f0.png', box: [0, 0, 5, 5] });
  wrapper.unmount();
  mocks.selectedTrackId = null;
  mocks.cameraStore = {};
});
