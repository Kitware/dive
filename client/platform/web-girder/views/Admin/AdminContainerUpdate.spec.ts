import { AxiosError, type AxiosResponse } from 'axios';
import { enableAutoUnmount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import type { ContainerUpdateStatus } from 'platform/web-girder/api/configuration.service';
import AdminContainerUpdate from './AdminContainerUpdate.vue';

const mocks = vi.hoisted(() => ({
  getContainerUpdate: vi.fn(),
  checkContainerUpdates: vi.fn(),
  startContainerUpdate: vi.fn(),
  cancelContainerUpdate: vi.fn(),
}));
vi.mock('platform/web-girder/api/configuration.service', () => mocks);
enableAutoUnmount(afterEach);

const job = { id: 'j1', title: 'Train', type: 'training' };

function status(fields: Partial<ContainerUpdateStatus> = {}): { data: ContainerUpdateStatus } {
  return {
    data: {
      phase: 'idle',
      requestedBy: null,
      requestedAt: null,
      startedAt: null,
      runningJobs: [],
      queuedJobs: 0,
      versions: [],
      problem: null,
      lastResult: null,
      ...fields,
    },
  };
}

function httpError(code: number, message?: string) {
  return new AxiosError(`code ${code}`, undefined, undefined, undefined, {
    status: code, data: { message },
  } as AxiosResponse);
}

type Vm = {
  confirming: boolean;
  restarting: boolean;
  finishedHere: boolean;
  error: string;
  requestUpdate: () => Promise<void>;
  start: (force: boolean) => Promise<void>;
};

async function mountUpdate() {
  const wrapper = shallowMount(AdminContainerUpdate);
  await vi.advanceTimersByTimeAsync(0);
  return { wrapper, vm: wrapper.vm as unknown as Vm };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.getContainerUpdate.mockResolvedValue(status());
  mocks.checkContainerUpdates.mockResolvedValue({ data: {} });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AdminContainerUpdate', () => {
  it('starts right away when no jobs are running', async () => {
    mocks.startContainerUpdate.mockResolvedValue(status({ phase: 'waiting' }));
    const { wrapper, vm } = await mountUpdate();
    await vm.requestUpdate();
    expect(vm.confirming).toBe(false);
    expect(mocks.startContainerUpdate).toHaveBeenCalledWith(false);
    expect(wrapper.emitted('pending')).toEqual([[true]]);
  });

  it('asks first when a job started since the last poll', async () => {
    const { vm } = await mountUpdate();
    mocks.getContainerUpdate.mockResolvedValue(status({ runningJobs: [job] }));
    await vm.requestUpdate();
    expect(vm.confirming).toBe(true);
    expect(mocks.startContainerUpdate).not.toHaveBeenCalled();
  });

  it('keeps following an update while the server restarts, then offers a reload', async () => {
    mocks.getContainerUpdate.mockResolvedValue(status({ phase: 'updating' }));
    const { wrapper, vm } = await mountUpdate();
    mocks.getContainerUpdate.mockRejectedValue(httpError(502));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vm.restarting).toBe(true);
    expect(vm.error).toBe('');
    mocks.getContainerUpdate.mockResolvedValue(status({
      lastResult: {
        status: 'updated', finishedAt: '2026-12-29T00:00:00Z', updated: ['girder'], errors: [],
      },
    }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vm.restarting).toBe(false);
    expect(vm.finishedHere).toBe(true);
    expect(wrapper.emitted('pending')).toEqual([[true], [false]]);
  });

  it.each([
    ['the update moves on', { phase: 'updating' as const, runningJobs: [job] }],
    ['no jobs are left', { phase: 'waiting' as const }],
  ])('closes the open dialog when %s', async (_, fields) => {
    mocks.getContainerUpdate.mockResolvedValue(status({ phase: 'waiting', runningJobs: [job] }));
    const { vm } = await mountUpdate();
    vm.confirming = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vm.confirming).toBe(true);
    mocks.getContainerUpdate.mockResolvedValue(status(fields));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vm.confirming).toBe(false);
  });

  it('looks for newer images at first and after an update, but not during one', async () => {
    const { vm } = await mountUpdate();
    expect(mocks.checkContainerUpdates).toHaveBeenCalledTimes(1);
    mocks.startContainerUpdate.mockResolvedValue(status({ phase: 'waiting' }));
    await vm.start(false);
    expect(mocks.checkContainerUpdates).toHaveBeenCalledTimes(1);
    mocks.getContainerUpdate.mockResolvedValue(status());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mocks.checkContainerUpdates).toHaveBeenCalledTimes(2);
  });

  it('shows why an update could not be requested', async () => {
    mocks.startContainerUpdate.mockRejectedValue(httpError(502, 'Watchtower rejected the API token.'));
    const { vm } = await mountUpdate();
    await vm.start(false);
    expect(vm.error).toBe('Watchtower rejected the API token.');
  });
});
