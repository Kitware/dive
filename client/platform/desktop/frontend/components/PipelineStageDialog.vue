<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  AddClassifierOptions,
  AddTrackerOptions,
  EditorModel,
  netharnClassifierBody,
  suggestWiring,
  uniqueProcessName,
} from 'dive-common/pipelineEditor/pipeText';
import type { PipelineComponent, PipelineComponents } from 'dive-common/pipelineEditor/types';

const BROWSE = 'browse';

const props = defineProps<{
  modelValue: boolean;
  kind: 'tracker' | 'classifier';
  model: EditorModel;
  components: PipelineComponents;
}>();
const emit = defineEmits(['update:modelValue', 'add-tracker', 'add-classifier']);

const wiring = computed(() => suggestWiring(props.model));
/** A classifier can only be spliced in where this file reads the detections. */
const classifierTargets = computed(() => wiring.value.detectionSources
  .filter((source) => props.model.connections.some((c) => c.own && c.from === source)));
const detectionSources = computed(() => (
  props.kind === 'classifier' ? classifierTargets.value : wiring.value.detectionSources));

const options = computed(() => {
  const list: { text: string; value: string; component?: PipelineComponent }[] = (
    props.kind === 'tracker' ? props.components.trackers : props.components.classifiers
  ).map((component) => ({ text: component.label, value: component.id, component }));
  if (props.kind === 'classifier') {
    list.unshift({ text: 'NetHarn classifier from a model file…', value: BROWSE });
  }
  return list;
});

const selected = ref('');
const detections = ref('');
const image = ref('');
const name = ref('');
const modelFile = ref('');

watch(() => props.modelValue, (open) => {
  if (!open) return;
  selected.value = options.value[0]?.value ?? '';
  const suggested = wiring.value.detections ?? '';
  detections.value = detectionSources.value.includes(suggested)
    ? suggested
    : detectionSources.value[detectionSources.value.length - 1] ?? '';
  image.value = wiring.value.image ?? '';
  name.value = uniqueProcessName(props.model, 'classifier');
  modelFile.value = '';
}, { immediate: true });

const component = computed(() => options.value.find((o) => o.value === selected.value)?.component);
const nameError = computed(() => {
  if (props.kind !== 'classifier') return '';
  if (!/^[\w-]+$/.test(name.value)) return 'Use letters, digits, "_" or "-"';
  if (props.model.sections.some((section) => section.name === name.value)) return 'This name is already used';
  return '';
});
const ready = computed(() => {
  if (!detections.value || !image.value) return false;
  if (props.kind === 'tracker') {
    return !!component.value && !!wiring.value.timestamp && !!wiring.value.fileName;
  }
  return !nameError.value && (selected.value === BROWSE ? !!modelFile.value : !!component.value);
});

async function browse() {
  const result = await window.diveDesktop.showOpenDialog({
    title: 'Choose a deployed NetHarn classifier',
    filters: [{ name: 'NetHarn model', extensions: ['zip'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (!result.canceled && result.filePaths.length) {
    modelFile.value = result.filePaths[0].replace(/\\/g, '/');
  }
}

function confirm() {
  if (props.kind === 'tracker' && component.value) {
    const { timestamp, fileName } = wiring.value;
    const options: AddTrackerOptions = {
      include: component.value.include,
      body: component.value.body,
      processType: component.value.processType,
      detections: detections.value,
      image: image.value,
      timestamp: timestamp as string,
      fileName: fileName as string,
      extraConnections: (component.value.extraInputs ?? [])
        .map(({ role, to }) => [role === 'image' ? image.value : timestamp as string, to]),
    };
    emit('add-tracker', options);
  } else if (props.kind === 'classifier') {
    const options: AddClassifierOptions = {
      name: name.value,
      target: detections.value,
      image: image.value,
      body: selected.value === BROWSE
        ? netharnClassifierBody(modelFile.value)
        : component.value?.body ?? [],
    };
    emit('add-classifier', options);
  }
  emit('update:modelValue', false);
}
</script>

<template>
  <v-dialog :model-value="modelValue" max-width="640" @update:model-value="emit('update:modelValue', $event)">
    <v-card>
      <v-card-title>
        {{ kind === 'tracker' ? 'Add a tracker' : 'Add a classifier' }}
      </v-card-title>
      <v-card-text>
        <p v-if="kind === 'tracker'">
          Links this pipeline's detections into tracks and writes them alongside the detections.
        </p>
        <p v-else>
          Re-scores each detection's class with a second model. Everything that read the chosen
          detections reads the classified ones instead.
        </p>
        <v-select
          v-model="selected"
          :items="options"
          item-title="text"
          :label="kind === 'tracker' ? 'Tracker' : 'Classifier'"
          :hint="component ? component.description : ''"
          persistent-hint
          variant="outlined"
          density="compact"
          class="mb-3"
        />
        <v-text-field
          v-if="kind === 'classifier' && selected === BROWSE"
          :model-value="modelFile"
          label="Model file"
          placeholder="Choose a deployed .zip model"
          readonly
          variant="outlined"
          density="compact"
          append-icon="mdi-folder-open"
          @click="browse"
          @click:append="browse"
        />
        <v-select
          v-model="detections"
          :items="detectionSources"
          item-title="text"
          :label="kind === 'tracker' ? 'Detections to track' : 'Detections to classify'"
          :error-messages="detectionSources.length ? [] : ['This pipeline has no detection output to attach to']"
          variant="outlined"
          density="compact"
        />
        <v-select
          v-model="image"
          :items="wiring.imageSources"
          label="Image source"
          variant="outlined"
          density="compact"
        />
        <v-text-field
          v-if="kind === 'classifier'"
          v-model="name"
          label="Process name"
          :error-messages="nameError ? [nameError] : []"
          variant="outlined"
          density="compact"
        />
        <v-alert
          v-if="kind === 'tracker' && !(wiring.timestamp && wiring.fileName)"
          type="warning"
          density="compact"
          variant="tonal"
        >
          This pipeline has no detection writer to take the timestamp and image name from, so a
          tracker cannot be wired in automatically.
        </v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="emit('update:modelValue', false)">
          Cancel
        </v-btn>
        <v-btn color="primary" :disabled="!ready" @click="confirm">
          Add
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
