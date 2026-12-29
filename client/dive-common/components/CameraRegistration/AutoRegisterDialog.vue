<script lang="ts">
import {
  computed, defineComponent, ref,
} from 'vue';
import type { AutoRegisterRunOptions } from 'dive-common/use/useAutoRegisterJob';

const FRAMES = { min: 1, max: 50, fallback: 12 };
const MIN_INLIERS = { min: 4, max: 500, fallback: 30 };

/** The inputs' min/max only limit their arrows, so typed values are clamped here. */
function clamp(value: unknown, range: typeof FRAMES): number {
  // A cleared field is an empty string.
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return range.fallback;
  }
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/**
 * Launch dialog for the auto-register pipeline: only the knobs worth
 * changing. Frames are spread automatically and reviewed after the matching --
 * the matcher is the best measurement of whether a frame has usable features,
 * and excluding a frame afterwards is a free client-side refit.
 */
export default defineComponent({
  name: 'AutoRegisterDialog',
  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    cameraCount: {
      type: Number,
      required: true,
    },
    running: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['run', 'update:modelValue'],
  setup(props, { emit }) {
    const frames = ref(FRAMES.fallback);
    const minInliers = ref(MIN_INLIERS.fallback);
    const replaceExisting = ref(false);

    const isTriplet = computed(() => props.cameraCount >= 3);

    function clampInputs() {
      frames.value = clamp(frames.value, FRAMES);
      minInliers.value = clamp(minInliers.value, MIN_INLIERS);
    }
    function close() {
      emit('update:modelValue', false);
    }
    function run() {
      clampInputs();
      const options: AutoRegisterRunOptions = {
        frames: frames.value,
        minInliers: minInliers.value,
        replaceExisting: replaceExisting.value,
      };
      emit('run', options);
      close();
    }
    return {
      frames,
      minInliers,
      replaceExisting,
      isTriplet,
      clampInputs,
      close,
      run,
    };
  },
});
</script>

<template>
  <v-dialog
    :model-value="modelValue"
    max-width="420"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card data-testid="dialog-auto-register">
      <v-card-title>Auto Register Frames</v-card-title>
      <v-card-text>
        <p class="text-body-medium">
          Matches {{ frames }} frames spread evenly across the whole
          {{ isTriplet ? 'rig' : 'sequence' }} (skipping captures whose cameras
          are out of sync) and pools one transform per camera pair over every
          frame that passes the matcher's checks. Results
          merge with existing points frame by frame; review and exclude
          frames afterwards from the panel's frame list.
        </p>
        <v-text-field
          v-model.number="frames"
          label="Registration frames"
          type="number"
          min="1"
          max="50"
          density="compact"
          variant="outlined"
          persistent-hint
          hint="10-20 is usually right: the pooled fit converges by about 10
                frames, and beyond that extra frames mainly tighten triplet
                consistency. Cost is roughly linear in frames."
          class="mb-3"
          @blur="clampInputs"
        />
        <v-alert
          v-if="frames < 5"
          density="compact"
          variant="outlined"
          type="warning"
          class="text-body-small py-1 mb-3"
        >
          Very few frames overfit. One frame fits its own points perfectly --
          100% inliers, near-zero RMS -- while producing the least consistent
          rig of any setting, so the quality readouts will look their best
          exactly when they are least trustworthy.
        </v-alert>
        <v-text-field
          v-model.number="minInliers"
          label="Min inliers per frame"
          type="number"
          min="4"
          max="500"
          density="compact"
          variant="outlined"
          hide-details
          class="mb-3"
          @blur="clampInputs"
        />
        <v-checkbox
          v-model="replaceExisting"
          label="Replace previous auto-registered frames"
          density="compact"
          hide-details
          class="mt-0"
        />
        <span class="text-body-small text-grey d-block mt-1">
          Hand-picked points always survive; this only clears earlier
          matcher results before the new run.
        </span>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          @click="close"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          :disabled="running"
          @click="run"
        >
          <v-icon
            size="small"
            start
          >
            mdi-auto-fix
          </v-icon>
          Run
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
