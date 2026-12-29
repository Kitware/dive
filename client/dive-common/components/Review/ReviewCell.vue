<script lang="ts">
import {
  computed, defineComponent, onBeforeUnmount, PropType, ref, watch,
} from 'vue';
import type { ChipTransform } from 'dive-common/review/chipRenderer';
import type { ReviewFrameRef } from 'dive-common/review/types';
import ReviewChip, { ChipView, ReviewChipGeometryEdit } from './ReviewChip.vue';
import ReviewTypeField from './ReviewTypeField.vue';

/** One chip of an entry: a track in one camera. */
export interface ReviewCellView {
  key: string;
  src: string | null;
  srcs: (string | null)[] | null;
  transform: ChipTransform | null;
  transforms: (ChipTransform | null)[] | null;
  frames: ReviewFrameRef[];
  failure: string | null;
  frameCount: number;
  /** Camera name, empty for single-camera entries. */
  label: string;
  /**
   * Sighting entries: whether this view is the one counted. Counted views
   * are outlined; the others are dimmed.
   */
  counted?: boolean;
  /** Sighting entries: this view's own type and confidence, shown under it. */
  caption?: string;
  /** This view's own colour, when the views of an entry differ in type. */
  color?: string;
}

export type ReviewCellGeometryEdit = ReviewChipGeometryEdit;

/**
 * One grid entry: the track's chips (one per camera it appears in, side by
 * side) with the annotation's type editable underneath. Controls that act on
 * the whole entry appear once: frame stepping on the first chip, accept,
 * delete and open on the last; box editing stays on every camera's chip. Presentation-only;
 * the page supplies the images and applies edits, so other item sources
 * (e.g. search results) can reuse it with their own actions through the
 * `actions` slot. Single-chip users may pass the chip props directly
 * instead of `views`.
 */
