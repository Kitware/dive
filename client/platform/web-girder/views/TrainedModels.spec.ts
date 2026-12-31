import { mount, MountedWrapper } from 'vue-media-annotator/testing/testUtils';
import type { ComponentPublicInstance } from 'vue';
import TrainedModels from './TrainedModels.vue';

const mocks = vi.hoisted(() => ({
  getPipelineList: vi.fn(),
  deleteTrainedPipeline: vi.fn(),
  exportTrainedPipeline: vi.fn(),
  importModelPack: vi.fn(),
  prompt: vi.fn(),
  push: vi.fn(),
  canRunUploadedPipelines: { value: true, __v_isRef: true },
}));
vi.mock('dive-common/apispec', () => ({ useApi: () => mocks }));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt: mocks.prompt }) }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('platform/web-girder/store/useConfig', () => ({
  useConfig: () => ({
    getPipelinesEnabled: () => true,
    getTrainingEnabled: () => true,
    canRunUploadedPipelines: mocks.canRunUploadedPipelines,
    loadConfig: async () => {},
  }),
}));
vi.mock('platform/web-girder/plugins/girder', () => ({ useGirderRest: () => ({ user: { _id: 'me' } }) }));
vi.mock('platform/web-girder/api', () => ({ importModelPack: mocks.importModelPack, getUri: vi.fn() }));

const model = {
  name: 'Fish', type: 'trained', pipe: 'detector.pipe', folderId: 'model-id', onnxConvertible: true,
};
beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mocks.canRunUploadedPipelines.value = true;
  mocks.getPipelineList.mockResolvedValue({ trained: { pipes: [model] } });
  mocks.importModelPack.mockImplementation(async (_file: File, onProgress?: (loaded: number, total?: number) => void) => {
    onProgress?.(50, 100);
    onProgress?.(100, 100);
  });
});

interface ModelsVm extends ComponentPublicInstance {
  items: { name: string }[];
  headers: { title: string }[];
  archive: File | null;
  importDialog: boolean;
  busy: boolean;
  error: string;
  toast: boolean;
  toastMessage: string;
  uploadPercent: number;
  uploadIndeterminate: boolean;
  uploadLabel: string;
  fileInput: HTMLInputElement | null;
  openFilePicker(): void;
  onFilePicked(event: Event): void;
  closeImportDialog(): void;
  importModel(): Promise<void>;
  deleteModel(item: typeof model): Promise<void>;
  exportModel(item: typeof model): Promise<void>;
  onnxTooltip(item: typeof model): string;
}

function mountModels(): MountedWrapper<ModelsVm> {
  // Real Vuetify layout components; overlays and the table need browser APIs jsdom lacks.
  return mount(TrainedModels, {
    global: {
      stubs: {
        'v-dialog': true, 'v-data-table': true, 'v-snackbar': true, 'v-tooltip': true, 'v-menu': true,
      },
    },
  }) as MountedWrapper<ModelsVm>;
}

it('places ZIP export before ONNX conversion and keeps the description in one paragraph', () => {
  const wrapper = mountModels();
  const headers = wrapper.vm.headers.map((header) => header.title);
  expect(headers.indexOf('Export to ZIP')).toBeLessThan(headers.indexOf('Convert to ONNX'));
  expect(wrapper.find('br').exists()).toBe(false);
  expect(wrapper.text()).toContain('Import');
  wrapper.unmount();
});

it('opens the file picker from Import, then populates the dialog with the chosen ZIP', () => {
  const wrapper = mountModels();
  const click = vi.fn();
  wrapper.vm.fileInput = { click } as unknown as HTMLInputElement;
  wrapper.vm.openFilePicker();
  expect(click).toHaveBeenCalled();

  const file = new File(['zip'], 'fish.zip', { type: 'application/zip' });
  const input = document.createElement('input');
  Object.defineProperty(input, 'files', { value: [file] });
  wrapper.vm.onFilePicked({ target: input } as unknown as Event);
  expect(wrapper.vm.archive).toBe(file);
  expect(wrapper.vm.importDialog).toBe(true);
  wrapper.unmount();
});

