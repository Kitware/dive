<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Pipe } from 'dive-common/apispec';
import {
  addClassifier,
  AddClassifierOptions,
  addTracker,
  AddTrackerOptions,
  buildEditorModel,
  EditorParam,
  findDanglingConnections,
  hasTracker,
  isKeyParam,
  PipeSource,
  removeOverride,
  setParamValue,
  suggestWiring,
} from 'dive-common/pipelineEditor/pipeText';
import { multiCameraBlocker, MultiCameraLayout, StereoPairing } from 'dive-common/pipelineEditor/multiCamera';
import type { PipelineComponents, PipelineSourceBundle } from 'dive-common/pipelineEditor/types';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import PipelineCamerasDialog from './PipelineCamerasDialog.vue';
import PipelineStageDialog from './PipelineStageDialog.vue';

const props = defineProps<{ pipe: Pipe }>();
const emit = defineEmits(['created', 'dirty']);

const { prompt } = usePrompt();
const invoke = <T, >(channel: string, ...args: unknown[]) => (
  window.diveDesktop.invoke(channel, ...args) as Promise<T>);

const bundle = ref<PipelineSourceBundle | null>(null);
/** The working text with its includes resolved. */
const source = ref<PipeSource | null>(null);
const components = ref<PipelineComponents>({ trackers: [], classifiers: [] });
const error = ref('');
const busy = ref(false);
const tab = ref(0);
const search = ref('');
const keyOnly = ref(true);
const openSections = ref<number[]>([]);
const stageDialog = ref(false);
const stageKind = ref<'tracker' | 'classifier'>('tracker');
const copyDialog = ref(false);
const copyName = ref('');
const camerasDialog = ref(false);

const text = computed(() => source.value?.text ?? '');
const dirty = computed(() => !!bundle.value && text.value !== bundle.value.source.text);
watch(dirty, (value) => emit('dirty', value));
const model = computed(() => (source.value ? buildEditorModel(source.value) : null));
const problems = computed(() => (model.value ? findDanglingConnections(model.value) : []));
/** Saving a copy renames the file detector.pipe/tracker.pipe, which only suits these. */
const canCopy = computed(() => ['detector', 'tracker', 'trained'].includes(props.pipe.type));
/** Why this pipeline cannot be made stereo / multi-camera, or '' when it can. */
const camerasBlocker = computed(() => {
  if (!canCopy.value) return 'Only single-camera detector and tracker pipelines can be converted';
  return model.value ? multiCameraBlocker(model.value) : '';
});
const canAddTracker = computed(() => !!model.value && !hasTracker(model.value)
  && suggestWiring(model.value).detectionSources.length > 0);
const canAddClassifier = computed(() => !!model.value
  && model.value.connections.some((c) => c.own && c.from.endsWith('.detected_object_set')));

const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

const sections = computed(() => {
  if (!model.value) return [];
  const needle = search.value.trim().toLowerCase();
  return model.value.sections
    .map((section) => ({
      ...section,
      total: section.params.length,
      params: section.params.filter((param) => {
        if (needle) {
          return `${section.name}:${param.key} ${param.diveParam?.label ?? ''}`.toLowerCase().includes(needle);
        }
        return !keyOnly.value || isKeyParam(param);
      }),
    }))
    .filter((section) => section.params.length > 0);
});
watch([search, keyOnly], () => {
  openSections.value = search.value.trim() ? sections.value.map((_, index) => index) : [];
});

async function run<T>(task: () => Promise<T>): Promise<T | undefined> {
  busy.value = true;
  error.value = '';
  try {
    return await task();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    return undefined;
  } finally {
    busy.value = false;
  }
}

function adopt(loaded: PipelineSourceBundle) {
  bundle.value = loaded;
  source.value = loaded.source;
}

let loadCount = 0;
async function load() {
  loadCount += 1;
  const current = loadCount;
  bundle.value = null;
  source.value = null;
  openSections.value = [];
  search.value = '';
  await run(async () => {
    const loaded = await invoke<PipelineSourceBundle>('pipeline-editor:load', props.pipe);
    // A later selection owns the editor; adopting this would pair its text with that pipe.
    if (current !== loadCount) return;
    adopt(loaded);
    components.value = await invoke<PipelineComponents>('pipeline-editor:components');
  });
}
watch(() => `${props.pipe.type}:${props.pipe.pipe}`, load, { immediate: true });

