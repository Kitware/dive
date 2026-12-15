<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  multiCameraBlocker,
  MultiCameraLayout,
  StereoPairing,
  writesTracks,
} from 'dive-common/pipelineEditor/multiCamera';
import type { EditorModel } from 'dive-common/pipelineEditor/pipeText';

const props = defineProps<{
  modelValue: boolean;
  model: EditorModel;
  /** Display name of the pipeline being converted. */
  pipeName: string;
  busy: boolean;
}>();
const emit = defineEmits(['update:modelValue', 'convert']);

const tracks = computed(() => writesTracks(props.model));
const result = computed(() => (tracks.value ? 'tracks' : 'detections'));

const layouts = computed(() => ([
  {
    value: 'stereo' as MultiCameraLayout,
    label: 'Stereo pair with measurement',
    detail: `Runs on the left and right cameras, pairs their ${result.value} and measures them using the `
      + 'dataset\'s stereo calibration. Offered for stereo datasets.',
    suffix: 'stereo',
  },
  {
    value: '2-cam' as MultiCameraLayout,
    label: '2 cameras, each processed on its own',
    detail: `Runs on both cameras of a 2-camera dataset and writes each camera's own ${result.value}.`,
    suffix: '2-cam',
  },
  {
    value: '3-cam' as MultiCameraLayout,
    label: '3 cameras, each processed on its own',
    detail: `Runs on all cameras of a 3-camera dataset and writes each camera's own ${result.value}.`,
    suffix: '3-cam',
  },
]).map((layout) => ({ ...layout, blocker: multiCameraBlocker(props.model, layout.value) })));

const pairings: { text: string; value: StereoPairing }[] = [
  { text: 'Box overlap (works with any detector)', value: 'boxes' },
  { text: 'Head and tail keypoints (detectors that produce them)', value: 'keypoints' },
];

const layout = ref<MultiCameraLayout>('stereo');
const pairing = ref<StereoPairing>('boxes');
const name = ref('');
/** The name follows the layout until it is typed over. */
const nameEdited = ref(false);

const baseName = computed(() => props.pipeName.replace(/ (detector|tracker)$/, ''));
const suggestedName = computed(() => `${baseName.value} ${layouts.value.find((l) => l.value === layout.value)?.suffix}`);
/** A detector that already emits head/tail keypoints can be paired on them. */
const hasKeypoints = computed(() => props.model.sections.some((section) => section.params
  .some((param) => /keypoint|_kp[_.]/i.test(`${param.key} ${param.value}`))));

watch(() => props.modelValue, (open) => {
  if (!open) return;
  layout.value = layouts.value.find((candidate) => !candidate.blocker)?.value ?? 'stereo';
  pairing.value = hasKeypoints.value ? 'keypoints' : 'boxes';
  nameEdited.value = false;
  name.value = suggestedName.value;
}, { immediate: true });
watch(layout, () => {
  if (!nameEdited.value) name.value = suggestedName.value;
});

const blocker = computed(() => layouts.value.find((candidate) => candidate.value === layout.value)?.blocker ?? '');
const ready = computed(() => !props.busy && !blocker.value && !!name.value.trim());

function confirm() {
  if (!ready.value) return;
  emit('convert', {
    layout: layout.value,
    name: name.value,
    ...(layout.value === 'stereo' && tracks.value ? { pairing: pairing.value } : {}),
  });
}
</script>

<template>
  <v-dialog :model-value="modelValue" max-width="680" @update:model-value="emit('update:modelValue', $event)">
    <v-card>
      <v-card-title>Make a stereo or multi-camera pipeline</v-card-title>
      <v-card-text>
        <p>
          Repeats every stage of "{{ pipeName }}" for each camera and saves the result as a new
          pipeline of yours. "{{ pipeName }}" is left as it is; edits you have not saved are carried
          into the new pipeline.
        </p>
        <v-radio-group v-model="layout" class="mt-0" hide-details>
          <v-radio
            v-for="option in layouts"
            :key="option.value"
            :value="option.value"
            :disabled="!!option.blocker"
            class="align-start mb-3"
          >
            <template #label>
              <div>
                <div class="font-weight-medium">
                  {{ option.label }}
                </div>
                <div class="text-body-small">
                  {{ option.blocker || option.detail }}
                </div>
              </div>
            </template>
          </v-radio>
        </v-radio-group>
        <template v-if="layout === 'stereo'">
          <v-select
            v-if="tracks"
            v-model="pairing"
            :items="pairings"
            item-title="text"
            label="Pair left and right tracks by"
            hint="Lengths are measured from head and tail keypoints; without them tracks are paired and their classes averaged, but not measured."
            persistent-hint
            variant="outlined"
            density="compact"
            class="mt-4 mb-2"
          />
          <p v-else class="text-body-small mt-3 mb-2">
            Each matched left/right detection becomes a single-frame track carrying its length.
            Add a tracker first if objects should be followed across frames.
          </p>
        </template>
        <v-text-field
          v-model="name"
          label="Pipeline name"
          variant="outlined"
          density="compact"
          class="mt-4"
          hide-details="auto"
          @update:model-value="nameEdited = true"
          @keyup.enter="confirm"
        />
        <p class="text-body-small mt-3 mb-0">
          The new pipeline is one self-contained file: shared includes are written into it, and
          model files are used where they are now, not copied.
        </p>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" @click="emit('update:modelValue', false)">
          Cancel
        </v-btn>
        <v-btn color="primary" :disabled="!ready" @click="confirm">
          Create pipeline
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
