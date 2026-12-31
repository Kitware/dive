import { enableAutoUnmount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import AdminUploadedPipelines from './AdminUploadedPipelines.vue';

const mocks = vi.hoisted(() => ({
  getGroups: vi.fn(), getUploadedPipelinesGroup: vi.fn(), putUploadedPipelinesGroup: vi.fn(),
}));
vi.mock('platform/web-girder/api/configuration.service', () => mocks);
enableAutoUnmount(afterEach);

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

type Vm = { groupId: string | null | undefined; error: string; saved: boolean; save: () => Promise<void> };

async function mountCard() {
  const wrapper = shallowMount(AdminUploadedPipelines);
  await settle();
  return wrapper.vm as unknown as Vm;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getGroups.mockResolvedValue({ data: [{ _id: 'g1', name: 'Pipeline authors' }] });
  mocks.getUploadedPipelinesGroup.mockResolvedValue({ data: { groupId: 'g1' } });
  mocks.putUploadedPipelinesGroup.mockImplementation(async (groupId) => ({ data: { groupId } }));
});

describe('AdminUploadedPipelines', () => {
  it('saves null when the group is cleared', async () => {
    const vm = await mountCard();
    expect(vm.groupId).toBe('g1');
    vm.groupId = undefined;
    await vm.save();
    expect(mocks.putUploadedPipelinesGroup).toHaveBeenCalledWith(null);
    expect(vm.saved).toBe(true);
  });

  it('does not save before the current group has loaded', async () => {
    mocks.getUploadedPipelinesGroup.mockRejectedValue(new Error('offline'));
    const vm = await mountCard();
    await vm.save();
    expect(vm.error).toContain('offline');
    expect(mocks.putUploadedPipelinesGroup).not.toHaveBeenCalled();
  });
});
