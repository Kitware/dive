<script lang="ts">
import {
  computed,
  defineComponent,
  PropType,
  ref,
  watch, mergeProps,
} from 'vue';

import { VisibleAnnotationTypes } from 'vue-media-annotator/layers';
import { DEFAULT_SUPPRESSION_DISPLAY, SuppressionDisplaySettings } from 'vue-media-annotator/types';

import OutlinedLabeledGroup from './OutlinedLabeledGroup.vue';
import ToolbarExpandToggle from './ToolbarExpandToggle.vue';

interface ButtonData {
  id: string;
  icon: string;
  type?: VisibleAnnotationTypes;
  active: boolean;
  description: string;
  click: () => void;
}

export default defineComponent({
  name: 'AnnotationVisibilityMenu',
  components: {
    OutlinedLabeledGroup,
    ToolbarExpandToggle,
  },
  props: {
    visibleModes: {
      type: Array as PropType<(VisibleAnnotationTypes)[]>,
      required: true,
    },
    tailSettings: {
      type: Object as PropType<{ before: number; after: number }>,
      required: true,
    },
    showUserCreatedIcon: {
      type: Boolean,
      default: true,
    },
    showSuppressedTags: {
      type: Boolean,
      default: true,
    },
    suppressionDisplay: {
      type: Object as PropType<SuppressionDisplaySettings>,
      default: () => ({ ...DEFAULT_SUPPRESSION_DISPLAY }),
    },
  },
  emits: [
    'set-annotation-state',
    'update:tail-settings',
    'update:show-user-created-icon',
    'update:show-suppressed-tags',
    'update:suppression-display',
  ],
  setup(props, { emit }) {
    const STORAGE_KEY = 'annotationVisibilityMenu.expanded';

    // Load from localStorage or default to true
    const loadExpandedState = (): boolean => {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored !== null ? stored === 'true' : true;
    };

    const isExpanded = ref(loadExpandedState());

    // Save to localStorage when state changes
    watch(isExpanded, (value) => {
      localStorage.setItem(STORAGE_KEY, String(value));
    });

    const isVisible = (mode: VisibleAnnotationTypes) => props.visibleModes.includes(mode);

    const toggleVisible = (mode: VisibleAnnotationTypes) => {
      if (isVisible(mode)) {
        emit('set-annotation-state', {
          visible: props.visibleModes.filter((m) => m !== mode),
        });
      } else {
        emit('set-annotation-state', {
          visible: props.visibleModes.concat([mode]),
        });
      }
    };

    const toggleExpanded = () => {
      isExpanded.value = !isExpanded.value;
    };

    // Force distinct v-menu instances when toggling collapsed/expanded (Vue 2 patch reuse)
    const layoutKey = computed(() => (isExpanded.value ? 'expanded' : 'collapsed'));

    const viewButtons = computed((): ButtonData[] => (
      /* Only geometry primitives can be visible types right now */
      [
        {
          id: 'rectangle',
          type: 'rectangle',
          icon: 'mdi-vector-square',
          active: isVisible('rectangle'),
          description: 'Rectangle',
          click: () => toggleVisible('rectangle'),
        },
        {
          id: 'Polygon',
          type: 'Polygon',
          icon: 'mdi-vector-polygon',
          active: isVisible('Polygon'),
          description: 'Polygon',
          click: () => toggleVisible('Polygon'),
        },
        {
          id: 'LineString',
          type: 'LineString',
          active: isVisible('LineString'),
          icon: 'mdi-vector-line',
          description: 'Head Tail',
          click: () => toggleVisible('LineString'),
        },
        {
          id: 'text',
          type: 'text',
          active: isVisible('text'),
          icon: 'mdi-format-text',
          description: 'Text',
          click: () => toggleVisible('text'),
        },
        {
          id: 'tooltip',
          type: 'tooltip',
          active: isVisible('tooltip'),
          icon: 'mdi-tooltip-text-outline',
          description: 'Tooltip',
          click: () => toggleVisible('tooltip'),
        },
      ]));

    const primaryViewButtons = computed(
      () => viewButtons.value.filter((button) => button.id !== 'tooltip'),
    );

    const advancedVisibilityActive = computed(
      () => isVisible('tooltip')
        || isVisible('TrackTail')
        || !!props.suppressionDisplay?.enabled,
    );

    const updateTailSettings = (type: 'before' | 'after', event: Event) => {
      const value = Number.parseFloat((event.target as HTMLInputElement).value);
      const settings = { ...props.tailSettings, [type]: value };
      emit('update:tail-settings', settings);
    };

    const toggleShowUserCreatedIcon = () => {
      emit('update:show-user-created-icon', !props.showUserCreatedIcon);
    };

    const toggleShowSuppressedTags = () => {
      emit('update:show-suppressed-tags', !props.showSuppressedTags);
    };

    const patchSuppressionDisplay = (patch: Partial<SuppressionDisplaySettings>) => {
      emit('update:suppression-display', {
        ...DEFAULT_SUPPRESSION_DISPLAY,
        ...props.suppressionDisplay,
        ...patch,
      });
    };

    const toggleSuppressionDisplay = () => {
      patchSuppressionDisplay({ enabled: !props.suppressionDisplay?.enabled });
    };

    const updateSuppressionSlider = (
      key: 'outlineOpacity' | 'fillOpacity',
      event: Event,
    ) => {
      const value = Number.parseFloat((event.target as HTMLInputElement).value);
      patchSuppressionDisplay({ [key]: value });
    };

    const updateSuppressionFillColor = (event: Event) => {
      patchSuppressionDisplay({
        fillColor: (event.target as HTMLInputElement).value,
      });
    };

    return {
      mergeProps,
      isExpanded,
      layoutKey,
      viewButtons,
      primaryViewButtons,
      advancedVisibilityActive,
      isVisible,
      toggleVisible,
      toggleExpanded,
      updateTailSettings,
      toggleShowUserCreatedIcon,
      toggleShowSuppressedTags,
      toggleSuppressionDisplay,
      patchSuppressionDisplay,
      updateSuppressionSlider,
      updateSuppressionFillColor,
    };
  },
});
</script>

