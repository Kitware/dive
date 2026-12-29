import { enableAutoUnmount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import StopTrainingButton from './StopTrainingButton.vue';

const mocks = vi.hoisted(() => ({ prompt: vi.fn(), stopTraining: vi.fn() }));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: mocks.prompt }) }));
vi.mock('platform/web-girder/api', () => ({ stopTraining: mocks.stopTraining }));
enableAutoUnmount(afterEach);

const running = {
  _id: 'job1', title: 'Training', status: 2, dive_stop_supported: true,
};

function mountButton(job: Record<string, unknown> = running) {
  const wrapper = shallowMount(StopTrainingButton, { props: { job } });
  return { wrapper, vm: wrapper.vm as unknown as { visible: boolean; stop: () => Promise<void> } };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('StopTrainingButton', () => {
  it('shows only for a running job whose trainer can stop early', () => {
    expect(mountButton().vm.visible).toBe(true);
    expect(mountButton({ ...running, status: 3 }).vm.visible).toBe(false);
    expect(mountButton({ ...running, dive_stop_supported: undefined }).vm.visible).toBe(false);
  });

  it('leaves the job running when declined', async () => {
    mocks.prompt.mockResolvedValue(false);
    const { wrapper, vm } = mountButton();
    await vm.stop();
    expect(mocks.stopTraining).not.toHaveBeenCalled();
    expect(wrapper.emitted('changed')).toBeUndefined();
  });

  it('stops the job when confirmed', async () => {
    mocks.prompt.mockResolvedValue(true);
    const { wrapper, vm } = mountButton();
    await vm.stop();
    expect(mocks.stopTraining).toHaveBeenCalledWith('job1');
    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted('changed')).toHaveLength(1);
  });

  it('shows why the server refused', async () => {
    const message = 'Only a running training job can be stopped early';
    mocks.prompt.mockResolvedValue(true);
    mocks.stopTraining.mockRejectedValue(Object.assign(new Error('400'), {
      isAxiosError: true, response: { data: { message } },
    }));
    const { wrapper, vm } = mountButton();
    await vm.stop();
    expect(mocks.prompt).toHaveBeenLastCalledWith(expect.objectContaining({ text: message }));
    expect(wrapper.emitted('changed')).toHaveLength(1);
  });
});