export default defineComponent({
  name: 'ReviewCell',
  components: { ReviewChip, ReviewTypeField },
  props: {
    /** Chips of the entry, one per camera. Overrides the single-chip props. */
    views: {
      type: Array as PropType<ReviewCellView[] | null>,
      default: null,
    },
    /** Primary chip data URL, null while loading (single-chip form). */
    src: {
      type: String as PropType<string | null>,
      default: null,
    },
    /** Sampled track frames to cycle through; null slots are still loading. */
    srcs: {
      type: Array as PropType<(string | null)[] | null>,
      default: null,
    },
    /** How the primary chip maps to the frame, once rendered. */
    transform: {
      type: Object as PropType<ChipTransform | null>,
      default: null,
    },
    /** Per-slot transforms of the sampled frames. */
    transforms: {
      type: Array as PropType<(ChipTransform | null)[] | null>,
      default: null,
    },
    /** The frames shown, primary first, with their boxes and geometry. */
    frames: {
      type: Array as PropType<ReviewFrameRef[]>,
      default: () => [],
    },
    /** Why the chip could not be rendered, or null. */
    failure: {
      type: String as PropType<string | null>,
      default: null,
    },
    /** Frames in the track, shown as a badge when animated. */
    frameCount: {
      type: Number,
      default: 1,
    },
    animate: {
      type: Boolean,
      default: true,
    },
    activateOnHover: {
      type: Boolean,
      default: false,
    },
    cycleIntervalMs: {
      type: Number,
      default: 400,
    },
    /** Live type of the annotation. */
    type: {
      type: String,
      default: '',
    },
    /** Confidence of the shown pair; null hides the badge. */
    confidence: {
      type: Number as PropType<number | null>,
      default: null,
    },
    /** Types offered by the type field's dropdown. */
    typeOptions: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    /** Accessible name for the entry (not shown as a tooltip). */
    title: {
      type: String,
      default: '',
    },
    subtitle: {
      type: String,
      default: '',
    },
    /** Edited but not yet saved. */
    pending: {
      type: Boolean,
      default: false,
    },
    editable: {
      type: Boolean,
      default: true,
    },
    /** Offer the delete action on the chips. */
    deletable: {
      type: Boolean,
      default: true,
    },
    /** Attribute mode: what matched, shown in place of nothing. */
    attributeText: {
      type: String,
      default: '',
    },
    /** Size factor for the footer text, 1 being the base size. */
    scale: {
      type: Number,
      default: 1,
    },
    /** Draw polygons and head/tail points over the chips. */
    showGeometry: {
      type: Boolean,
      default: true,
    },
    /** The annotation type's colour, used for boxes and editing handles. */
    color: {
      type: String,
      default: '#00e5ff',
    },
    /**
     * Show a strip under the chips with each view's caption and the actions
     * on one view of a sighting: count it here, or split it off.
     */
    viewActions: {
      type: Boolean,
      default: false,
    },
    /** Offer a checkbox to pick the entry (e.g. for merging sightings). */
    selectable: {
      type: Boolean,
      default: false,
    },
    selected: {
      type: Boolean,
      default: false,
    },
    /** Outline the cell as accepted or rejected (e.g. search adjudication). */
    highlight: {
      type: String as PropType<'' | 'positive' | 'negative'>,
      default: '',
    },
  },
  emits: ['accept', 'add-box', 'assign', 'count-view', 'delete', 'edit-geometry', 'hover-change', 'open', 'split-view', 'toggle-select'],
  setup(props, { emit }) {
    /** Chips currently in edit mode, to outline the whole entry. */
    const editingCount = ref(0);
    const hovered = ref(false);
    const cycling = computed(() => props.animate && (!props.activateOnHover || hovered.value));

    const viewList = computed<ReviewCellView[]>(() => props.views ?? [{
      key: 'single',
      src: props.src,
      srcs: props.srcs,
      transform: props.transform,
      transforms: props.transforms,
      frames: props.frames,
      failure: props.failure,
      frameCount: props.frameCount,
      label: '',
    }]);

    // ---- shared cycling: every camera of an entry shows the same frame ----

    const shared = computed(() => viewList.value.length > 1);
    const sharedSlot = ref(0);
    const sharedPaused = ref(false);
    /** One zoom and pan for every camera of the entry. */
    const sharedView = ref<ChipView>({ scale: 1, x: 0, y: 0 });
    let timer: number | null = null;

    const sequenceLength = computed(() => (
      viewList.value.reduce((longest, view) => Math.max(longest, view.srcs?.length ?? 0), 0)
    ));

    /** Whether any camera has the frame for a slot, so the cycle never stalls on a gap. */
    function slotLoaded(slot: number) {
      return viewList.value.some((view) => Boolean(view.srcs?.[slot]));
    }

    function advanceShared(direction: 1 | -1 = 1) {
      const length = sequenceLength.value;
      if (length < 2) return;
      for (let count = 1; count <= length; count += 1) {
        const next = (sharedSlot.value + direction * count + length * count) % length;
        if (slotLoaded(next)) {
          sharedSlot.value = next;
          return;
        }
      }
    }

    function syncSharedTimer() {
      const shouldRun = shared.value && cycling.value && sequenceLength.value > 1
        && !sharedPaused.value && editingCount.value === 0;
      if (shouldRun && timer === null) {
        timer = window.setInterval(() => advanceShared(1), props.cycleIntervalMs);
      } else if (!shouldRun && timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    }
    watch(
      [shared, cycling, sequenceLength, sharedPaused, editingCount, () => props.cycleIntervalMs],
      () => {
        if (timer !== null) {
          window.clearInterval(timer);
          timer = null;
        }
        syncSharedTimer();
      },
      { immediate: true },
    );
    onBeforeUnmount(() => {
      if (timer !== null) window.clearInterval(timer);
    });

    function stepShared(direction: 1 | -1) {
      sharedPaused.value = true;
      advanceShared(direction);
    }

    function toggleSharedPaused() {
      sharedPaused.value = !sharedPaused.value;
    }

    function commitType(next: string) {
      if (next !== props.type) emit('assign', next);
    }

    function onHoverChange(active: boolean) {
      hovered.value = active;
      emit('hover-change', active);
    }

    return {
      viewList,
      editingCount,
      hovered,
      onHoverChange,
      commitType,
      shared,
      sharedSlot,
      sharedPaused,
      sharedView,
      stepShared,
      toggleSharedPaused,
    };
  },
});
</script>

<template>
  <div
    class="review-cell"
    :class="{
      'cell-pending': pending,
      'cell-editing': editingCount > 0,
      'cell-positive': highlight === 'positive',
      'cell-negative': highlight === 'negative',
      'cell-selected': selected,
    }"
    :style="{ '--cell-scale': scale }"
    @mouseenter="onHoverChange(true)"
    @mouseleave="onHoverChange(false)"
  >
    <div class="cell-views">
      <ReviewChip
        v-for="(view, index) in viewList"
        :key="view.key"
        :data-testid="'review-chip-' + index"
        :class="{ 'chip-counted': view.counted === true, 'chip-uncounted': view.counted === false }"
        :src="view.src"
        :srcs="view.srcs"
        :transform="view.transform"
        :transforms="view.transforms"
        :frames="view.frames"
        :failure="view.failure"
        :frame-count="view.frameCount"
        :label="view.label"
        :animate="animate"
        :activate-on-hover="activateOnHover"
        :cycle-interval-ms="cycleIntervalMs"
        :type="type"
        :confidence="index === 0 ? confidence : null"
        :title="title"
        :pending="pending"
        :editable="editable"
        :deletable="deletable"
        :show-geometry="showGeometry"
        :color="view.color || color"
        :controlled-slot="shared ? sharedSlot : null"
        :controlled-paused="sharedPaused"
        :controlled-view="shared ? sharedView : null"
        :entry-actions="!shared || index === viewList.length - 1"
        :sequence-controls="!shared || index === 0"
        @view-change="sharedView = $event"
        @step="stepShared"
        @toggle-paused="toggleSharedPaused"
        @pause="sharedPaused = true"
        @accept="$emit('accept')"
        @delete="$emit('delete')"
        @open="$emit('open', $event, index)"
        @edit-geometry="$emit('edit-geometry', $event, index)"
        @add-box="$emit('add-box', $event, index)"
        @edit-start="editingCount += 1"
        @edit-end="editingCount = Math.max(0, editingCount - 1)"
      >
        <template
          v-if="$slots.actions"
          #actions="scope"
        >
          <slot
            name="actions"
            v-bind="scope"
          />
        </template>
      </ReviewChip>
    </div>
    <div
      v-if="viewActions"
      data-testid="review-view-strip"
      class="cell-view-strip"
    >
      <div
        v-for="(view, index) in viewList"
        :key="view.key"
        class="view-strip-item"
        :class="{ 'view-uncounted': view.counted === false }"
      >
        <button
          type="button"
          class="view-strip-button"
          :data-testid="'review-count-view-' + index"
          :disabled="!editable"
          :title="view.counted ? 'This view is counted. Click another view\'s mark to count the animal there instead.' : 'Count the animal in this view (and in no other)'"
          @click.stop="$emit('count-view', index)"
        >
          <v-icon
            size="x-small"
            :color="view.counted ? 'success' : 'grey'"
          >
            {{ view.counted ? 'mdi-check-circle' : 'mdi-circle-outline' }}
          </v-icon>
        </button>
        <span
          class="view-strip-caption"
          :title="view.caption"
        >{{ view.caption }}</span>
        <button
          v-if="viewList.length > 1"
          type="button"
          class="view-strip-button"
          :data-testid="'review-split-view-' + index"
          :disabled="!editable"
          title="Not the same animal: take this view out of the sighting and count it on its own"
          @click.stop="$emit('split-view', index)"
        >
          <v-icon size="x-small">
            mdi-call-split
          </v-icon>
        </button>
      </div>
    </div>
    <div class="cell-footer">
      <input
        v-if="selectable"
        type="checkbox"
        class="cell-select"
        data-testid="review-cell-select"
        :checked="selected"
        title="Pick this entry, then merge the picked entries into one sighting"
        @click.stop
        @change="$emit('toggle-select')"
      >
      <slot name="footer">
        <ReviewTypeField
          :value="type"
          :options="typeOptions"
          :disabled="!editable"
          @commit="commitType"
        />
        <div
          v-if="subtitle || attributeText"
          class="text-grey cell-caption-line"
          :title="attributeText || subtitle"
        >
          {{ attributeText || subtitle }}
        </div>
      </slot>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.review-cell {
  --cell-scale: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  border: 1px solid #3a3a3a;
  border-radius: 4px;
  overflow: hidden;
  background: #1e1e1e;

  &.cell-pending {
    border-color: #ffb300;
  }

  &.cell-editing {
    border-color: #90caf9;
  }

  &.cell-positive {
    border-color: #4caf50;
  }

  &.cell-negative {
    border-color: #f44336;
  }

  &.cell-selected {
    border-color: #ce93d8;
    box-shadow: inset 0 0 0 1px #ce93d8;
  }
}