/** Adopt new text; includes are re-read only when the edit may have changed them. */
async function applyText(newText: string, includesChanged: boolean) {
  if (!source.value || newText === text.value) return;
  if (includesChanged) {
    await run(async () => {
      source.value = await invoke<PipeSource>('pipeline-editor:resolve', props.pipe, newText);
    });
  } else {
    source.value = { ...source.value, text: newText };
  }
}

function edit(change: () => string, includesChanged = false) {
  error.value = '';
  try {
    return applyText(change(), includesChanged);
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
    return undefined;
  }
}

function setValue(param: EditorParam, value: string | number | null) {
  const next = String(value ?? '').trim();
  if (next === param.value) return;
  edit(() => setParamValue(text.value, param, next));
}
function resetOverride(param: EditorParam) {
  if (param.line !== undefined) {
    const { line } = param;
    edit(() => removeOverride(text.value, line));
  }
}

function widget(param: EditorParam): 'bool' | 'choice' | 'text' {
  if (param.diveParam?.type === 'choice') return 'choice';
  if (param.diveParam?.type === 'bool' || /^(true|false)$/i.test(param.value)) return 'bool';
  return 'text';
}
const isTrue = (value: string) => value.toLowerCase() === 'true';
/** Keep the capitalisation the pipe already uses (`True` vs `true`). */
function boolText(param: EditorParam, on: boolean): string {
  const capitalised = /^[TF]/.test(param.value);
  if (on) return capitalised ? 'True' : 'true';
  return capitalised ? 'False' : 'false';
}
const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
function rules(param: EditorParam) {
  // A value written as a number should stay one.
  return NUMBER.test(param.value)
    ? [(value: string) => NUMBER.test(String(value).trim()) || 'Enter a number']
    : [];
}
function commit(param: EditorParam, value: string) {
  if (rules(param).every((rule) => rule(value) === true)) {
    setValue(param, value);
  }
}
function hint(param: EditorParam): string {
  return [
    param.description,
    param.comment,
    param.relativepath ? 'Path relative to the pipeline file\'s folder.' : '',
  ].filter((part) => part).join(' — ');
}

function openStage(kind: 'tracker' | 'classifier') {
  stageKind.value = kind;
  stageDialog.value = true;
}
function onAddTracker(options: AddTrackerOptions) {
  const current = model.value;
  if (current) edit(() => addTracker(text.value, current, options), true);
}
function onAddClassifier(options: AddClassifierOptions) {
  const current = model.value;
  if (current) edit(() => addClassifier(text.value, current, options), true);
}

async function save() {
  if (!bundle.value) return;
  if (bundle.value.builtin && !bundle.value.hasOriginal) {
    const confirmed = await prompt({
      title: 'Change a pipeline shipped with VIAME?',
      text: [
        `This changes ${baseName(bundle.value.path)} for every dataset it is run on.`,
        'The original is kept, and "Restore original" brings it back.',
        'Reinstalling or updating VIAME or the add-on replaces the file and drops these edits.',
      ],
      positiveButton: 'Save',
      negativeButton: 'Cancel',
      confirm: true,
    });
    if (!confirmed) return;
  }
  await run(async () => adopt(
    await invoke<PipelineSourceBundle>('pipeline-editor:save', props.pipe, text.value),
  ));
}

async function restore() {
  const confirmed = await prompt({
    title: 'Restore the original pipeline?',
    text: 'Every edit saved to this pipeline is removed.',
    positiveButton: 'Restore',
    negativeButton: 'Cancel',
    confirm: true,
  });
  if (!confirmed) return;
  await run(async () => adopt(await invoke<PipelineSourceBundle>('pipeline-editor:restore', props.pipe)));
}

function discard() {
  if (bundle.value) source.value = bundle.value.source;
}

function openCopy() {
  copyName.value = `${props.pipe.name.replace(/ (detector|tracker)$/, '')} edited`;
  copyDialog.value = true;
}
async function saveCopy() {
  const created = await run(() => invoke<Pipe>('pipeline-editor:save-copy', {
    pipe: props.pipe, text: text.value, name: copyName.value,
  }));
  if (created) {
    copyDialog.value = false;
    discard();
    emit('created', created);
  }
}

async function convert(options: { layout: MultiCameraLayout; pairing?: StereoPairing; name: string }) {
  const created = await run(() => invoke<Pipe>('pipeline-editor:convert', {
    pipe: props.pipe, text: text.value, ...options,
  }));
  if (created) {
    camerasDialog.value = false;
    discard();
    emit('created', created);
  }
}
</script>

