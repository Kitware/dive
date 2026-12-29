import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import { shallowMount } from '@vue/test-utils';
import Query from './Query.vue';
import {
  fitQueryImage, listQueryIndexes, loadQuery, loadQueryRequest, queryJobStatus, removeQuery, submitQuery,
} from '../api/query.service';

const prompt = vi.fn();
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt }) }));
vi.mock('dive-common/apispec', () => ({ useApi: () => ({ loadConfig: vi.fn() }) }));
vi.mock('platform/web-girder/plugins/girder', () => ({ useGirderRest: () => ({ user: { _id: 'me' } }) }));
vi.mock('dive-common/review/frameSource', () => ({
  createFrameSourceRegistry: () => ({ frameSourceFor: vi.fn(), dispose: vi.fn() }),
}));
vi.mock('dive-common/review/chipStore', () => ({
  createChipStore: () => ({
    ensurePrimary: vi.fn(), reset: vi.fn(), chips: {}, failures: {},
  }),
}));
vi.mock('../api/query.service', () => ({
  captureQueryImage: vi.fn(),
  fitQueryImage: vi.fn(),
  listQueryIndexes: vi.fn(),
  loadQuery: vi.fn(),
  loadQueryRequest: vi.fn(),
  queryJobStatus: vi.fn(),
  removeQuery: vi.fn(),
  submitQuery: vi.fn(),
}));
vi.mock('platform/web-girder/api/scoringDatasetPicker', () => ({ pickQueryDataset: vi.fn() }));

const request = {
  operation: 'search' as const, indexIds: ['index'], image: 'png', boxes: [], feedback: [],
};
const artifact = {
  id: 'query',
  operation: 'search' as const,
  name: 'query',
  datasetIds: ['dataset'],
  jobId: 'job',
  ready: false,
};
const tick = () => vi.advanceTimersByTimeAsync(0);

describe('web query job lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    sessionStorage.clear();
    vi.mocked(listQueryIndexes).mockResolvedValue([]);
    vi.mocked(loadQuery).mockResolvedValue(artifact);
    vi.mocked(loadQueryRequest).mockResolvedValue(request);
    vi.mocked(queryJobStatus).mockResolvedValue(2);
    vi.mocked(submitQuery).mockResolvedValue(artifact);
    vi.mocked(fitQueryImage).mockImplementation(async (image, box) => ({ image, box }));
  });
  afterEach(() => { vi.useRealTimers(); });

  it('restores a queued query and keeps search disabled until the job finishes', async () => {
    sessionStorage.setItem('dive-web-query:me', 'query');
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    expect(vm.busy).toBe(true);
    expect(vm.lastRequest).toEqual(request);
    vi.mocked(loadQuery).mockResolvedValue({ ...artifact, response: { results: [] } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(vm.busy).toBe(false);
    wrapper.unmount();
    const calls = vi.mocked(listQueryIndexes).mock.calls.length;
    await vi.advanceTimersByTimeAsync(6000);
    expect(listQueryIndexes).toHaveBeenCalledTimes(calls);
  });

  it('queues refinement with the original exemplar and index snapshots', async () => {
    sessionStorage.setItem('dive-web-query:me', 'query');
    vi.mocked(loadQuery).mockResolvedValue({ ...artifact, response: { results: [] } });
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    vm.marks = { resultA: 'positive', resultB: 'negative' };
    await vm.search(true);
    expect(submitQuery).toHaveBeenCalledWith({
      ...request, feedback: [{ positive: ['resultA'], negative: ['resultB'] }],
    });
    expect(vm.busy).toBe(true);
    wrapper.unmount();
  });

  it('allows retry after a failed job and does not restore another user’s query', async () => {
    sessionStorage.setItem('dive-web-query:other', 'private-query');
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    expect(loadQueryRequest).not.toHaveBeenCalled();
    vm.exemplar = 'data:image/png;base64,png';
    vm.selected = ['index'];
    await vm.search();
    vi.mocked(queryJobStatus).mockResolvedValue(4);
    await vi.advanceTimersByTimeAsync(3000);
    expect(vm.busy).toBe(false);
    expect(vm.statusText(artifact)).toContain('Failed');
    wrapper.unmount();
  });

  it('waits one more poll before reporting a finished job without a result', async () => {
    sessionStorage.setItem('dive-web-query:me', 'query');
    vi.mocked(queryJobStatus).mockResolvedValue(3);
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    expect(vm.busy).toBe(true);
    expect(vm.error).toBe('');
    vi.mocked(loadQuery).mockResolvedValue({ ...artifact, response: { results: [] } });
    await vi.advanceTimersByTimeAsync(3000);
    expect(vm.busy).toBe(false);
    expect(vm.error).toBe('');
    wrapper.unmount();
  });

  it('reports a finished job whose result never appears', async () => {
    sessionStorage.setItem('dive-web-query:me', 'query');
    vi.mocked(queryJobStatus).mockResolvedValue(3);
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    await vi.advanceTimersByTimeAsync(3000);
    expect(vm.busy).toBe(false);
    expect(vm.error).toContain('without a result');
    wrapper.unmount();
  });

  it('polls slowly while nothing is running and promptly after a new search', async () => {
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    expect(listQueryIndexes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9000);
    expect(listQueryIndexes).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6000);
    expect(listQueryIndexes).toHaveBeenCalledTimes(2);
    vm.exemplar = 'data:image/png;base64,png';
    vm.selected = ['index'];
    await vm.search();
    await vi.advanceTimersByTimeAsync(3000);
    expect(listQueryIndexes).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it('removes a failed index only after confirmation', async () => {
    const failed = {
      ...artifact, id: 'index', operation: 'index' as const, jobId: 'index-job',
    };
    vi.mocked(listQueryIndexes).mockResolvedValue([failed]);
    vi.mocked(queryJobStatus).mockResolvedValue(4);
    const wrapper = shallowMount(Query, { global: { stubs: ['router-link'] } });
    const vm = wrapper.vm as unknown as InstanceType<typeof Query>;
    await tick();
    expect(vm.canRemove(failed)).toBe(true);
    vm.selected = ['index'];
    prompt.mockResolvedValueOnce(false);
    await vm.removeIndex(failed);
    expect(removeQuery).not.toHaveBeenCalled();
    prompt.mockResolvedValueOnce(true);
    await vm.removeIndex(failed);
    expect(removeQuery).toHaveBeenCalledWith('index');
    expect(vm.indexes).toEqual([]);
    expect(vm.selected).toEqual([]);
    wrapper.unmount();
  });
});
