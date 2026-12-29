// @vitest-environment jsdom
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type { DatasetConfig } from 'dive-common/apispec';
import { createReviewService, ReviewService } from 'dive-common/use/useReview';
import ReviewStatisticsPanel from './ReviewStatisticsPanel.vue';

const mocks = vi.hoisted(() => ({ review: null as unknown }));
vi.mock('dive-common/use/useReview', async (original) => ({
  ...await original<typeof import('dive-common/use/useReview')>(),
  useReview: () => mocks.review,
}));
vi.mock('dive-common/review/frameSource', () => ({ createFrameSource: () => null }));

const track = (id: number, type: string, begin: number, end: number) => ({
  id, begin, end, confidencePairs: [[type, 1]], attributes: {}, features: [],
});
const TRACKS: Record<string, unknown[]> = {
  reef: [track(0, 'fish', 0, 9), track(1, 'fish', 5, 9), track(2, 'crab', 3, 3)],
  sand: [track(0, 'crab', 0, 1)],
  empty: [],
};
let review: ReviewService;

async function mountPanel() {
  const wrapper = mount(ReviewStatisticsPanel);
  await nextTick();
  return wrapper;
}
beforeEach(async () => {
  review = createReviewService({
    api: {
      loadConfig: async (id: string) => ({
        id, name: id, type: 'image-sequence', fps: 1, imageData: [], createdAt: '', subType: null, multiCamMedia: null,
      } as unknown as DatasetConfig),
      loadDetections: async (id: string) => ({ tracks: TRACKS[id] }),
      saveDetections: async () => undefined,
    } as never,
  });
  mocks.review = review;
  await review.addDatasets(Object.keys(TRACKS));
});
afterEach(() => review.dispose());

const names = (wrapper: Awaited<ReturnType<typeof mountPanel>>) => wrapper.findAll('.dataset-name').map((name) => name.text());

it('jumps from a category to the datasets that have it, and opens one at its Max N frame', async () => {
  const wrapper = await mountPanel();
  await wrapper.findAll('[data-testid="statistics-category"]').find((link) => link.text() === 'fish')!.trigger('click');
  expect(names(wrapper)).toEqual(['reef']);
  const chips = wrapper.findAll('[data-testid="statistics-type-chip"]');
  expect(chips).toHaveLength(1);
  expect(chips[0].text()).toContain('2 : 2');
  await chips[0].trigger('click');
  expect(wrapper.emitted('open-dataset')).toEqual([['reef', 5]]);
  wrapper.unmount();
});

it('hides empty datasets until asked, and sorts by track count or Max N', async () => {
  review.statisticsView.table = 'datasets';
  const wrapper = await mountPanel();
  expect(names(wrapper)).toEqual(['reef', 'sand']);
  review.statisticsView.showEmpty = true;
  review.statisticsView.sortBy = [{ key: 'maxN', order: 'asc' }];
  await nextTick();
  expect(names(wrapper)).toEqual(['empty', 'sand', 'reef']);
  wrapper.unmount();
});

it('builds a timeline only once its dataset is expanded', async () => {
  review.statisticsView.table = 'datasets';
  const wrapper = await mountPanel();
  expect(wrapper.find('[data-testid="statistics-timeline"]').exists()).toBe(false);
  await wrapper.find('[data-testid="statistics-timeline-toggle"]').trigger('click');
  expect(wrapper.findAll('[data-testid="statistics-timeline"]')).toHaveLength(1);
  expect(review.statisticsView.expanded).toEqual(['reef']);
  wrapper.unmount();
});

it('shows the capture time a dataset name gives, whatever the local time zone', async () => {
  TRACKS.rov_20260622_233000 = [track(0, 'crab', 0, 1)];
  await review.addDataset('rov_20260622_233000');
  review.statisticsView.table = 'datasets';
  const wrapper = await mountPanel();
  const expected = new Date(Date.UTC(2026, 5, 22, 23, 30)).toLocaleString(undefined, { timeZone: 'UTC' });
  expect(wrapper.text()).toContain(expected);
  wrapper.unmount();
  delete TRACKS.rov_20260622_233000;
});