<template>
  <span
    data-testid="visibility-bar"
    class="toolbar-group-host"
  >
    <!-- Dropdown mode when collapsed -->
    <v-menu
      v-if="!isExpanded"
      :key="`visibility-${layoutKey}`"
      location="bottom"
      :close-on-content-click="false"
      min-width="300"
    >
      <template #activator="{ props }">
        <v-btn
          variant="elevated"
          data-testid="visibility-buttons-activator"
          v-bind="props"
          class="mx-1 mode-button toolbar-group-activator"
          size="small"
        >
          <v-icon>mdi-eye</v-icon>
          <toolbar-expand-toggle
            :expanded="false"
            @click="toggleExpanded"
          />
        </v-btn>
      </template>
      <v-list data-testid="visibility-buttons-menu" density="compact">
        <v-list-item
          v-for="button in viewButtons"
          :key="`${button.id}-menu`"
          @click="button.click"
        >
          <template #prepend>
            <v-btn
              variant="elevated"
              :color="button.active ? 'grey-darken-2' : ''"
              class="mx-1 mode-button"
              size="small"
              @click.stop
              @click="button.click"
            >
              <v-icon>{{ button.icon }}</v-icon>
            </v-btn>
          </template>

          <v-list-item-title>{{ button.description }}</v-list-item-title>
          <v-checkbox
            v-if="button.id === 'text'"
            :model-value="showUserCreatedIcon"
            density="compact"
            hide-details
            class="mt-0"
            @click.stop
            @update:model-value="toggleShowUserCreatedIcon"
          >
            <template #label>
              <span class="d-inline-flex align-center">
                Show user created/modified
                <v-icon
                  size="small"
                  class="ml-1"
                >
                  mdi-pencil
                </v-icon>
              </span>
            </template>
          </v-checkbox>
          <v-checkbox
            v-if="button.id === 'text'"
            :model-value="showSuppressedTags"
            density="compact"
            hide-details
            class="mt-0"
            @click.stop
            @update:model-value="toggleShowSuppressedTags"
          >
            <template #label>
              <span class="d-inline-flex align-center">
                Show suppressed tags
                <v-icon
                  size="small"
                  class="ml-1"
                >
                  mdi-eye-off
                </v-icon>
                <span class="ml-1 text-medium-emphasis">(labels & tooltips)</span>
              </span>
            </template>
          </v-checkbox>

        </v-list-item>
        <v-list-item>
          <template #prepend>
            <v-btn
              variant="elevated"
              :color="isVisible('TrackTail') ? 'grey-darken-2' : ''"
              class="mx-1 mode-button"
              size="small"
              @click="toggleVisible('TrackTail')"
            >
              <v-icon>mdi-navigation</v-icon>
            </v-btn>
          </template>

          <v-list-item-title>Track Trails</v-list-item-title>

        </v-list-item>
        <v-list-item>
          <template #prepend>
            <v-btn
              variant="elevated"
              :color="suppressionDisplay.enabled ? 'grey-darken-2' : ''"
              class="mx-1 mode-button"
              size="small"
              @click="toggleSuppressionDisplay"
            >
              <v-icon>mdi-eye-off</v-icon>
            </v-btn>
          </template>

          <v-list-item-title>Suppression</v-list-item-title>

        </v-list-item>
        <v-divider />
        <v-list-item v-if="isVisible('TrackTail')">

          <v-card
            data-testid="visibility-menu-tail-settings"
            class="pa-4 flex-column d-flex"
            border
            flat
          >
            <label for="frames-before">Frames before: {{ tailSettings.before }}</label>
            <input
              id="frames-before"
              type="range"
              name="frames-before"
              class="tail-slider-width"
              label
              min="0"
              max="100"
              :value="tailSettings.before"
              @input="updateTailSettings('before', $event)"
            >
            <div class="py-2" />
            <label for="frames-after">Frames after: {{ tailSettings.after }}</label>
            <input
              id="frames-after"
              type="range"
              name="frames-after"
              class="tail-slider-width"
              min="0"
              max="100"
              :value="tailSettings.after"
              @input="updateTailSettings('after', $event)"
            >
          </v-card>

        </v-list-item>
        <v-list-item v-if="suppressionDisplay.enabled">

          <v-card
            data-testid="visibility-menu-suppression-settings"
            class="pa-4 flex-column d-flex"
            border
            flat
          >
            <v-checkbox
              :model-value="suppressionDisplay.dashed"
              label="Dashed outline"
              density="compact"
              hide-details
              class="mt-0"
              @click.stop
              @update:model-value="patchSuppressionDisplay({ dashed: !suppressionDisplay.dashed })"
            />
            <v-checkbox
              :model-value="!!suppressionDisplay.showRegionSuppressed"
              label="Show detections under suppression regions"
              title="Draw detections hidden by a suppression region with this styling. They stay out of the counts."
              density="compact"
              hide-details
              class="mt-0"
              @click.stop
              @update:model-value="patchSuppressionDisplay({ showRegionSuppressed: !suppressionDisplay.showRegionSuppressed })"
            />
            <label
              for="suppression-outline-opacity"
              class="mt-3"
            >
              Outline opacity: {{ Math.round(suppressionDisplay.outlineOpacity * 100) }}%
            </label>
            <input
              id="suppression-outline-opacity"
              type="range"
              class="tail-slider-width"
              min="0"
              max="1"
              step="0.05"
              :value="suppressionDisplay.outlineOpacity"
              @input="updateSuppressionSlider('outlineOpacity', $event)"
            >
            <div class="d-flex align-center mt-3">
              <label for="suppression-fill-color">Fill color</label>
              <input
                id="suppression-fill-color"
                type="color"
                class="ml-2 suppression-color-input"
                :value="suppressionDisplay.fillColor || '#888888'"
                :title="suppressionDisplay.fillColor || '#888888'"
                @input="updateSuppressionFillColor"
              >
            </div>
            <label
              for="suppression-fill-opacity"
              class="mt-3"
            >
              Fill opacity: {{ Math.round(suppressionDisplay.fillOpacity * 100) }}%
            </label>
            <input
              id="suppression-fill-opacity"
              type="range"
              class="tail-slider-width"
              min="0"
              max="1"
              step="0.05"
              :value="suppressionDisplay.fillOpacity"
              @input="updateSuppressionSlider('fillOpacity', $event)"
            >
          </v-card>

        </v-list-item>
      </v-list>
    </v-menu>

    <!-- Full button mode when expanded -->
    <outlined-labeled-group
      v-else
      :key="`visibility-${layoutKey}`"
      data-testid="visibility-buttons-group"
    >
      <template #legend>
        <span class="d-inline-flex align-center">
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-eye
          </v-icon>
          <span>Visibility</span>
          <toolbar-expand-toggle
            :expanded="true"
            @click="toggleExpanded"
          />
        </span>
      </template>
      <template
        v-for="(button, index) in primaryViewButtons"
        :key="`${button.id}-view`"
      >
        <v-menu
          v-if="button.id === 'text'"
          open-on-hover
          location="bottom"
          :close-on-content-click="false"
        >
          <template #activator="{ props }">
            <v-btn
              variant="elevated"
              :data-testid="'visibility-btn-' + index"
              v-bind="props"
              :color="button.active ? 'grey-darken-2' : ''"
              class="mx-1 mode-button"
              size="small"
              @click="button.click"
            >
              <v-icon>{{ button.icon }}</v-icon>
            </v-btn>
          </template>
          <v-card
            data-testid="visibility-text-menu"
            class="pa-4 flex-column d-flex"
            border
          >
            <v-checkbox
              :model-value="showUserCreatedIcon"
              density="compact"
              hide-details
              @update:model-value="toggleShowUserCreatedIcon"
            >
              <template #label>
                <span class="d-inline-flex align-center">
                  Show user created/modified
                  <v-icon
                    size="small"
                    class="ml-1"
                  >
                    mdi-pencil
                  </v-icon>
                </span>
              </template>
            </v-checkbox>
            <v-checkbox
              :model-value="showSuppressedTags"
              density="compact"
              hide-details
              class="mt-2"
              @update:model-value="toggleShowSuppressedTags"
            >
              <template #label>
                <span class="d-inline-flex align-center">
                  Show suppressed tags
                  <v-icon
                    size="small"
                    class="ml-1"
                  >
                    mdi-eye-off
                  </v-icon>
                  <span class="ml-1 text-medium-emphasis">(labels & tooltips)</span>
                </span>
              </template>
            </v-checkbox>
          </v-card>
        </v-menu>
        <v-btn
          v-else
          variant="elevated"
          :data-testid="'visibility-btn-' + index"
          :color="button.active ? 'grey-darken-2' : ''"
          class="mx-1 mode-button"
          size="small"
          @click="button.click"
        >
          <v-icon>{{ button.icon }}</v-icon>
        </v-btn>
      </template>
      <v-menu
        key="visibility-advanced"
        location="bottom"
        :close-on-content-click="false"
        min-width="280"
      >
        <template #activator="{ props: menuProps }">
          <v-tooltip location="bottom">
            <template #activator="{ props: tooltipProps }">
              <v-btn
                variant="elevated"
                data-testid="visibility-advanced-btn"
                v-bind="mergeProps(menuProps, tooltipProps)"
                :color="advancedVisibilityActive ? 'grey-darken-2' : ''"
                class="mx-1 mode-button"
                size="small"
              >
                <v-icon>mdi-tune</v-icon>
              </v-btn>
            </template>
            <span>Advanced settings</span>
          </v-tooltip>
        </template>
        <v-card
          data-testid="visibility-advanced-menu"
          class="pa-3 flex-column d-flex"
          border
        >
          <div class="d-flex align-center advanced-menu-row">
            <v-btn
              variant="elevated"
              :color="isVisible('tooltip') ? 'grey-darken-2' : ''"
              class="mode-button"
              size="small"
              @click="toggleVisible('tooltip')"
            >
              <v-icon>mdi-tooltip-text-outline</v-icon>
            </v-btn>
            <span class="ml-2">Tooltip</span>
          </div>
          <div class="d-flex align-center advanced-menu-row">
            <v-btn
              variant="elevated"
              :color="isVisible('TrackTail') ? 'grey-darken-2' : ''"
              class="mode-button"
              size="small"
              @click="toggleVisible('TrackTail')"
            >
              <v-icon>mdi-navigation</v-icon>
            </v-btn>
            <span class="ml-2">Track Trails</span>
          </div>
          <template v-if="isVisible('TrackTail')">
            <v-divider class="my-2" />
            <label for="frames-before-full">Frames before: {{ tailSettings.before }}</label>
            <input
              id="frames-before-full"
              type="range"
              name="frames-before-full"
              class="tail-slider-width"
              min="0"
              max="100"
              :value="tailSettings.before"
              @input="updateTailSettings('before', $event)"
            >
            <div class="py-2" />
            <label for="frames-after-full">Frames after: {{ tailSettings.after }}</label>
            <input
              id="frames-after-full"
              type="range"
              name="frames-after-full"
              class="tail-slider-width"
              min="0"
              max="100"
              :value="tailSettings.after"
              @input="updateTailSettings('after', $event)"
            >
          </template>
          <div class="d-flex align-center advanced-menu-row">
            <v-btn
              variant="elevated"
              :color="suppressionDisplay.enabled ? 'grey-darken-2' : ''"
              class="mode-button"
              size="small"
              @click="toggleSuppressionDisplay"
            >
              <v-icon>mdi-eye-off</v-icon>
            </v-btn>
            <span class="ml-2">Suppression</span>
            <v-tooltip
              open-delay="200"
              location="bottom"
              max-width="280"
            >
              <template #activator="{ props }">
                <v-icon
                  size="small"
                  class="ml-1"
                  v-bind="props"
                >
                  mdi-help
                </v-icon>
              </template>
              <span>
                Detections flagged with a suppression attribute stay visible
                with their real type. When enabled, they can be drawn with a
                dashed outline, custom fill, and opacity so they are easy to
                distinguish from normal detections.
              </span>
            </v-tooltip>
          </div>
          <template v-if="suppressionDisplay.enabled">
            <v-divider class="my-2" />
            <v-checkbox
              :model-value="suppressionDisplay.dashed"
              label="Dashed outline"
              density="compact"
              hide-details
              class="mt-0"
              @update:model-value="patchSuppressionDisplay({ dashed: !suppressionDisplay.dashed })"
            />
            <v-checkbox
              :model-value="!!suppressionDisplay.showRegionSuppressed"
              label="Show detections under suppression regions"
              title="Draw detections hidden by a suppression region with this styling. They stay out of the counts."
              density="compact"
              hide-details
              class="mt-0"
              @click.stop
              @update:model-value="patchSuppressionDisplay({ showRegionSuppressed: !suppressionDisplay.showRegionSuppressed })"
            />
            <label
              for="suppression-outline-opacity-full"
              class="mt-3"
            >
              Outline opacity: {{ Math.round(suppressionDisplay.outlineOpacity * 100) }}%
            </label>
            <input
              id="suppression-outline-opacity-full"
              type="range"
              class="tail-slider-width"
              min="0"
              max="1"
              step="0.05"
              :value="suppressionDisplay.outlineOpacity"
              @input="updateSuppressionSlider('outlineOpacity', $event)"
            >
            <div class="d-flex align-center mt-3">
              <label for="suppression-fill-color-full">Fill color</label>
              <input
                id="suppression-fill-color-full"
                type="color"
                class="ml-2 suppression-color-input"
                :value="suppressionDisplay.fillColor || '#888888'"
                :title="suppressionDisplay.fillColor || '#888888'"
                @input="updateSuppressionFillColor"
              >
            </div>
            <label
              for="suppression-fill-opacity-full"
              class="mt-3"
            >
              Fill opacity: {{ Math.round(suppressionDisplay.fillOpacity * 100) }}%
            </label>
            <input
              id="suppression-fill-opacity-full"
              type="range"
              class="tail-slider-width"
              min="0"
              max="1"
              step="0.05"
              :value="suppressionDisplay.fillOpacity"
              @input="updateSuppressionSlider('fillOpacity', $event)"
            >
          </template>
        </v-card>
      </v-menu>
    </outlined-labeled-group>
  </span>
</template>

<style scoped lang="scss">
@import './toolbarGroup.scss';

.mode-button {
  border: 1px solid grey;
  min-width: 36px;
}
.tail-slider-width {
  width: 240px;
}
.advanced-menu-row + .advanced-menu-row {
  margin-top: 8px;
}
.suppression-color-input {
  width: 36px;
  height: 24px;
  padding: 0;
  border: 1px solid grey;
  background: transparent;
  cursor: pointer;
}
</style>
