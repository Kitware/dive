<script lang="ts">
import { computed, defineComponent, PropType } from 'vue';

/** Whether a run can start now, what it will do, or why it cannot. */
export interface SegmentToolAvailability {
  ready: boolean;
  /** Why it cannot run; empty when ready. */
  reason: string;
  /** What it will do, shown when ready. */
  description?: string;
}

/**
 * The SAM wand's hover menu: the runs that segment a track across frames
 * ("Segment gap" and "Segment ahead"). Each is shown only when it applies.
 */
export default defineComponent({
  name: 'SegmentToolsMenu',
  props: {
    segmentGap: {
      type: Object as PropType<SegmentToolAvailability | null>,
      default: null,
    },
    segmentAhead: {
      type: Object as PropType<SegmentToolAvailability | null>,
      default: null,
    },
  },
  emits: ['segment-gap', 'segment-ahead'],
  setup(props) {
    const actions = computed(() => [
      props.segmentGap && {
        id: 'segment-gap',
        title: 'Segment gap…',
        icon: 'mdi-vector-selection',
        hint: props.segmentGap.description || 'Segment the interpolated frames between two keyframes',
        ...props.segmentGap,
      },
      props.segmentAhead && {
        id: 'segment-ahead',
        title: 'Segment ahead…',
        icon: 'mdi-fast-forward',
        hint: props.segmentAhead.description || 'Seed each next frame from this annotation\'s center point',
        ...props.segmentAhead,
      },
    ].flatMap((action) => (action ? [action] : [])));
    return { actions };
  },
});
</script>

<template>
  <v-card
    v-if="actions.length"
    class="segment-tools-menu pa-2"
    min-width="300"
    max-width="360"
    data-testid="segment-tools-menu"
  >
    <div class="segment-tools-heading px-1 pb-2">
      <v-icon size="small" class="mr-1">
        mdi-auto-fix
      </v-icon>
      Segment across frames
    </div>
    <!-- A disabled button shows no title of its own -->
    <span
      v-for="action in actions"
      :key="action.id"
      :title="action.ready ? '' : action.reason"
      class="d-block mb-1"
    >
      <v-btn
        block
        variant="tonal"
        color="primary"
        height="auto"
        class="segment-tool-action"
        :disabled="!action.ready"
        :data-testid="`${action.id}-menu-item`"
        @click="$emit(action.id as 'segment-gap' | 'segment-ahead')"
      >
        <v-icon size="large" class="mr-3 flex-shrink-0">
          {{ action.icon }}
        </v-icon>
        <span class="segment-tool-text">
          <span class="segment-tool-title">{{ action.title }}</span>
          <span class="segment-tool-hint">
            {{ action.ready ? action.hint : action.reason }}
          </span>
        </span>
        <v-icon class="ml-2 flex-shrink-0">
          mdi-chevron-right
        </v-icon>
      </v-btn>
    </span>
  </v-card>
</template>

<style scoped>
.segment-tools-heading {
  display: flex;
  align-items: center;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.75;
}

.segment-tool-action {
  justify-content: flex-start;
  padding: 8px 10px !important;
  text-transform: none;
  letter-spacing: normal;
  border: thin solid rgba(var(--v-theme-primary), 0.6);
}

.segment-tool-action :deep(.v-btn__content) {
  width: 100%;
  justify-content: flex-start;
  white-space: normal;
}

.segment-tool-text {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
}

.segment-tool-title {
  font-size: 14px;
  font-weight: 600;
}

.segment-tool-hint {
  font-size: 12px;
  line-height: 1.3;
  opacity: 0.85;
  color: rgb(var(--v-theme-on-surface));
}
</style>
