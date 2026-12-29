import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import { h, nextTick } from 'vue';
import type { NavigationGuard } from 'vue-router';
import type { DatasetConfig } from 'dive-common/apispec';
import type { ReviewService } from 'dive-common/use/useReview';
import { holdReviewSession, takeReviewSession } from 'dive-common/review/reviewSession';
import ReviewPage from './ReviewPage.vue';

const mocks = vi.hoisted(() => ({
  guard: null as NavigationGuard | null,
  loadDetections: vi.fn(),
  saveDetections: vi.fn(async () => undefined),
}));
vi.mock('vue-router', () => ({
  onBeforeRouteLeave: (guard: NavigationGuard) => { mocks.guard = guard; },
}));
vi.mock('dive-common/apispec', () => ({
  useApi: () => ({
    loadConfig: async (id: string) => ({
      id,
      name: id,
      type: 'image-sequence',
      fps: 1,
      imageData: [],
      videoUrl: undefined,
      createdAt: '',
      subType: null,
      multiCamMedia: null,
    } as DatasetConfig),
    loadDetections: mocks.loadDetections,
    saveDetections: mocks.saveDetections,
  }),
}));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: vi.fn() }) }));
vi.mock('dive-common/store/settings', () => ({
  clientSettings: { autoSaveSettings: { enabled: false, delaySeconds: 60 }, typeSettings: {} },
}));
vi.mock('dive-common/review/frameSource', () => ({ createFrameSource: () => null }));
vi.mock('dive-common/components/UserSettingsDialog.vue', () => ({ default: {} }));
vi.mock('./ReviewDatasetsPanel.vue', () => ({ default: {} }));
vi.mock('./ReviewGrid.vue', () => ({ default: {} }));
vi.mock('./ReviewGridControls.vue', () => ({ default: {} }));
vi.mock('./ReviewCell.vue', () => ({ default: {} }));

interface PageState {
  review: ReviewService;
  grid: { page: { value: number }; goToPage(page: number): void };
  deleteEntry(entry: ReviewService['entries']['value'][number]): void;
  view: 'results' | 'datasets' | 'statistics';
  setView(view: 'statistics'): void;
  resolveLeave(choice: 'save' | 'discard' | 'cancel'): void;
  leaveDialog: boolean;
}

function mountPage(propsData = {}) {
  // Exercise the real setup/lifecycle and guard, without rendering Vuetify/media.
  return shallowMount({ ...ReviewPage, render: () => h('div') }, { props: propsData });
}

beforeEach(() => {
  takeReviewSession()?.review.dispose();
  mocks.loadDetections.mockReset().mockResolvedValue({
    tracks: [{
      id: 1,
      begin: 0,
      end: 0,
      confidencePairs: [['fish', 0.9]],
      attributes: {},
      features: [{ frame: 0, keyframe: true, bounds: [0, 0, 10, 10] }],
    }],
    groups: [],
    sets: [],
    version: 2,
  });
});

it('stays mounted with pending edits when Discard and Leave fails', async () => {
  const wrapper = mountPage();
  const page = wrapper.vm as unknown as PageState;
  await page.review.addDataset('a');
  page.review.assignType(page.review.items.value[0], 'shark');
  mocks.loadDetections.mockRejectedValue(new Error('offline'));
  const next = vi.fn();
  const navigation = mocks.guard!({} as never, {} as never, next);
  expect(page.leaveDialog).toBe(true);
  page.resolveLeave('discard');
  await navigation;
  expect(next).toHaveBeenCalledWith(false);
  expect(page.review.pendingCount.value).toBe(1);
  expect(page.review.error.value).toContain('Could not discard');
  wrapper.unmount();
});

it('refreshes data and guards edits after leaving and remounting Review', async () => {
  const first = mountPage();
  const original = first.vm as unknown as PageState;
  await original.review.addDataset('a');
  await mocks.guard!({} as never, {} as never, vi.fn());
  first.unmount();
  const second = mountPage();
  const resumed = second.vm as unknown as PageState;
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  expect(resumed.review).toBe(original.review);
  expect(mocks.loadDetections).toHaveBeenCalledTimes(2);
  resumed.review.assignType(resumed.review.items.value[0], 'shark');
  expect(resumed.review.pendingCount.value).toBe(1);
  const next = vi.fn();
  const navigation = mocks.guard!({} as never, {} as never, next);
  expect(resumed.leaveDialog).toBe(true);
  resumed.resolveLeave('cancel');
  await navigation;
  expect(next).toHaveBeenCalledWith(false);
  second.unmount();
});

it("does not resume another web account's annotations", async () => {
  const first = mountPage({ sessionOwner: 'alice' });
  const original = first.vm as unknown as PageState;
  await original.review.addDataset('private');
  await mocks.guard!({} as never, {} as never, vi.fn());
  first.unmount();
  const dispose = vi.spyOn(original.review, 'dispose');
  const second = mountPage({ sessionOwner: 'bob' });
  const fresh = second.vm as unknown as PageState;
  expect(fresh.review).not.toBe(original.review);
  expect(fresh.review.datasets.value).toEqual([]);
  expect(dispose).toHaveBeenCalledOnce();
  second.unmount();
});

