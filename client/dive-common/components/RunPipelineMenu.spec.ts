import { defineComponent, h, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import { provideAnnotator, dummyState, dummyHandler } from 'vue-media-annotator/provides';
import { Pipe, PipelineParams, provideApi } from 'dive-common/apispec';
import RunPipelineMenu from './RunPipelineMenu.vue';

const promptMock = vi.fn();
vi.mock('dive-common/vue-utilities/prompt-service', () => ({
  usePrompt: () => ({ prompt: promptMock }),
}));

const utility: Pipe = { name: 'link', type: 'utility', pipe: 'utility_link.pipe' };
const detector: Pipe = { name: 'default', type: 'detector', pipe: 'detector_default.pipe' };

interface MenuVm {
  runPipelineOnSelectedItem(pipeline: Pipe): Promise<void>;
  confirmPipelineExecution(params: Record<string, string>): Promise<void>;
  exitPipelineConfig(config: { names: Record<string, string> }): Promise<void>;
}

function mountMenu(pending: number, { inViewer = true, save = vi.fn() } = {}) {
  const pendingSaveCount = ref(pending);
  const calls: string[] = [];
  const beforeRun = vi.fn(async () => {
    await save();
    calls.push('save');
    pendingSaveCount.value = 0;
  });
  const runPipeline = vi.fn<(id: string, pipe: Pipe, params?: PipelineParams) => Promise<void>>(
    async () => { calls.push('run'); });
  const menu = ref();
  const Parent = defineComponent({
    setup() {
      provideApi({
        runPipeline,
        getPipelineList: async () => ({}),
        loadConfig: async () => ({ type: 'video' }),
      } as unknown as Parameters<typeof provideApi>[0]);
      if (inViewer) {
        provideAnnotator(
          { ...dummyState(), pendingSaveCount },
          dummyHandler(() => null),
          {} as Parameters<typeof provideAnnotator>[2],
        );
      }
      return () => h(RunPipelineMenu, {
        ref: menu,
        selectedDatasetIds: ['dataset'],
        beforeRun: inViewer ? beforeRun : undefined,
      });
    },
  });
  const wrapper = shallowMount(Parent, { global: { stubs: { RunPipelineMenu: false } } });
  return {
    wrapper, vm: menu.value as MenuVm, runPipeline, beforeRun, calls, pendingSaveCount,
  };
}

beforeEach(() => promptMock.mockReset());

it('saves pending edits before running a pipeline that takes annotations', async () => {
  promptMock.mockResolvedValue(true);
  const { vm, calls } = mountMenu(2);
  await vm.runPipelineOnSelectedItem(utility);
  await flushPromises();
  expect(promptMock).toHaveBeenCalledTimes(1);
  expect(promptMock.mock.calls[0][0].positiveButton).toBe('Save and run');
  expect(calls).toEqual(['save', 'run']);
});

it('neither saves nor runs when the prompt is cancelled', async () => {
  promptMock.mockResolvedValue(false);
  const { vm, calls, pendingSaveCount } = mountMenu(1);
  await vm.runPipelineOnSelectedItem(utility);
  await flushPromises();
  expect(calls).toEqual([]);
  expect(pendingSaveCount.value).toBe(1);
});

it('does not run when the save fails', async () => {
  promptMock.mockResolvedValue(true);
  const { vm, runPipeline } = mountMenu(1, { save: vi.fn().mockRejectedValue(new Error('offline')) });
  await vm.runPipelineOnSelectedItem(utility);
  await flushPromises();
  expect(runPipeline).not.toHaveBeenCalled();
});

it.each([
  ['there is nothing to save', utility, 0, true],
  ['the pipeline takes no annotations', detector, 3, true],
  ['no viewer is open', utility, 3, false],
])('runs without prompting when %s', async (_reason, pipeline, pending, inViewer) => {
  const { vm, calls } = mountMenu(pending, { inViewer });
  await vm.runPipelineOnSelectedItem(pipeline);
  await flushPromises();
  expect(promptMock).not.toHaveBeenCalled();
  expect(calls).toEqual(['run']);
});

it('keeps the chosen dataset name when a filter pipeline saves first', async () => {
  promptMock.mockResolvedValue(true);
  const { vm, runPipeline, calls } = mountMenu(1);
  const filter: Pipe = { name: 'enhance', type: 'filter', pipe: 'filter_enhance.pipe' };
  await vm.runPipelineOnSelectedItem(filter);
  expect(promptMock).not.toHaveBeenCalled();
  await vm.exitPipelineConfig({ names: { dataset: 'Enhanced' } });
  await flushPromises();
  expect(calls).toEqual(['save', 'run']);
  expect(runPipeline.mock.calls[0][2]).toMatchObject({ outputDatasetName: 'Enhanced' });
});

it('prompts after the parameters dialog and keeps its values', async () => {
  promptMock.mockResolvedValue(true);
  const { vm, runPipeline, calls } = mountMenu(1);
  const withParams: Pipe = {
    ...utility,
    metadata: {
      diveParams: [{
        label: 'Threshold', type: 'float', key: 'a:b', default: '1', required: true,
      }],
    } as Pipe['metadata'],
  };
  await vm.runPipelineOnSelectedItem(withParams);
  expect(promptMock).not.toHaveBeenCalled();
  await vm.confirmPipelineExecution({ 'a:b': '2' });
  expect(calls).toEqual(['save', 'run']);
  expect(runPipeline.mock.calls[0][2]).toMatchObject({ kwiverParams: { 'a:b': '2' } });
});
