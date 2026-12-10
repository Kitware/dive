<script lang="ts">
import { computed, defineComponent } from 'vue';
import TooltipBtn from '../TooltipButton.vue';

const INDENT_STEP_PX = 12;
const TREE_PREFIX_PX = 20;
const CHECKBOX_LEFT_PAD_PX = 8;
const CHECKBOX_LABEL_GAP_TRIM_PX = 4;

export default defineComponent({
  name: 'TypeItem',

  components: { TooltipBtn },

  props: {
    type: {
      type: String,
      required: true,
    },
    displayText: {
      type: String,
      required: true,
    },
    displayTooltip: {
      type: String,
      default: '',
    },
    confidenceFilterNum: {
      type: Number,
      required: true,
    },
    color: {
      type: String,
      required: true,
    },
    checked: {
      type: Boolean,
      required: true,
    },
    indeterminate: {
      type: Boolean,
      default: false,
    },
    tree: {
      type: Boolean,
      default: false,
    },
    depth: {
      type: Number,
      default: 0,
    },
    hasChildren: {
      type: Boolean,
      default: false,
    },
    expanded: {
      type: Boolean,
      default: false,
    },
    disclosureVisible: {
      type: Boolean,
      default: true,
    },
    width: {
      type: Number,
      default: 300,
    },
    displayMaxButton: {
      type: Boolean,
      default: false,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    isSuppressionType: {
      type: Boolean,
      default: false,
    },
    /** Configured region-overlap percent (0–100]; invalid values fall back to 99. */
    suppressionThreshold: {
      type: Number,
      default: 99,
    },
  },
  emits: ['goToMaxFrame', 'toggleExpanded', 'setCheckedTypes', 'clickEdit'],
  setup(props, { emit }) {
    /* Horizontal padding is the width of checkbox, scrollbar, and edit button */
    const HorizontalPadding = computed(() => {
      if (!props.displayMaxButton) {
        return 42 + 14 + 20;
      }
      return 42 + 14 + 20 + 30;
    });
    const HierarchyPadding = computed(() => (props.tree
      ? (props.depth * INDENT_STEP_PX) + TREE_PREFIX_PX
        - CHECKBOX_LEFT_PAD_PX - CHECKBOX_LABEL_GAP_TRIM_PX
      : 0));
    const cssVars = computed(() => ({
      '--content-width': `${Math.max(
        0,
        props.width - HorizontalPadding.value - HierarchyPadding.value,
      )}px`,
      '--tree-depth': `${props.depth * INDENT_STEP_PX}px`,
    }));
    const effectiveOverlapPercent = computed(() => {
      const p = Number(props.suppressionThreshold);
      if (!Number.isFinite(p) || p <= 0 || p > 100) {
        return 99;
      }
      return p;
    });
    const goToFrame = () => {
      emit('goToMaxFrame', props.type);
    };
    return {
      cssVars,
      effectiveOverlapPercent,
      goToFrame,
    };
  },
});
</script>

<template>
  <v-row
    :style="cssVars"
    class="align-center my-0 type-row"
    :class="['hover-show-parent', { 'tree-row': tree }]"
    :role="tree ? 'listitem' : undefined"
    :aria-level="tree ? depth + 1 : undefined"
  >
    <v-col class="d-flex flex-row py-0 align-center">
      <div
        v-if="tree"
        class="tree-prefix d-flex align-center justify-center"
      >
        <button
          v-if="hasChildren && disclosureVisible"
          type="button"
          class="tree-disclosure"
          :aria-label="`${expanded ? 'Collapse' : 'Expand'} descendants of ${type}`"
          :aria-expanded="expanded"
          @click="$emit('toggleExpanded')"
        >
          <v-icon size="small">
            {{ expanded ? 'mdi-chevron-down' : 'mdi-chevron-right' }}
          </v-icon>
        </button>
        <span
          v-else
          class="tree-disclosure-spacer"
          aria-hidden="true"
        />
      </div>
      <v-checkbox
        :model-value="checked || indeterminate"
        :indeterminate="indeterminate"
        :color="color"
        :disabled="disabled"
        density="compact"
        hide-details
        :class="['my-0', 'type-row-checkbox', { 'pl-2': !tree }]"
        @update:model-value="$emit('setCheckedTypes', $event)"
      >
        <template #label>
          <div class="text-body-medium text-grey-lighten-1 d-flex flex-row nowrap">
            <v-tooltip
              open-delay="200"
              location="bottom"
            >
              <template #activator="{ props }">
                <span
                  class="nowrap"
                  v-bind="props"
                >
                  {{ displayText }}
                </span>
              </template>
              <span>{{ displayTooltip || displayText }}</span>
            </v-tooltip>
            <v-tooltip
              v-if="confidenceFilterNum"
              open-delay="200"
              location="bottom"
              class="align-self-end"
            >
              <template #activator="{ props }">
                <span
                  class="outlined"
                  v-bind="props"
                >
                  {{ `>${confidenceFilterNum}` }}
                </span>
              </template>
              <span>Type has threshold set individually</span>
            </v-tooltip>
            <v-tooltip
              v-if="isSuppressionType"
              open-delay="200"
              location="bottom"
              max-width="280"
            >
              <template #activator="{ props }">
                <v-icon
                  size="small"
                  class="ml-1 suppression-icon"
                  color="orange-darken-2"
                  v-bind="props"
                >
                  mdi-eye-off
                </v-icon>
              </template>
              <span>
                This type is used for suppression.
                Detections lying {{ effectiveOverlapPercent }}% or more under its regions
                are hidden and excluded from counts.
                Detections with an attribute of this name set true stay visible
                with their real type and an eye-off tag.
              </span>
            </v-tooltip>
          </div>
        </template>
      </v-checkbox>
      <v-spacer />
      <v-tooltip
        v-if="displayMaxButton"
        open-delay="100"
        location="bottom"
      >
        <template #activator="{ props }">
          <v-btn
            icon
            class="hover-show-child"
            size="small"
            v-bind="props"
            @click="goToFrame()"
          >
            <v-icon
              size="small"
            >
              mdi-counter
            </v-icon>
          </v-btn>
        </template>
        <span>Go to Max N Frame</span>
      </v-tooltip>

      <v-tooltip
        open-delay="100"
        location="bottom"
      >
        <template #activator="{ props }">
          <v-btn
            class="hover-show-child"
            icon
            size="small"
            v-bind="props"
            @click="$emit('clickEdit', type)"
          >
            <v-icon
              size="small"
            >
              mdi-pencil
            </v-icon>
          </v-btn>
        </template>
        <span>Edit</span>
      </v-tooltip>
    </v-col>
  </v-row>
</template>

<style lang="scss" scoped>
@import 'src/components/styles/hover-reveal.scss';

/* Keep in sync with `TREE_PREFIX_PX`. */
$tree-prefix-width: 20px;

.nowrap {
  white-space: nowrap;
  overflow: hidden;
  max-width: var(--content-width);
  text-overflow: ellipsis;
}

/* Rows are ROW_HEIGHT (30px) tall: v3 items flow, so the v2 overlap from my-1 is gone. */
.type-row-checkbox {
  --v-input-control-height: 30px;
}

/* v2 put 8px between the 24px checkbox and its label (4px in tree rows); the v3
   compact wrapper is 28px, so flat rows need 4px more and tree rows match as-is. */
.type-row:not(.tree-row) :deep(.v-selection-control__wrapper) {
  margin-right: 4px;
}

.tree-prefix {
  flex: 0 0 $tree-prefix-width;
  height: 30px;
  margin-left: var(--tree-depth);
}

.tree-disclosure {
  min-width: $tree-prefix-width;
  width: $tree-prefix-width;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  color: inherit;
  background: transparent;
  cursor: pointer;
}

.tree-disclosure:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 1px;
}

.tree-disclosure-spacer {
  display: inline-block;
  width: $tree-prefix-width;
}

.outlined {
  background-color: gray;
  color: #222;
  font-weight: 600;
  border-radius: 6px;
  margin-left: 4px;
  padding: 0 5px;
  font-size: 12px;
}

.suppression-icon {
  flex-shrink: 0;
  align-self: center;
}
</style>