it('disposes the active review instead of parking it on logout', async () => {
  const wrapper = mountPage({ sessionOwner: 'alice' });
  const page = wrapper.vm as unknown as PageState;
  await page.review.addDataset('private');
  page.review.assignType(page.review.items.value[0], 'shark');
  await wrapper.setProps({ retainSession: false });
  const next = vi.fn();
  await mocks.guard!({} as never, {} as never, next);
  expect(next).toHaveBeenCalledWith();
  expect(page.leaveDialog).toBe(false);
  const dispose = vi.spyOn(page.review, 'dispose');
  wrapper.unmount();
  expect(dispose).toHaveBeenCalledOnce();
  expect(takeReviewSession()).toBeNull();
});

it('keeps the current page when an entry is deleted and returns to the first on a new query', async () => {
  const tracks = Array.from({ length: 25 }, (_, id) => ({
    id,
    begin: 0,
    end: 0,
    confidencePairs: [['fish', 0.9]],
    attributes: {},
    features: [{ frame: 0, keyframe: true, bounds: [0, 0, 10, 10] }],
  }));
  mocks.loadDetections.mockResolvedValue({
    tracks, groups: [], sets: [], version: 2,
  });
  const wrapper = mountPage();
  const page = wrapper.vm as unknown as PageState;
  await page.review.addDataset('a');
  await nextTick();
  page.grid.goToPage(1);
  await nextTick();
  expect(page.grid.page.value).toBe(1);
  page.deleteEntry(page.review.entries.value[20]);
  await nextTick();
  expect(page.review.entries.value).toHaveLength(24);
  expect(page.grid.page.value).toBe(1);
  page.review.runQuery();
  await nextTick();
  expect(page.grid.page.value).toBe(0);
  wrapper.unmount();
});

async function settlePage() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

it('opens straight on Results while a library selection loads', async () => {
  let release: () => void = () => {};
  mocks.loadDetections.mockReturnValueOnce(new Promise((resolve) => {
    release = () => resolve({
      tracks: [], groups: [], sets: [], version: 2,
    });
  }));
  const wrapper = mountPage({ initialDatasetIds: ['a'] });
  const page = wrapper.vm as unknown as PageState & { opening: boolean };
  expect(page.view).toBe('results');
  expect(page.opening).toBe(true);
  await settlePage();
  expect(page.view).toBe('results');
  expect(page.opening || page.review.loading.value).toBe(true);
  release();
  await settlePage();
  expect(page.opening).toBe(false);
  expect(page.review.loading.value).toBe(false);
  expect(page.view).toBe('results');
  wrapper.unmount();
});

it('opens the current sequence alone in Results on the first Review visit', async () => {
  const wrapper = mountPage({ fallbackDatasetId: 'current' });
  const page = wrapper.vm as unknown as PageState;
  await settlePage();
  expect(page.review.datasets.value.map((d) => d.id)).toEqual(['current']);
  expect(page.view).toBe('results');
  wrapper.unmount();
});

it.each(['untouched', 'selected', 'cleared'])('seeds any empty previous selection (%s)', async (selection) => {
  const first = mountPage();
  const original = first.vm as unknown as PageState;
  await settlePage();
  if (selection !== 'untouched') await original.review.addDataset('prior');
  if (selection === 'cleared') original.review.removeDataset('prior');
  await mocks.guard!({} as never, {} as never, vi.fn());
  first.unmount();
  const second = mountPage({ fallbackDatasetId: 'current' });
  const page = second.vm as unknown as PageState;
  await settlePage();
  expect(page.review).toBe(original.review);
  const expected = { untouched: ['current'], selected: ['prior'], cleared: ['current'] };
  expect(page.review.datasets.value.map((d) => d.id)).toEqual(expected[selection as keyof typeof expected]);
  expect(page.view).toBe('results');
  second.unmount();
});

it('preserves explicit Library selections over the current sequence fallback', async () => {
  const wrapper = mountPage({ initialDatasetIds: ['library'], fallbackDatasetId: 'current' });
  const page = wrapper.vm as unknown as PageState;
  await settlePage();
  expect(page.review.datasets.value.map((d) => d.id)).toEqual(['library']);
  expect(page.view).toBe('results');
  wrapper.unmount();
});

it('keeps a plain first Review visit on Datasets', async () => {
  const wrapper = mountPage();
  const page = wrapper.vm as unknown as PageState;
  await settlePage();
  expect(page.review.datasets.value).toEqual([]);
  expect(page.view).toBe('datasets');
  wrapper.unmount();
});

it('repopulates a cleared list when returning from the same sequence that started Review', async () => {
  const first = mountPage({ fallbackDatasetId: 'current' });
  await settlePage();
  const original = first.vm as unknown as PageState;
  original.review.removeDataset('current');
  await mocks.guard!({} as never, {} as never, vi.fn());
  first.unmount();
  const second = mountPage({ fallbackDatasetId: 'current' });
  await settlePage();
  const page = second.vm as unknown as PageState;
  expect(page.review.datasets.value.map((dataset) => dataset.id)).toEqual(['current']);
  expect(page.view).toBe('results');
  second.unmount();
});

