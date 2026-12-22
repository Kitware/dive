// @vitest-environment jsdom
import { shallowMount, MountedWrapper } from 'vue-media-annotator/testing/testUtils';
import type { ComponentPublicInstance } from 'vue';
import type { DesktopJob, TrainingStopState } from 'platform/desktop/constants';
import JobsHistory from './JobsHistory.vue';

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  stopTrainingJob: vi.fn(),
  trainingStopState: vi.fn(),
  history: { value: [] as { job: unknown; truncatedLogs: string[] }[] },
}));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: mocks.prompt }) }));
vi.mock('platform/desktop/frontend/api', () => ({
  cancelJob: vi.fn(),
  readJobLog: vi.fn(),
  stopTrainingJob: mocks.stopTrainingJob,
  trainingStopState: mocks.trainingStopState,
}));
vi.mock('./BrowserLink.vue', () => ({ default: { render: () => null } }));
vi.mock('./NavigationBar.vue', () => ({ default: { render: () => null } }));
vi.mock('../store/dataset', () => ({ datasets: { value: {} } }));
vi.mock('../store/jobs', () => ({
  recentHistory: mocks.history, truncateOutputAtLines: 500, gpuJobQueue: {}, deleteJobs: vi.fn(),
}));

interface HistoryVm extends ComponentPublicInstance {
  stopStates: Record<string, TrainingStopState>;
  stopAndKeepModel(job: DesktopJob): Promise<void>;
}

function mountHistory(): MountedWrapper<HistoryVm> {
  return shallowMount(JobsHistory, { global: { stubs: { 'router-link': true } } }) as MountedWrapper<HistoryVm>;
}

let job: DesktopJob;
beforeEach(() => {
  vi.clearAllMocks();
  job = {
    key: 'train', jobType: 'training', title: 'fish', pid: 7, exitCode: null, datasetIds: [], args: {}, startTime: new Date(),
  } as unknown as DesktopJob;
  mocks.history.value = [{ job, truncatedLogs: [] }];
  const state = { supported: true, requested: false };
  mocks.trainingStopState.mockImplementation(async () => ({ ...state }));
  mocks.stopTrainingJob.mockImplementation(async () => { state.requested = true; });
});

it('leaves the training alone when the confirmation is declined', async () => {
  mocks.prompt.mockResolvedValue(false);
  const wrapper = mountHistory();
  await wrapper.vm.stopAndKeepModel(job);
  expect(mocks.prompt).toHaveBeenCalledWith(expect.objectContaining({ confirm: true }));
  expect(mocks.stopTrainingJob).not.toHaveBeenCalled();
  wrapper.unmount();
});

it('still shows the request after the page is left and reopened', async () => {
  mocks.prompt.mockResolvedValue(true);
  const first = mountHistory();
  await first.vm.stopAndKeepModel(job);
  expect(mocks.stopTrainingJob).toHaveBeenCalledTimes(1);
  first.unmount();
  const second = mountHistory();
  await vi.waitFor(() => expect(second.vm.stopStates.train?.requested).toBe(true));
  second.unmount();
});

it('does not stop a job that ended while the confirmation was open', async () => {
  mocks.prompt.mockImplementation(async () => {
    job.exitCode = 0;
    return true;
  });
  const wrapper = mountHistory();
  await wrapper.vm.stopAndKeepModel(job);
  expect(mocks.stopTrainingJob).not.toHaveBeenCalled();
  wrapper.unmount();
});