// Sighting entries: the counted view is outlined, the others step back.
.chip-counted {
  outline: 2px solid #4caf50;
  outline-offset: -2px;
}

.chip-uncounted {
  opacity: 0.7;
}

.cell-view-strip {
  display: flex;
  flex: 0 0 auto;
  gap: 2px;
  min-width: 0;
  background: #161616;
}

.view-strip-item {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  min-width: 0;
  font-size: calc(10.5px * var(--cell-scale));
  line-height: calc(18px * var(--cell-scale));

  &.view-uncounted .view-strip-caption {
    color: #9e9e9e;
  }
}

.view-strip-caption {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.view-strip-button {
  flex: 0 0 auto;
  padding: 0 2px;
  background: none;
  border: none;
  cursor: pointer;

  &:disabled {
    cursor: default;
    opacity: 0.5;
  }
}

.cell-select {
  float: left;
  margin: calc(4px * var(--cell-scale)) 4px 0 0;
}

.cell-views {
  display: flex;
  flex: 1 1 auto;
  min-height: 32px;
  min-width: 0;
  gap: 2px;
  background: #101010;

  // The entry-wide actions sit on one chip; reveal them from any camera.
  &:hover :deep(.cell-actions) {
    opacity: 1;
  }
}

.cell-footer {
  flex: 0 0 auto;
  padding: calc(3px * var(--cell-scale)) calc(4px * var(--cell-scale));
  min-width: 0;
}

.cell-caption-line {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: calc(11.5px * var(--cell-scale));
  line-height: 1.3;
  margin-top: calc(2px * var(--cell-scale));
}
</style>