it('imports a ZIP with upload progress, refreshes the list, and closes the import dialog', async () => {
  const wrapper = mountModels();
  const file = new File(['zip'], 'fish.zip', { type: 'application/zip' });
  wrapper.vm.archive = file;
  wrapper.vm.importDialog = true;
  await wrapper.vm.importModel();
  expect(mocks.importModelPack).toHaveBeenCalledWith(file, expect.any(Function));
  expect(mocks.getPipelineList).toHaveBeenCalledTimes(2);
  expect(wrapper.vm.importDialog).toBe(false);
  expect(wrapper.vm.archive).toBeNull();
  expect(wrapper.vm.busy).toBe(false);
  wrapper.unmount();
});

it('keeps a failed import open and displays the error', async () => {
  mocks.importModelPack.mockRejectedValueOnce(new Error('Invalid model ZIP'));
  const wrapper = mountModels();
  wrapper.vm.archive = new File(['invalid'], 'fish.zip');
  wrapper.vm.importDialog = true;
  await wrapper.vm.importModel();
  expect(wrapper.vm.error).toContain('Invalid model ZIP');
  expect(wrapper.vm.importDialog).toBe(true);
  expect(wrapper.vm.busy).toBe(false);
  wrapper.unmount();
});

it('keeps ONNX conversion separate from ZIP export', async () => {
  const wrapper = mountModels();
  await wrapper.vm.exportModel(model);
  expect(mocks.exportTrainedPipeline).toHaveBeenCalledWith('model-id', model);
  expect(mocks.push).toHaveBeenCalledWith('/jobs');
  expect(mocks.importModelPack).not.toHaveBeenCalled();
  wrapper.unmount();
});

it('explains why ONNX conversion is unavailable without convertible weights', () => {
  const wrapper = mountModels();
  expect(wrapper.vm.onnxTooltip({ ...model, onnxConvertible: false })).toContain('.weights');
  expect(wrapper.vm.onnxTooltip(model)).toBe('Convert to ONNX');
  wrapper.unmount();
});

it('does not start ONNX conversion when the pack is not convertible', async () => {
  const wrapper = mountModels();
  await wrapper.vm.exportModel({ ...model, onnxConvertible: false });
  expect(mocks.exportTrainedPipeline).not.toHaveBeenCalled();
  expect(mocks.push).not.toHaveBeenCalled();
  wrapper.unmount();
});

it('does not offer importing or converting uploads to users who may not run them', async () => {
  mocks.canRunUploadedPipelines.value = false;
  const wrapper = mountModels();
  expect(wrapper.text()).not.toContain('Import');
  const upload = { ...model, runnable: false };
  await wrapper.vm.exportModel(upload);
  expect(mocks.exportTrainedPipeline).not.toHaveBeenCalled();
  expect(wrapper.vm.onnxTooltip(upload)).toContain('administrator');
  wrapper.unmount();
});

it('polls until the pack is gone, then toasts and stops', async () => {
  mocks.prompt.mockResolvedValue(true);
  mocks.deleteTrainedPipeline.mockImplementation(async () => {
    // Async folder delete finishes after the request returns.
    mocks.getPipelineList.mockResolvedValue({ trained: { pipes: [] } });
  });
  const wrapper = mountModels();
  await wrapper.vm.deleteModel(model);
  expect(mocks.deleteTrainedPipeline).toHaveBeenCalledWith(model);
  expect(mocks.getPipelineList.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(wrapper.vm.toast).toBe(true);
  expect(wrapper.vm.toastMessage).toContain('Deleted "Fish"');
  expect(wrapper.vm.busy).toBe(false);
  wrapper.unmount();
});

it('lists your own models before those shared with you', async () => {
  const pipe = (name: string, ownerId: string, ownerLogin: string) => ({
    ...model, name, ownerId, ownerLogin,
  });
  mocks.getPipelineList.mockResolvedValue({
    trained: {
      pipes: [pipe('Zed shared', 'z', 'zed'), pipe('Mine', 'me', 'me'), pipe('Amy shared', 'a', 'amy')],
    },
  });
  const wrapper = mountModels();
  await vi.waitFor(() => expect(wrapper.vm.items).toHaveLength(3));
  expect(wrapper.vm.items.map((item) => item.name)).toEqual(['Mine', 'Amy shared', 'Zed shared']);
  wrapper.unmount();
});
