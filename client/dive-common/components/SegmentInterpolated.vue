<script lang="ts">
import {
  computed, defineComponent, PropType, ref, watch,
} from 'vue';
import { estimateSegmentationTime, formatEstimate } from 'dive-common/use/segmentation/segmentationTiming';
import { framesBetween } from 'dive-common/use/segmentation/useSegmentInterpolated';

/** Button, confirmation and progress for segmenting the interpolated frames of a track. */
export default defineComponent({
  name: 'SegmentInterpolated',
  props: {
    /** The keyframes either side of the interpolated stretch; null when there is none. */
    range: {
      type: Array as unknown as PropType<[number, number] | null>,
      default: null,
    },
    progress: {
      type: Object as PropType<{ done: number; total: number; remainingMs: number | null } | null>,
      default: null,
    },
    mask: { type: Boolean, required: true },
    points: { type: Boolean, required: true },
    /** Why these frames cannot be segmented; empty when they can. */
    unavailable: { type: String, default: '' },
    /** Whether the view moves to each frame as it is segmented. */
    following: { type: Boolean, default: false },
    /** The only camera segmented, on a multicamera dataset. */
    camera: { type: String, default: '' },
  },
  emits: ['start', 'cancel', 'toggle-follow'],
  setup(props, { emit }) {
    const open = ref(false);
    const step = ref(1);
    /** Fixed while the dialog is open, so what is confirmed is what was shown. */
    const target = ref<[number, number] | null>(null);

    const gapLength = computed(() => (target.value ? framesBetween(target.value).length : 0));
    const validStep = computed(() => Number.isInteger(Number(step.value))
      && Number(step.value) >= 1 && Number(step.value) <= gapLength.value);
    const frameCount = computed(() => (target.value && validStep.value
      ? framesBetween(target.value, Number(step.value)).length : 0));
    const stores = computed(() => [props.mask && 'a mask', props.points && 'head/tail points']
      .filter(Boolean).join(' and '));
    const estimate = computed(() => {
      const ms = estimateSegmentationTime(frameCount.value);
      return ms === null ? null : formatEstimate(ms);
    });
    const remaining = computed(() => (props.progress && props.progress.remainingMs !== null
      ? `${formatEstimate(props.progress.remainingMs)} left` : 'estimating time'));
    const title = computed(() => props.unavailable
      || `Segment the ${props.range ? framesBetween(props.range).length : 0} interpolated frame(s) between keyframes ${props.range?.[0]} and ${props.range?.[1]}`);

    function show() {
      if (!props.range || props.unavailable) return;
      target.value = [...props.range];
      step.value = 1;
      open.value = true;
    }

    function start() {
      if (!target.value || !frameCount.value) return;
      emit('start', { range: target.value, step: Number(step.value) });
      open.value = false;
    }

    // The gap was edited, or another track selected, behind the dialog.
    watch(() => props.range?.join(), () => { open.value = false; });

    return {
      open, step, target, gapLength, validStep, frameCount, stores, estimate, remaining, title, show, start,
    };
  },
});
</script>

<template>
  <div class="d-flex align-center flex-shrink-0">
    <template v-if="progress">
      <v-progress-circular
        :model-value="(progress.done / progress.total) * 100"
        size="18"
        width="3"
        color="primary"
        class="mx-2"
      />
      <span class="text-body-small" data-testid="segment-interpolated-progress">
        Segmenting {{ progress.done }} / {{ progress.total }}, {{ remaining }}
      </span>
      <v-btn
        :variant="following ? 'elevated' : 'outlined'"
        :color="following ? 'primary' : ''"
        size="small"
        class="ml-2"
        :title="following
          ? 'The view follows each frame as it is segmented. Click to unlock it, or just click the image or go to another frame.'
          : 'The view is yours. Click to follow the frames being segmented again.'"
        data-testid="segment-interpolated-follow"
        @click="$emit('toggle-follow')"
      >
        <v-icon start>
          {{ following ? 'mdi-lock' : 'mdi-lock-open-variant' }}
        </v-icon>
        {{ following ? 'Unlock view' : 'Follow' }}
      </v-btn>
      <v-btn
        variant="elevated"
        color="error"
        size="small"
        class="mx-2"
        title="Stop here. Frames already segmented are kept."
        data-testid="segment-interpolated-cancel"
        @click="$emit('cancel')"
      >
        Cancel
      </v-btn>
    </template>
    <!-- A disabled button shows no title of its own -->
    <span v-else-if="range" :title="title">
      <v-btn
        variant="outlined"
        size="small"
        class="mx-1"
        :disabled="!!unavailable"
        data-testid="segment-interpolated-btn"
        @click="show"
      >
        <v-icon start>
          mdi-vector-selection
        </v-icon>
        Segment gap
      </v-btn>
    </span>
    <v-dialog v-model="open" max-width="480">
      <v-card v-if="target" data-testid="dialog-segment-interpolated">
        <v-card-title>Segment interpolated frames</v-card-title>
        <v-card-text>
          <p class="mb-3">
            Adds {{ stores }} to the frames between keyframes {{ target[0] }} and {{ target[1] }}<template v-if="camera">
              on the {{ camera }} camera only
            </template>.
          </p>
          <v-text-field
            v-model.number="step"
            type="number"
            min="1"
            :max="gapLength"
            label="Segment every N frames"
            hint="Frames left out keep their interpolated box."
            persistent-hint
            :error="!validStep"
            variant="outlined"
            density="compact"
            class="mb-3"
            data-testid="segment-interpolated-step"
          />
          <p class="mb-3" data-testid="segment-interpolated-estimate">
            <strong>{{ frameCount }} frame(s)</strong>,
            {{ estimate ?? 'time unknown until the first few frames finish' }}.
          </p>
          <v-alert type="warning" variant="tonal" density="compact">
            These frames become keyframes. Moving the keyframes at either end
            afterwards will not move them, so correct the track first.
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="open = false">
            Cancel
          </v-btn>
          <v-btn
            variant="elevated"
            color="primary"
            :disabled="!frameCount"
            data-testid="segment-interpolated-start"
            @click="start"
          >
            Segment
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>