<template>
  <div>
    <v-progress-linear v-if="busy" indeterminate />
    <v-alert v-if="error" type="error" density="compact" closable @update:model-value="error = ''">
      {{ error }}
    </v-alert>
    <template v-if="bundle && model">
      <div class="d-flex align-center flex-wrap mb-1">
        <div class="text-headline-medium mr-3">
          {{ pipe.name }}
        </div>
        <v-chip size="small" class="mr-2">
          {{ bundle.builtin ? 'Shipped with VIAME' : 'Your pipeline' }}
        </v-chip>
        <v-chip v-if="bundle.hasOriginal" size="small" color="warning" class="mr-2">
          Edited
        </v-chip>
        <v-chip v-if="dirty" size="small" color="info">
          Unsaved changes
        </v-chip>
      </div>
      <div class="text-body-small text-medium-emphasis mb-3 pipeline-path">
        {{ bundle.path }}
      </div>

      <div class="d-flex flex-wrap align-center mb-3" style="gap: 8px;">
        <v-btn
          color="primary"
          :disabled="busy || !dirty || !bundle.writable"
          :title="bundle.writable ? 'Save over this pipeline file' : 'This file cannot be written; save as a new pipeline instead'"
          @click="save"
        >
          <v-icon start>
            mdi-content-save
          </v-icon>
          Save
        </v-btn>
        <v-btn v-if="canCopy" :disabled="busy" @click="openCopy">
          <v-icon start>
            mdi-content-copy
          </v-icon>
          Save as new pipeline
        </v-btn>
        <v-btn :disabled="busy || !dirty" variant="text" @click="discard">
          Discard changes
        </v-btn>
        <v-btn v-if="bundle.hasOriginal" :disabled="busy || !bundle.writable" variant="text" color="warning" @click="restore">
          <v-icon start>
            mdi-restore
          </v-icon>
          Restore original
        </v-btn>
        <v-spacer />
        <v-btn :disabled="busy || !canAddTracker" variant="outlined" @click="openStage('tracker')">
          <v-icon start>
            mdi-plus
          </v-icon>
          Add tracker
        </v-btn>
        <v-btn :disabled="busy || !canAddClassifier" variant="outlined" @click="openStage('classifier')">
          <v-icon start>
            mdi-plus
          </v-icon>
          Add classifier
        </v-btn>
        <v-btn
          :disabled="busy || !!camerasBlocker"
          :title="camerasBlocker || 'Save a stereo or multi-camera version of this pipeline'"
          variant="outlined"
          @click="camerasDialog = true"
        >
          <v-icon start>
            mdi-camera-burst
          </v-icon>
          Stereo / multi-camera
        </v-btn>
      </div>

      <v-alert v-if="!bundle.writable" type="info" density="compact" variant="tonal">
        This pipeline file is read-only for your account.
        {{ canCopy ? 'Use "Save as new pipeline" to keep your edits.' : '' }}
      </v-alert>
      <v-alert v-if="model.unresolvedIncludes.length" type="warning" density="compact" variant="tonal">
        Parameters from these includes could not be read and are not shown:
        {{ model.unresolvedIncludes.join(', ') }}
      </v-alert>
      <v-alert v-for="problem in problems" :key="problem" type="warning" density="compact" variant="tonal">
        {{ problem }}
      </v-alert>

      <v-tabs v-model="tab" class="mb-3">
        <v-tab>Parameters</v-tab>
        <v-tab>Text</v-tab>
      </v-tabs>

      <div v-if="tab === 0">
        <div class="d-flex align-center mb-2">
          <v-text-field
            v-model="search"
            label="Search parameters"
            prepend-inner-icon="mdi-magnify"
            clearable
            variant="outlined"
            density="compact"
            hide-details
            class="mr-4"
          />
          <v-switch
            v-model="keyOnly"
            :disabled="!!(search && search.trim())"
            label="Common parameters only"
            hide-details
            class="mt-0"
          />
        </div>
        <div v-if="!sections.length" class="text-medium-emphasis pa-4">
          No parameters match. Turn off "Common parameters only" to see every setting.
        </div>
        <v-expansion-panels v-model="openSections" multiple variant="accordion">
          <v-expansion-panel v-for="section in sections" :key="`${section.kind}:${section.name}`">
            <v-expansion-panel-title>
              <div>
                <span class="font-weight-medium">{{ section.name }}</span>
                <span v-if="section.processType" class="text-medium-emphasis ml-2">{{ section.processType }}</span>
                <v-chip v-if="!section.own" size="x-small" class="ml-2">
                  from {{ baseName(section.file) }}
                </v-chip>
              </div>
              <div class="text-right text-medium-emphasis text-body-small mr-2 flex-grow-0 text-no-wrap">
                {{ section.params.length }} of {{ section.total }}
              </div>
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <v-row
                v-for="param in section.params"
                :key="param.key"
                density="compact"
                class="param-row align-center"
              >
                <v-col cols="4">
                  <div v-if="param.diveParam" class="font-weight-medium">
                    {{ param.diveParam.label }}
                  </div>
                  <div class="param-key" :title="hint(param)">
                    {{ param.key }}
                  </div>
                  <div v-if="hint(param)" class="text-body-small text-medium-emphasis param-hint">
                    {{ hint(param) }}
                  </div>
                </v-col>
                <v-col cols="6">
                  <v-switch
                    v-if="widget(param) === 'bool'"
                    :model-value="isTrue(param.value)"
                    :label="param.value"
                    hide-details
                    class="mt-0"
                    @update:model-value="setValue(param, boolText(param, !!$event))"
                  />
                  <v-select
                    v-else-if="widget(param) === 'choice'"
                    :model-value="param.value"
                    :items="param.diveParam ? param.diveParam.type_props : []"
                    variant="outlined"
                    density="compact"
                    hide-details
                    @update:model-value="setValue(param, $event)"
                  />
                  <v-text-field
                    v-else
                    :key="`${param.key}=${param.value}`"
                    :model-value="param.value"
                    :rules="rules(param)"
                    variant="outlined"
                    density="compact"
                    hide-details="auto"
                    class="param-value"
                    @change="commit(param, ($event.target as HTMLInputElement).value)"
                  />
                </v-col>
                <v-col cols="2" class="text-body-small text-medium-emphasis">
                  <template v-if="param.line === undefined">
                    <!-- The section header already names the file when it is the same one. -->
                    <span v-if="param.file !== section.file" :title="param.file">from {{ baseName(param.file) }}</span>
                  </template>
                  <template v-else-if="param.inheritedValue !== undefined">
                    <v-btn
                      v-if="param.isOverride"
                      size="x-small"
                      variant="text"
                      :title="`Remove the override and use ${param.inheritedValue} from the included file`"
                      @click="resetOverride(param)"
                    >
                      <v-icon size="x-small" start>
                        mdi-undo
                      </v-icon>
                      {{ param.inheritedValue }}
                    </v-btn>
                    <span v-else>overrides {{ param.inheritedValue }}</span>
                  </template>
                </v-col>
              </v-row>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </div>

      <div v-else>
        <p class="text-body-small text-medium-emphasis">
          The pipeline file as it will be saved. Edits here apply when you click outside the box.
        </p>
        <v-textarea
          :key="text"
          :model-value="text"
          variant="outlined"
          auto-grow
          spellcheck="false"
          class="pipe-text"
          @change="applyText(($event.target as HTMLTextAreaElement).value, true)"
        />
      </div>
    </template>

    <pipeline-stage-dialog
      v-if="model"
      v-model="stageDialog"
      :kind="stageKind"
      :model="model"
      :components="components"
      @add-tracker="onAddTracker"
      @add-classifier="onAddClassifier"
    />

    <pipeline-cameras-dialog
      v-if="model"
      v-model="camerasDialog"
      :model="model"
      :pipe-name="pipe.name"
      :busy="busy"
      @convert="convert"
    />

    <v-dialog v-model="copyDialog" max-width="520">
      <v-card>
        <v-card-title>Save as new pipeline</v-card-title>
        <v-card-text>
          <p>
            Saves these edits as a pipeline of your own and leaves "{{ pipe.name }}" as it is.
            Model files are not copied; the new pipeline uses them where they are now.
          </p>
          <v-text-field
            v-model="copyName"
            label="Pipeline name"
            variant="outlined"
            density="compact"
            autofocus
            @keyup.enter="saveCopy"
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="copyDialog = false">
            Cancel
          </v-btn>
          <v-btn color="primary" :disabled="busy || !copyName.trim()" @click="saveCopy">
            Save
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style lang="scss" scoped>
.pipeline-path, .param-key {
  font-family: monospace;
  word-break: break-all;
}
.param-key {
  font-size: 0.8rem;
}
.param-hint {
  line-height: 1.2;
}
.param-row + .param-row {
  border-top: 1px solid rgba(128, 128, 128, 0.2);
}
.param-value :deep(input), .pipe-text :deep(textarea) {
  font-family: monospace;
}
.pipe-text :deep(textarea) {
  font-size: 0.8rem;
  line-height: 1.3;
  white-space: pre;
  overflow-x: auto;
}
</style>
