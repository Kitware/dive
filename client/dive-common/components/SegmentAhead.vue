<script lang="ts">
import {
  computed, defineComponent, nextTick, PropType, ref, watch,
} from 'vue';
import { estimateSegmentationTime, formatEstimate } from 'dive-common/use/segmentation/segmentationTiming';
import { framesAhead } from 'dive-common/use/segmentation/useSegmentAhead';

export type FramePreview = { kind: 'image'; url: string } | { kind: 'video'; url: string; time: number };

export interface SegmentAheadProgress {
  done: number;
  total: number;
  frame: number | null;
  paused: boolean;
  remainingMs: number | null;
}

/**
 * Settings and controls for following a track's annotation forward: each frame
 * is segmented from the centroid of the annotation on the one before. The
 * settings open with show(), from the wand's hover menu.
 */
export default defineComponent({
  name: 'SegmentAhead',
  props: {
    /** The frame to start from: the selected track's annotation on it is followed. Null when there is none. */
    startFrame: { type: Number as PropType<number | null>, default: null },
    /** The last frame of the dataset. */
    lastFrame: { type: Number, required: true },
    progress: { type: Object as PropType<SegmentAheadProgress | null>, default: null },
    mask: { type: Boolean, required: true },
    points: { type: Boolean, required: true },
    /** Why this cannot run; empty when it can. */
    unavailable: { type: String, default: '' },
    /** Whether the view moves to each frame as it is segmented. */
    following: { type: Boolean, default: false },
    /** The only camera segmented, on a multicamera dataset. */
    camera: { type: String, default: '' },
    /** Each frame must be on screen to be segmented (video in the browser), so the view always follows. */
    showsFrames: { type: Boolean, default: false },
    /** An image of a frame for the preview, when one can be shown in the dialog. */
    framePreview: {
      type: Function as PropType<(frame: number) => FramePreview | null>,
      default: () => null,
    },
  },
  emits: ['start', 'cancel', 'toggle-follow', 'toggle-pause', 'seek'],
  setup(props, { emit }) {
    const open = ref(false);
    const step = ref(1);
    const end = ref(0);
    const delaySeconds = ref(0);
    /** Fixed while the dialog is open, so what is confirmed is what was shown. */
    const from = ref<number | null>(null);
    /** The dialog is hidden while the view shows the end frame. */
    const peeking = ref(false);

    const validStep = computed(() => Number.isInteger(Number(step.value)) && Number(step.value) >= 1);
    const validEnd = computed(() => from.value !== null && Number.isInteger(Number(end.value))
      && Number(end.value) > from.value && Number(end.value) <= props.lastFrame);
    const validDelay = computed(() => Number.isFinite(Number(delaySeconds.value)) && Number(delaySeconds.value) >= 0);
    const frameCount = computed(() => (from.value !== null && validStep.value && validEnd.value
      ? framesAhead(from.value, Number(end.value), Number(step.value)).length : 0));
    const stores = computed(() => [props.mask && 'a mask', props.points && 'head/tail points']
      .filter(Boolean).join(' and '));
    const estimate = computed(() => {
      const ms = estimateSegmentationTime(frameCount.value);
      if (ms === null) return null;
      return formatEstimate(ms + frameCount.value * Math.max(0, Number(delaySeconds.value) || 0) * 1000);
    });
    const remaining = computed(() => (props.progress && props.progress.remainingMs !== null
      ? `${formatEstimate(props.progress.remainingMs)} left` : 'estimating time'));

    const preview = computed(() => (validEnd.value ? props.framePreview(Number(end.value)) : null));
    const videoEl = ref<HTMLVideoElement | null>(null);
    function seekVideo() {
      const video = videoEl.value;
      if (video && preview.value?.kind === 'video' && video.readyState >= 1) {
        video.currentTime = preview.value.time;
      }
    }
    watch(preview, async () => { await nextTick(); seekVideo(); });

    function show() {
      if (props.startFrame === null || props.unavailable || props.startFrame >= props.lastFrame) return;
      from.value = props.startFrame;
      // Keep the settings of the last run, but never an end before the new start.
      if (!(end.value > props.startFrame) || end.value > props.lastFrame) {
        end.value = Math.min(props.lastFrame, props.startFrame + 100);
      }
      peeking.value = false;
      open.value = true;
    }

    function peek() {
      if (!validEnd.value) return;
      open.value = false;
      peeking.value = true;
      emit('seek', Number(end.value));
    }

    function backFromPeek() {
      peeking.value = false;
      if (from.value !== null) emit('seek', from.value);
      open.value = true;
    }

    function close() {
      open.value = false;
      peeking.value = false;
    }

    function confirm() {
      if (from.value === null || !frameCount.value || !validDelay.value) return;
      if (peeking.value) emit('seek', from.value);
      emit('start', {
        start: from.value,
        end: Number(end.value),
        step: Number(step.value),
        delayMs: Math.round(Number(delaySeconds.value) * 1000),
      });
      close();
    }

    // Starting a run elsewhere, or becoming unavailable, closes the settings.
    watch(() => !!props.progress || !!props.unavailable, (busy) => { if (busy) close(); });

    return {
      open,
      step,
      end,
      delaySeconds,
      from,
      peeking,
      validStep,
      validEnd,
      validDelay,
      frameCount,
      stores,
      estimate,
      remaining,
      preview,
      videoEl,
      seekVideo,
      show,
      peek,
      backFromPeek,
      close,
      confirm,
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
        :color="progress.paused ? 'warning' : 'primary'"
        class="mx-2"
      />
      <span class="text-body-small" data-testid="segment-ahead-progress">
        <template v-if="progress.paused">
          Paused after frame {{ progress.frame }}: correct it, then resume
        </template>
        <template v-else>
          Segmenting ahead {{ progress.done }} / {{ progress.total }}<template v-if="progress.frame !== null">
            (frame {{ progress.frame }})
          </template>, {{ remaining }}
        </template>
      </span>
      <v-btn
        :variant="progress.paused ? 'elevated' : 'outlined'"
        :color="progress.paused ? 'warning' : ''"
        size="small"
        class="ml-2"
        :title="progress.paused
          ? 'Carry on from the annotation as it is now.'
          : 'Stop after the frame being segmented, so it can be checked or corrected.'"
        data-testid="segment-ahead-pause"
        @click="$emit('toggle-pause')"
      >
        <v-icon start>
          {{ progress.paused ? 'mdi-play' : 'mdi-pause' }}
        </v-icon>
        {{ progress.paused ? 'Resume' : 'Pause' }}
      </v-btn>
      <v-btn
        v-if="!showsFrames"
        :variant="following ? 'elevated' : 'outlined'"
        :color="following ? 'primary' : ''"
        size="small"
        class="ml-2"
        :title="following
          ? 'The view follows each frame as it is segmented. Click to unlock it, or just click the image or go to another frame.'
          : 'The view is yours. Click to follow the frames being segmented again.'"
        data-testid="segment-ahead-follow"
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
        data-testid="segment-ahead-cancel"
        @click="$emit('cancel')"
      >
        Cancel
      </v-btn>
    </template>
    <template v-else-if="peeking">
      <span class="text-body-small mx-2" data-testid="segment-ahead-peeking">
        Showing frame {{ end }}, where the run would stop
      </span>
      <v-btn
        variant="outlined"
        size="small"
        class="mx-1"
        data-testid="segment-ahead-back"
        @click="backFromPeek"
      >
        <v-icon start>
          mdi-arrow-left
        </v-icon>
        Back to settings
      </v-btn>
    </template>
    <v-dialog v-model="open" max-width="520">
      <v-card v-if="from !== null" data-testid="dialog-segment-ahead">
        <v-card-title>Segment ahead</v-card-title>
        <v-card-text>
          <p class="mb-2">
            Follows the annotation on frame {{ from }} forward<template v-if="camera">
              on the {{ camera }} camera only
            </template>, one frame at a time, and gives each frame {{ stores }}.
          </p>
          <p class="mb-2">
            <strong>How it works:</strong> the center point of the annotation on one
            frame (the center of its mask, or of its box when it has no mask) is
            used as the seed for the next frame. Segmentation is attempted around
            that point, and the result is what seeds the frame after it.
          </p>
          <p class="mb-3">
            If the result drifts, pause, correct the annotation, and resume: the
            next frame is seeded from your correction.<template v-if="showsFrames">
              Video frames have to be on screen to be read in the browser, so the
              view moves to each frame as it is segmented.
            </template>
          </p>
          <v-text-field
            v-model.number="end"
            type="number"
            :min="from + 1"
            :max="lastFrame"
            label="Run until frame"
            :hint="`Up to frame ${lastFrame}.`"
            persistent-hint
            :error="!validEnd"
            variant="outlined"
            density="compact"
            class="mb-2"
            data-testid="segment-ahead-end"
          />
          <v-slider
            v-model="end"
            :min="from + 1"
            :max="lastFrame"
            :step="1"
            hide-details
            density="compact"
            class="mb-2"
            data-testid="segment-ahead-end-slider"
          />
          <div class="segment-ahead-preview mb-2" data-testid="segment-ahead-preview">
            <img
              v-if="preview && preview.kind === 'image'"
              :src="preview.url"
              :alt="`Frame ${end}`"
            >
            <video
              v-else-if="preview && preview.kind === 'video'"
              ref="videoEl"
              :src="preview.url"
              preload="metadata"
              muted
              @loadedmetadata="seekVideo"
            />
            <span v-else class="text-body-small text-medium-emphasis">
              No preview here: view it in the player instead.
            </span>
          </div>
          <div class="d-flex justify-end mb-3">
            <v-btn
              variant="text"
              size="small"
              :disabled="!validEnd"
              title="Hide these settings and show the end frame in the viewer"
              data-testid="segment-ahead-peek"
              @click="peek"
            >
              <v-icon start>
                mdi-eye
              </v-icon>
              View frame {{ end }} in the player
            </v-btn>
          </div>
          <v-text-field
            v-model.number="step"
            type="number"
            min="1"
            label="Segment every N frames"
            hint="Frames left out are interpolated between the ones segmented."
            persistent-hint
            :error="!validStep"
            variant="outlined"
            density="compact"
            class="mb-3"
            data-testid="segment-ahead-step"
          />
          <v-text-field
            v-model.number="delaySeconds"
            type="number"
            min="0"
            step="0.5"
            label="Wait between frames (seconds)"
            hint="Time to check each frame, and pause to correct it before the next one is prompted from it."
            persistent-hint
            :error="!validDelay"
            variant="outlined"
            density="compact"
            class="mb-3"
            data-testid="segment-ahead-delay"
          />
          <p class="mb-3" data-testid="segment-ahead-estimate">
            <strong>{{ frameCount }} frame(s)</strong>,
            {{ estimate ?? 'time unknown until the first few frames finish' }}.
          </p>
          <v-alert type="info" variant="tonal" density="compact">
            Frames that already have an annotation are kept and followed as they
            are. The run stops after several frames in a row fail.
          </v-alert>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="close">
            Cancel
          </v-btn>
          <v-btn
            variant="elevated"
            color="primary"
            :disabled="!frameCount || !validDelay"
            data-testid="segment-ahead-start"
            @click="confirm"
          >
            Start
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.segment-ahead-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 80px;
  max-height: 260px;
  background: rgba(0, 0, 0, 0.2);
  border-radius: 4px;
  overflow: hidden;
}
.segment-ahead-preview img,
.segment-ahead-preview video {
  max-width: 100%;
  max-height: 260px;
  object-fit: contain;
}
</style>
