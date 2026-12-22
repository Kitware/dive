import { enableAutoUnmount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import { useConfig } from 'platform/web-girder/store/useConfig';
import AdminTrainingLimit, { parseMaxTrainingHours } from './AdminTrainingLimit.vue';

const mocks = vi.hoisted(() => ({ getConfig: vi.fn(), putMaxTrainingHours: vi.fn() }));
vi.mock('platform/web-girder/api/configuration.service', () => ({
  DEFAULT_JOBS_DISABLED_MESSAGE: '',
  getConfig: mocks.getConfig,
  putMaxTrainingHours: mocks.putMaxTrainingHours,
}));
enableAutoUnmount(afterEach);

const settle = () => new Promise((resolve) => { setTimeout(resolve, 0); });

type Vm = { hours: string | number | null; loaded: boolean; error: string; save: () => Promise<void> };

async function mountLimit() {
  const wrapper = shallowMount(AdminTrainingLimit);
  await settle();
  return wrapper.vm as unknown as Vm;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getConfig.mockResolvedValue({ data: { maxTrainingHours: 120 } });
  mocks.putMaxTrainingHours.mockImplementation(async (hours) => ({ data: { maxTrainingHours: hours } }));
});

describe('AdminTrainingLimit', () => {
  it('reads empty as no maximum and refuses anything not above zero', () => {
    expect(parseMaxTrainingHours('')).toBeNull();
    expect(parseMaxTrainingHours(null)).toBeNull();
    expect(parseMaxTrainingHours('72')).toBe(72);
    ['0', '-1', 'x'].forEach((value) => expect(parseMaxTrainingHours(value)).toBeUndefined());
  });

  it('saves a new maximum for the training menu to use', async () => {
    const vm = await mountLimit();
    expect(vm.hours).toBe(120);
    vm.hours = '72';
    await vm.save();
    expect(mocks.putMaxTrainingHours).toHaveBeenCalledWith(72);
    expect(useConfig().maxTrainingHours.value).toBe(72);
  });

  it('removes the maximum when the field is empty', async () => {
    const vm = await mountLimit();
    vm.hours = null;
    await vm.save();
    expect(mocks.putMaxTrainingHours).toHaveBeenCalledWith(null);
    expect(useConfig().maxTrainingHours.value).toBeNull();
  });

  it('does not save an invalid value, or before the setting has loaded', async () => {
    const vm = await mountLimit();
    vm.hours = '-1';
    await vm.save();
    mocks.getConfig.mockRejectedValue(new Error('offline'));
    const unloaded = await mountLimit();
    await unloaded.save();
    expect(unloaded.error).toContain('offline');
    expect(mocks.putMaxTrainingHours).not.toHaveBeenCalled();
  });
});
