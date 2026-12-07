import { enableAutoUnmount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import Vue from 'vue';
import AdminJobs, { isJobCancelable, JobStatusFilter } from './AdminJobs.vue';

const mocks = vi.hoisted(() => ({
  getRecentJobs: vi.fn(),
  getJobTypesStatus: vi.fn(),
  listeners: {} as Record<string, () => void>,
}));
vi.mock('platform/web-girder/api/admin.service', () => ({
  getRecentJobs: mocks.getRecentJobs,
  getJobTypesStatus: mocks.getJobTypesStatus,
  cancelJob: vi.fn(),
  deleteJob: vi.fn(),
}));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: vi.fn() }) }));
vi.mock('platform/web-girder/plugins/girder', () => ({
  default: {
    $on: (event: string, fn: () => void) => { mocks.listeners[event] = fn; },
    $off: (event: string) => { delete mocks.listeners[event]; },
  },
}));
Vue.config.ignoredElements = [/^v-/];
enableAutoUnmount(afterEach);

/** Let mounted() and its awaited requests settle; works under fake timers. */
async function flushPromises() {
  for (let i = 0; i < 10; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners = {};
  mocks.getJobTypesStatus.mockResolvedValue({ data: { types: ['pipelines'] } });
  mocks.getRecentJobs.mockResolvedValue({ data: [] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AdminJobs status filter', () => {
  it('includes queued and worker data-transfer states in the default filter', async () => {
    shallowMount(AdminJobs);
    await flushPromises();
    const statuses = mocks.getRecentJobs.mock.calls[0][2] as number[];
    expect([...statuses].sort((a, b) => a - b)).toEqual([0, 1, 2, 4, 820, 821, 822, 823]);
  });

  it('maps Running to running plus the worker states', () => {
    expect(JobStatusFilter.Running).toEqual([2, 820, 821, 822, 823]);
    expect(JobStatusFilter.Cancelling).toEqual([824]);
  });

  it('offers cancel only where Girder accepts the transition to canceling', () => {
    [0, 1, 2].forEach((status) => expect(isJobCancelable(status)).toBe(true));
    [3, 4, 5, 820, 821, 822, 823, 824].forEach((status) => expect(isJobCancelable(status)).toBe(false));
  });
});

describe('AdminJobs refresh', () => {
  it('polls while visible, reloads on reconnect, and stops after unmount', async () => {
    vi.useFakeTimers();
    const wrapper = shallowMount(AdminJobs);
    await flushPromises();
    expect(mocks.getRecentJobs).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    expect(mocks.getRecentJobs).toHaveBeenCalledTimes(2);

    mocks.listeners['notifications:connected']();
    expect(mocks.getRecentJobs).toHaveBeenCalledTimes(3);

    wrapper.unmount();
    expect(mocks.listeners['notifications:connected']).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.getRecentJobs).toHaveBeenCalledTimes(3);
  });

  it('keeps the newest result when an older refresh resolves last', async () => {
    let resolveSlow: (value: unknown) => void = () => undefined;
    const wrapper = shallowMount(AdminJobs);
    await flushPromises();
    mocks.getRecentJobs
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockResolvedValueOnce({ data: [{ _id: 'new', status: 2 }] });
    const vm = wrapper.vm as unknown as { getData(): Promise<void>; table: { _id: string }[] };
    const slow = vm.getData();
    await vm.getData();
    resolveSlow({ data: [{ _id: 'old', status: 2 }] });
    await slow;
    expect(vm.table.map((job) => job._id)).toEqual(['new']);
  });
});