it('loads queued datasets on Statistics and updates counts after edits, deletion, and removal', async () => {
  const wrapper = mountPage({ retainSession: false });
  const page = wrapper.vm as unknown as PageState;
  await page.review.addDataset('stats', undefined, { defer: true });
  expect(page.review.statistics.value.trackCount).toBe(0);
  page.setView('statistics');
  await page.review.ensureLoaded('stats');
  expect(page.view).toBe('statistics');
  expect(page.review.statistics.value.categories[0]).toMatchObject({ name: 'fish', count: 1 });
  const item = page.review.items.value[0];
  page.review.assignType(item, 'shark');
  expect(page.review.statistics.value.categories[0]).toMatchObject({ name: 'shark', count: 1 });
  page.review.query.threshold = 1;
  page.review.query.type = 'absent';
  page.review.runQuery();
  expect(page.review.statistics.value.trackCount).toBe(1);
  page.review.deleteTrack(item);
  expect(page.review.statistics.value.trackCount).toBe(0);
  page.review.removeDataset('stats');
  expect(page.review.statistics.value.sequences).toHaveLength(0);
  wrapper.unmount();
});

it('opens a sequence from Statistics in a new tab, and from Datasets in place', async () => {
  const wrapper = mountPage({ retainSession: false });
  const page = wrapper.vm as unknown as PageState & {
    openDataset(id: string, frame?: number): void;
    openFromStatistics(id: string, frame?: number): void;
  };
  page.openFromStatistics('stats', 0);
  page.openFromStatistics('stats');
  page.openDataset('stats');
  expect(wrapper.emitted('open-viewer')).toEqual([['stats', { frame: 0 }, true], ['stats', {}, true], ['stats', {}]]);
  wrapper.unmount();
});

it('returns to Statistics after visiting a sequence viewer', async () => {
  const first = mountPage();
  const page = first.vm as unknown as PageState;
  await page.review.addDataset('stats');
  page.setView('statistics');
  holdReviewSession({
    review: page.review, view: 'statistics', page: 0, datasetKey: '',
  });
  first.unmount();
  const second = mountPage({ retainSession: false });
  expect((second.vm as unknown as PageState).view).toBe('statistics');
  await nextTick();
  second.unmount();
});

describe('datasets opened in other tabs', () => {
  type TabsPage = PageState & {
    openFromStatistics(id: string): Promise<void>;
    savedElsewhere: Set<string>;
  };
  function mountWithTabs() {
    let announce: (id: string) => void = () => undefined;
    const stop = vi.fn();
    const wrapper = mountPage({
      retainSession: false,
      viewerTabs: true,
      watchOtherSaves: (callback: typeof announce) => { announce = callback; return stop; },
    });
    return {
      wrapper, page: wrapper.vm as unknown as TabsPage, announce: (id: string) => announce(id), stop,
    };
  }
  beforeEach(() => { vi.useFakeTimers(); mocks.saveDetections.mockClear(); });
  afterEach(() => { vi.useRealTimers(); });

  it('settles unsaved edits before opening a dataset in a new tab', async () => {
    const { wrapper, page } = mountWithTabs();
    await page.review.addDataset('a');
    page.review.assignType(page.review.items.value[0], 'shark');

    const stayed = page.openFromStatistics('a');
    expect(page.leaveDialog).toBe(true);
    page.resolveLeave('cancel');
    await stayed;
    expect(wrapper.emitted('open-viewer')).toBeUndefined();
    expect(page.review.pendingCount.value).toBe(1);

    const saved = page.openFromStatistics('a');
    page.resolveLeave('save');
    await saved;
    expect(mocks.saveDetections).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('open-viewer')).toEqual([['a', {}, true]]);
    wrapper.unmount();
  });

  it('reloads a dataset saved in another tab, and ignores the ones it does not hold', async () => {
    const {
      wrapper, page, announce, stop,
    } = mountWithTabs();
    await page.review.addDataset('a');
    mocks.loadDetections.mockClear();
    announce('unrelated');
    announce('a');
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.loadDetections.mock.calls).toEqual([['a']]);
    expect(page.savedElsewhere.size).toBe(0);
    wrapper.unmount();
    expect(stop).toHaveBeenCalled();
  });

  it('keeps unsaved edits when another tab saves, and reloads once they are settled', async () => {
    const { wrapper, page, announce } = mountWithTabs();
    await page.review.addDataset('a');
    page.review.assignType(page.review.items.value[0], 'shark');
    mocks.loadDetections.mockClear();
    announce('a');
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.loadDetections).not.toHaveBeenCalled();
    expect(page.review.pendingCount.value).toBe(1);
    expect([...page.savedElsewhere]).toEqual(['a']);
    await page.review.save();
    await vi.advanceTimersByTimeAsync(500);
    expect(mocks.loadDetections).toHaveBeenCalledTimes(1);
    expect(page.savedElsewhere.size).toBe(0);
    wrapper.unmount();
  });
});
