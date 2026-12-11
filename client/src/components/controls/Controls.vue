<script lang="ts">
import {
  defineComponent, reactive, watch, ref, computed,
  PropType,
} from 'vue';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import context from 'dive-common/store/context';
import { clientSettings } from 'dive-common/store/settings';
import { DatasetType, useApi } from 'dive-common/apispec';
import { computeGapGradient } from 'dive-common/alignedTimeline';
import { frameToTimestamp } from 'vue-media-annotator/utils';
import { injectAggregateController } from '../annotators/useMediaController';
import {
  useTime, useTrackFilters, useDatasetId, useAlignedView,
} from '../../provides';

export default defineComponent({
  name: 'Controls',
  props: {
    isDefaultImage: {
      type: Boolean as () => boolean,
      required: true,
    },
    datasetType: {
      type: String as PropType<DatasetType>,
      required: true,
    },
    bottomLayout: {
      type: Boolean,
      default: false,
    },
    wrapBottomControls: {
      type: Boolean,
      default: false,
    },
  },
  setup(props) {
    const data = reactive({
      frame: 0,
      dragging: false,
    });
    const mediaController = injectAggregateController().value;
    let alignedView: ReturnType<typeof useAlignedView> | undefined;
    try {
      alignedView = useAlignedView();
    } catch {
      // aligned view store may not be provided in tests or minimal embeds.
    }
    /**
     * The raw screen-delta camera sync is only offered while the transform
     * -aware aligned view (the Align button) is unavailable: once every
     * camera has a calibration transform, Align is the single place to link
     * pan/zoom, and this cruder link (which assumes identical pixel scale
     * between panes) would just be a second, worse toggle for the same thing.
     */
    const rawSyncAvailable = computed(() => mediaController.cameras.value.length > 1
      && !alignedView?.available.value);
    const toggleRawSync = () => {
      if (rawSyncAvailable.value) {
        mediaController.toggleSynchronizeCameras(!mediaController.cameraSync.value);
      }
    };
    // If transforms become available while the raw sync is on, switch it off:
    // its toggle is hidden from that point, and the aligned-view link stands
    // down while raw sync is enabled, so a stuck-on raw sync would silently
    // block the Align button's linking with no visible control to clear it.
    watch(rawSyncAvailable, (available) => {
      if (!available && mediaController.cameraSync.value) {
        mediaController.toggleSynchronizeCameras(false);
      }
    }, { immediate: true });
    const isVideo = computed(() => props.datasetType === 'video');
    const { frameRate } = useTime();
    const { visible } = usePrompt();
    const trackFilters = useTrackFilters();
    const { saveConfig } = useApi();
    const datasetId = useDatasetId();
    const activeLockedCamera = ref(false);
    const activeTimeFilter = ref(false);
    watch(mediaController.frame, (frame) => {
      if (!data.dragging) {
        data.frame = frame;
      }
    });
    const dragHandler = {
      start() { data.dragging = true; },
      end() { data.dragging = false; },
    };
    function input(value: number) {
      // Match Timeline.vue: always seek whole frames. Without step=1 the
      // v-slider emits floats on click/drag, which image seek uses as-is.
      const frame = Math.round(value);
      if (mediaController.frame.value !== frame) {
        mediaController.seek(frame);
      }
      data.frame = frame;
    }

    /**
     * A CSS gradient overlay marking timeline slots where at least one camera
     * has no frame (SEAL feature 5's aligned timeline, see alignedTimeline.ts).
     * Uses a gradient rather than one element per gap so this stays cheap
     * regardless of how many gaps there are. Each band is centered on the
     * v-slider thumb position for its slot (see computeGapGradient); this is
     * a lightweight visual approximation drawn under the v-slider, not
     * pixel-exact with its clickable thumb track.
     */
    const alignedGapGradient = computed(() => computeGapGradient(
      mediaController.alignedGapSlots.value,
      mediaController.maxFrame.value,
    ));
    const alignedGapCount = computed(() => mediaController.alignedGapSlots.value.length);
    function togglePlay(_: HTMLElement, keyEvent: KeyboardEvent) {
      // Prevent scroll from spacebar and other default effects.
      keyEvent.preventDefault();
      if (mediaController.playing.value) {
        mediaController.pause();
      } else {
        mediaController.play();
      }
    }
    function toggleEnhancements() {
      context.toggle('ImageEnhancements');
    }
    const transitionVal = ref(!!clientSettings.annotatorPreferences.lockedCamera.transition);
    const multBoundsVal = ref(!!clientSettings.annotatorPreferences.lockedCamera.multiBounds);
    watch(() => clientSettings, () => {
      transitionVal.value = !!clientSettings.annotatorPreferences.lockedCamera.transition;
      multBoundsVal.value = !!clientSettings.annotatorPreferences.lockedCamera.multiBounds;
    }, { deep: true, immediate: true });

    const timeFilterActive = computed(() => trackFilters.timeFilters.value !== null);
    const timeFilterMin = computed(() => trackFilters.timeFilters.value?.[0] ?? 0);
    const timeFilterMax = computed(() => trackFilters.timeFilters.value?.[1] ?? mediaController.maxFrame.value);

    function saveTimeFilter() {
      saveConfig(datasetId.value, { timeFilters: trackFilters.timeFilters.value });
    }

    function handleTimeFilterClick() {
      if (!timeFilterActive.value) {
        // Not enabled: enable and open settings
        trackFilters.setTimeFilters([0, mediaController.maxFrame.value]);
        saveTimeFilter();
        activeTimeFilter.value = true;
      } else if (activeTimeFilter.value) {
        // Enabled and settings open: disable and close
        trackFilters.setTimeFilters(null);
        saveTimeFilter();
        activeTimeFilter.value = false;
      } else {
        // Enabled but settings closed: just open settings
        activeTimeFilter.value = true;
      }
    }

    function updateTimeFilterMin(value: number) {
      const current = trackFilters.timeFilters.value;
      if (current) {
        const newMin = Math.max(0, Math.min(value, current[1]));
        trackFilters.setTimeFilters([newMin, current[1]]);
        saveTimeFilter();
      }
    }

    function updateTimeFilterMax(value: number) {
      const current = trackFilters.timeFilters.value;
      if (current) {
        const newMax = Math.min(mediaController.maxFrame.value, Math.max(value, current[0]));
        trackFilters.setTimeFilters([current[0], newMax]);
        saveTimeFilter();
      }
    }

    /**
     * Vuetify 2 applied these sliders on release (`@change`); v4's
     * update:model-value fires on every drag tick, and each apply refilters every
     * track. While dragging, show the value on the slider and apply it on `end`.
     * Keyboard and other non-drag changes still apply at once.
     */
    const timeFilterDrag = reactive({
      dragging: false,
      min: null as number | null,
      max: null as number | null,
    });
    const timeFilterMinDisplay = computed(() => timeFilterDrag.min ?? timeFilterMin.value);
    const timeFilterMaxDisplay = computed(() => timeFilterDrag.max ?? timeFilterMax.value);
    function previewTimeFilterMin(value: number) {
      if (timeFilterDrag.dragging) {
        timeFilterDrag.min = value;
      } else {
        updateTimeFilterMin(value);
      }
    }
    function previewTimeFilterMax(value: number) {
      if (timeFilterDrag.dragging) {
        timeFilterDrag.max = value;
      } else {
        updateTimeFilterMax(value);
      }
    }
    function startTimeFilterDrag() {
      timeFilterDrag.dragging = true;
    }
    function endTimeFilterDrag() {
      timeFilterDrag.dragging = false;
      const { min, max } = timeFilterDrag;
      timeFilterDrag.min = null;
      timeFilterDrag.max = null;
      if (min !== null) updateTimeFilterMin(min);
      if (max !== null) updateTimeFilterMax(max);
    }

    function formatTimestamp(frame: number) {
      if (!isVideo.value || !frameRate.value) {
        return null;
      }
      return frameToTimestamp(frame, frameRate.value);
    }

    function timestampToFrame(timestamp: string): number | null {
      if (!frameRate.value) return null;
      const parts = timestamp.split(':');
      if (parts.length !== 3) return null;
      const hours = parseInt(parts[0], 10);
      const minutes = parseInt(parts[1], 10);
      const seconds = parseInt(parts[2], 10);
      if (Number.isNaN(hours) || Number.isNaN(minutes) || Number.isNaN(seconds)) return null;
      const totalSeconds = hours * 3600 + minutes * 60 + seconds;
      return Math.round(totalSeconds * frameRate.value);
    }

    const minFrameInput = ref(String(timeFilterMin.value));
    const maxFrameInput = ref(String(timeFilterMax.value));
    const minTimeInput = ref(formatTimestamp(timeFilterMin.value) ?? '00:00:00');
    const maxTimeInput = ref(formatTimestamp(timeFilterMax.value) ?? '00:00:00');

    watch(timeFilterMin, (val) => {
      minFrameInput.value = String(val);
      minTimeInput.value = formatTimestamp(val) ?? '00:00:00';
    });
    watch(timeFilterMax, (val) => {
      maxFrameInput.value = String(val);
      maxTimeInput.value = formatTimestamp(val) ?? '00:00:00';
    });

    function applyMinFrame() {
      const val = parseInt(minFrameInput.value, 10);
      if (!Number.isNaN(val) && val >= 0 && val <= mediaController.maxFrame.value) {
        updateTimeFilterMin(val);
      } else {
        minFrameInput.value = String(timeFilterMin.value);
      }
    }

    function applyMaxFrame() {
      const val = parseInt(maxFrameInput.value, 10);
      if (!Number.isNaN(val) && val >= 0 && val <= mediaController.maxFrame.value) {
        updateTimeFilterMax(val);
      } else {
        maxFrameInput.value = String(timeFilterMax.value);
      }
    }

    function applyMinTime() {
      const frame = timestampToFrame(minTimeInput.value);
      if (frame !== null && frame >= 0 && frame <= mediaController.maxFrame.value) {
        updateTimeFilterMin(frame);
      } else {
        minTimeInput.value = formatTimestamp(timeFilterMin.value) ?? '00:00:00';
      }
    }

    function applyMaxTime() {
      const frame = timestampToFrame(maxTimeInput.value);
      if (frame !== null && frame >= 0 && frame <= mediaController.maxFrame.value) {
        updateTimeFilterMax(frame);
      } else {
        maxTimeInput.value = formatTimestamp(timeFilterMax.value) ?? '00:00:00';
      }
    }

    return {
      activeLockedCamera,
      activeTimeFilter,
      data,
      mediaController,
      rawSyncAvailable,
      toggleRawSync,
      dragHandler,
      input,
      alignedGapGradient,
      alignedGapCount,
      togglePlay,
      toggleEnhancements,
      visible,
      clientSettings,
      transitionVal,
      multBoundsVal,
      trackFilters,
      timeFilterActive,
      timeFilterMin,
      timeFilterMax,
      handleTimeFilterClick,
      updateTimeFilterMin,
      updateTimeFilterMax,
      timeFilterMinDisplay,
      timeFilterMaxDisplay,
      previewTimeFilterMin,
      previewTimeFilterMax,
      startTimeFilterDrag,
      endTimeFilterDrag,
      isVideo,
      frameRate,
      formatTimestamp,
      minFrameInput,
      maxFrameInput,
      minTimeInput,
      maxTimeInput,
      applyMinFrame,
      applyMaxFrame,
      applyMinTime,
      applyMaxTime,
    };
  },
});
</script>

<template>
  <div
    v-mousetrap="[
      { bind: 'left', handler: mediaController.prevFrame, disabled: visible() },
      { bind: 'right', handler: mediaController.nextFrame, disabled: visible() },
      { bind: 'space', handler: togglePlay, disabled: visible() },
      { bind: 'f', handler: mediaController.nextFrame, disabled: visible() },
      { bind: 'd', handler: mediaController.prevFrame, disabled: visible() },
      {
        bind: 'l',
        handler: toggleRawSync,
        disabled: visible(),
      },
    ]"
    data-testid="controls-bar"
    :class="{ 'controls-bottom-layout': bottomLayout }"
    style="position: relative;"
  >
    <v-card
      class="px-4 py-1"
      rounded="0"
    >
      <!-- Plain wrapper so the test id sits on the slider's box in Vuetify 2 and 3
        (Vuetify 2's VSlider forwards $attrs to its inner <input>). -->
      <div data-testid="controls-frame-slider">
        <v-slider
          hide-details
          :min="0"
          :max="mediaController.maxFrame.value"
          step="1"
          :model-value="data.frame"
          @start="dragHandler.start"
          @end="dragHandler.end"
          @update:model-value="input"
        />
      </div>
      <div
        v-if="alignedGapCount > 0"
        class="aligned-gap-indicator"
        :style="{ background: alignedGapGradient }"
        :title="`${alignedGapCount} timeline slot(s) with a missing camera frame`"
      />
      <v-row
        data-testid="controls-row"
        no-gutters
        :class="{
          'bottom-controls-row': wrapBottomControls,
          'bottom-controls-row-nowrap': !wrapBottomControls,
        }"
      >
        <v-col
          data-testid="controls-left"
          class="pl-1 py-1 flex-grow-0 flex-shrink-1"
          :class="{ 'bottom-controls-left': bottomLayout }"
        >
          <div class="d-flex align-center w-100">
            <slot
              justify="start"
              name="timelineControls"
            />
          </div>
        </v-col>
        <v-col
          v-if="bottomLayout"
          data-testid="controls-actions"
          class="py-1 d-flex align-center bottom-controls-actions"
          style="min-width: auto;"
        >
          <v-btn
            icon
            size="small"
            title="(d, left-arrow) previous frame"
            @click="mediaController.prevFrame"
          >
            <v-icon>mdi-skip-previous</v-icon>
          </v-btn>
          <v-btn
            v-if="!mediaController.playing.value"
            icon
            size="small"
            title="(space) Play"
            @click="mediaController.play"
          >
            <v-icon>mdi-play</v-icon>
          </v-btn>
          <v-btn
            v-else
            icon
            size="small"
            title="(space) Pause"
            @click="mediaController.pause"
          >
            <v-icon>mdi-pause</v-icon>
          </v-btn>
          <v-btn
            icon
            size="small"
            title="(f, right-arrow) next frame"
            @click="mediaController.nextFrame"
          >
            <v-icon>mdi-skip-next</v-icon>
          </v-btn>
          <v-divider vertical class="mx-1" />
          <v-menu
            v-model="activeTimeFilter"
            location="bottom start"
            :offset="8"
            content-class="time-filter-menu-content"
            :close-on-content-click="false"
            open-on-hover
            open-delay="750"
            close-delay="500"
          >
            <template #activator="{ props }">
              <v-btn
                data-testid="controls-time-filter-btn"
                icon
                size="small"
                :color="timeFilterActive ? 'primary' : 'default'"
                variant="text"
                title="Filter tracks by time range"
                v-bind="props"
                @click="handleTimeFilterClick"
              >
                <v-icon>
                  {{ timeFilterActive ? 'mdi-filter' : 'mdi-filter-outline' }}
                </v-icon>
              </v-btn>
            </template>
            <v-card
              data-testid="controls-time-filter-menu"
              border
              class="pa-2 pr-4"
              color="blue-grey-darken-3"
              style="overflow-y: none"
            >
              <v-card-title>
                Time Filter Settings
              </v-card-title>
              <v-card-text>
                <v-row class="align-center" density="compact">
                  <v-col>
                    <div class="text-body-small mb-2">
                      Filter tracks to only show those that intersect with this time range.
                    </div>
                  </v-col>
                </v-row>
                <div v-if="timeFilterActive">
                  <v-row class="align-center time-filter-row" density="compact">
                    <v-col cols="auto" class="time-filter-label">
                      Min Frame:
                    </v-col>
                    <v-col>
                      <v-slider
                        :model-value="timeFilterMinDisplay"
                        :min="0"
                        :max="mediaController.maxFrame.value"
                        step="1"
                        density="compact"
                        hide-details
                        thumb-label="always"
                        @update:model-value="previewTimeFilterMin"
                        @start="startTimeFilterDrag"
                        @end="endTimeFilterDrag"
                      >
                        <template v-if="isVideo" #append>
                          <v-text-field
                            v-model="minTimeInput"
                            class="time-filter-input"
                            density="compact"
                            variant="outlined"
                            hide-details
                            placeholder="HH:MM:SS"
                            @blur="applyMinTime"
                            @keyup.enter="applyMinTime"
                          />
                        </template>
                      </v-slider>
                    </v-col>
                  </v-row>
                  <v-row class="align-center time-filter-row" density="compact">
                    <v-col cols="auto" class="time-filter-label">
                      Max Frame:
                    </v-col>
                    <v-col>
                      <v-slider
                        :model-value="timeFilterMaxDisplay"
                        :min="0"
                        :max="mediaController.maxFrame.value"
                        step="1"
                        density="compact"
                        hide-details
                        thumb-label="always"
                        @update:model-value="previewTimeFilterMax"
                        @start="startTimeFilterDrag"
                        @end="endTimeFilterDrag"
                      >
                        <template v-if="isVideo" #append>
                          <v-text-field
                            v-model="maxTimeInput"
                            class="time-filter-input"
                            density="compact"
                            variant="outlined"
                            hide-details
                            placeholder="HH:MM:SS"
                            @blur="applyMaxTime"
                            @keyup.enter="applyMaxTime"
                          />
                        </template>
                      </v-slider>
                    </v-col>
                  </v-row>
                </div>
                <p v-else>
                  Click the filter icon to enable time filtering
                </p>
              </v-card-text>
            </v-card>
          </v-menu>
          <v-menu
            v-model="activeLockedCamera"
            location="start bottom"
            :close-on-content-click="false"
            open-on-hover
            open-delay="750"
            close-delay="500"
          >
            <template #activator="{ props }">
              <v-btn
                data-testid="controls-lock-camera-btn"
                icon
                size="small"
                :color="clientSettings.annotatorPreferences.lockedCamera.enabled ? 'primary' : 'default'"
                variant="text"
                title="center camera on selected track"
                v-bind="props"
                @click="clientSettings.annotatorPreferences.lockedCamera.enabled = !clientSettings.annotatorPreferences.lockedCamera.enabled"
              >
                <v-icon>
                  {{ clientSettings.annotatorPreferences.lockedCamera.enabled ? 'mdi-lock-check' : 'mdi-lock-open' }}
                </v-icon>
              </v-btn>
            </template>
            <v-card
              data-testid="controls-lock-camera-menu"
              border
              class="pa-2 pr-4"
              color="blue-grey-darken-3"
              style="overflow-y: none"
            >
              <v-card-title>
                Locked Camera Settings
              </v-card-title>
              <v-card-text v-if="clientSettings.annotatorPreferences.lockedCamera">
                <v-row class="align-center" density="compact">
                  <v-col>
                    <v-switch
                      v-model="transitionVal"
                      label="Transition"
                      density="compact"
                      hide-details
                      @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = clientSettings.annotatorPreferences.lockedCamera.transition ? false : 200"
                    />
                  </v-col>
                  <v-col
                    cols="2"
                    class="d-flex align-center justify-end"
                  >
                    <v-tooltip
                      open-delay="200"
                      location="bottom"
                    >
                      <template #activator="{ props }">
                        <v-icon
                          size="small"
                          v-bind="props"
                        >
                          mdi-help
                        </v-icon>
                      </template>
                      <span>Enables a transition to see where in the image the selected track is located</span>
                    </v-tooltip>
                  </v-col>
                </v-row>
                <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.transition" class="align-center" density="compact">
                  <v-col>
                    Transition Time (ms):
                  </v-col>
                  <v-col>
                    <v-slider
                      :model-value="clientSettings.annotatorPreferences.lockedCamera.transition"
                      min="100"
                      max="2000"
                      step="50"
                      density="compact"
                      hide-details
                      thumb-label="always"
                      @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = $event"
                    />
                  </v-col>
                </v-row>
                <v-row class="align-center" density="compact">
                  <v-col>
                    <v-switch
                      v-model="multBoundsVal"
                      label="Multiply Bounds"
                      density="compact"
                      hide-details
                      @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = clientSettings.annotatorPreferences.lockedCamera.multiBounds ? false : 2"
                    />
                  </v-col>
                  <v-col
                    cols="2"
                    class="d-flex align-center justify-end"
                  >
                    <v-tooltip
                      open-delay="200"
                      location="bottom"
                    >
                      <template #activator="{ props }">
                        <v-icon
                          size="small"
                          v-bind="props"
                        >
                          mdi-help
                        </v-icon>
                      </template>
                      <span>If set this will zoom into a Y times the bounds around the selected track.  If not set it will use the current zoom level</span>
                    </v-tooltip>
                  </v-col>
                </v-row>
                <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.multiBounds" class="align-center" density="compact">
                  <v-col>
                    Multiply Bounds:
                  </v-col>
                  <v-col>
                    <v-slider
                      :model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds"
                      min="1"
                      max="4"
                      step="0.1"
                      density="compact"
                      hide-details
                      thumb-label="always"
                      @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = $event"
                    />
                  </v-col>
                </v-row>
              </v-card-text>
            </v-card>
          </v-menu>
          <v-btn
            icon
            size="small"
            title="(r)eset pan and zoom"
            @click="mediaController.resetZoom"
          >
            <v-icon>mdi-image-filter-center-focus</v-icon>
          </v-btn>
          <v-badge
            :model-value="!isDefaultImage"
            color="warning"
            dot
            location="bottom end"
          >
            <v-btn
              data-testid="controls-image-adjust-btn"
              icon
              size="small"
              :title="!isDefaultImage ? 'Image Adjustments (Modified)' : 'Image Adjustments'"
              @click="toggleEnhancements"
            >
              <v-icon>mdi-contrast-box</v-icon>
            </v-btn>
          </v-badge>
          <v-btn
            v-if="rawSyncAvailable"
            icon
            size="small"
            :color="mediaController.cameraSync.value ? 'primary' : 'default'"
            variant="text"
            title="Synchronize camera controls"
            @click="toggleRawSync"
          >
            <v-icon>
              {{ mediaController.cameraSync.value ? 'mdi-link' : 'mdi-link-off' }}
            </v-icon>
          </v-btn>
        </v-col>
        <template v-else>
          <v-col
            data-testid="controls-playback-buttons"
            class="py-1 flex-grow-0 flex-shrink-1 d-flex align-center"
            :class="{ 'bottom-controls-actions': bottomLayout }"
            :style="{ 'min-width': bottomLayout ? 'auto' : '100px' }"
          >
            <v-btn
              icon
              size="small"
              title="(d, left-arrow) previous frame"
              @click="mediaController.prevFrame"
            >
              <v-icon>mdi-skip-previous</v-icon>
            </v-btn>
            <v-btn
              v-if="!mediaController.playing.value"
              icon
              size="small"
              title="(space) Play"
              @click="mediaController.play"
            >
              <v-icon>mdi-play</v-icon>
            </v-btn>
            <v-btn
              v-else
              icon
              size="small"
              title="(space) Pause"
              @click="mediaController.pause"
            >
              <v-icon>mdi-pause</v-icon>
            </v-btn>
            <v-btn
              icon
              size="small"
              title="(f, right-arrow) next frame"
              @click="mediaController.nextFrame"
            >
              <v-icon>mdi-skip-next</v-icon>
            </v-btn>
            <!-- Control buttons inline in bottom layout -->
            <template v-if="bottomLayout">
              <v-divider vertical class="mx-1" />
              <v-menu
                v-model="activeTimeFilter"
                location="start bottom"
                :close-on-content-click="false"
                open-on-hover
                open-delay="750"
                close-delay="500"
              >
                <template #activator="{ props }">
                  <v-btn
                    data-testid="controls-time-filter-btn"
                    icon
                    size="small"
                    :color="timeFilterActive ? 'primary' : 'default'"
                    variant="text"
                    title="Filter tracks by time range"
                    v-bind="props"
                    @click="handleTimeFilterClick"
                  >
                    <v-icon>
                      {{ timeFilterActive ? 'mdi-filter' : 'mdi-filter-outline' }}
                    </v-icon>
                  </v-btn>
                </template>
                <v-card
                  data-testid="controls-time-filter-menu"
                  border
                  class="pa-2 pr-4"
                  color="blue-grey-darken-3"
                  style="overflow-y: none"
                >
                  <v-card-title>
                    Time Filter Settings
                  </v-card-title>
                  <v-card-text>
                    <v-row class="align-center" density="compact">
                      <v-col>
                        <div class="text-body-small mb-2">
                          Filter tracks to only show those that intersect with this time range.
                        </div>
                      </v-col>
                    </v-row>
                    <div v-if="timeFilterActive">
                      <v-row class="align-center time-filter-row" density="compact">
                        <v-col cols="auto" class="time-filter-label">
                          Min Frame:
                        </v-col>
                        <v-col>
                          <v-slider
                            :model-value="timeFilterMinDisplay"
                            :min="0"
                            :max="mediaController.maxFrame.value"
                            step="1"
                            density="compact"
                            hide-details
                            thumb-label="always"
                            @update:model-value="previewTimeFilterMin"
                            @start="startTimeFilterDrag"
                            @end="endTimeFilterDrag"
                          >
                            <template v-if="isVideo" #append>
                              <v-text-field
                                v-model="minTimeInput"
                                class="time-filter-input"
                                density="compact"
                                variant="outlined"
                                hide-details
                                placeholder="HH:MM:SS"
                                @blur="applyMinTime"
                                @keyup.enter="applyMinTime"
                              />
                            </template>
                          </v-slider>
                        </v-col>
                      </v-row>
                      <v-row class="align-center time-filter-row" density="compact">
                        <v-col cols="auto" class="time-filter-label">
                          Max Frame:
                        </v-col>
                        <v-col>
                          <v-slider
                            :model-value="timeFilterMaxDisplay"
                            :min="0"
                            :max="mediaController.maxFrame.value"
                            step="1"
                            density="compact"
                            hide-details
                            thumb-label="always"
                            @update:model-value="previewTimeFilterMax"
                            @start="startTimeFilterDrag"
                            @end="endTimeFilterDrag"
                          >
                            <template v-if="isVideo" #append>
                              <v-text-field
                                v-model="maxTimeInput"
                                class="time-filter-input"
                                density="compact"
                                variant="outlined"
                                hide-details
                                placeholder="HH:MM:SS"
                                @blur="applyMaxTime"
                                @keyup.enter="applyMaxTime"
                              />
                            </template>
                          </v-slider>
                        </v-col>
                      </v-row>
                    </div>
                    <div v-else>
                      <p>Click the filter icon to enable time filtering</p>
                    </div>
                  </v-card-text>
                </v-card>
              </v-menu>
              <v-menu
                v-model="activeLockedCamera"
                location="start bottom"
                :close-on-content-click="false"
                open-on-hover
                open-delay="750"
                close-delay="500"
              >
                <template #activator="{ props }">
                  <v-btn
                    data-testid="controls-lock-camera-btn"
                    icon
                    size="small"
                    :color="clientSettings.annotatorPreferences.lockedCamera.enabled ? 'primary' : 'default'"
                    variant="text"
                    title="center camera on selected track"
                    v-bind="props"
                    @click="clientSettings.annotatorPreferences.lockedCamera.enabled = !clientSettings.annotatorPreferences.lockedCamera.enabled"
                  >
                    <v-icon>
                      {{ clientSettings.annotatorPreferences.lockedCamera.enabled ? 'mdi-lock-check' : 'mdi-lock-open' }}
                    </v-icon>
                  </v-btn>
                </template>
                <v-card
                  data-testid="controls-lock-camera-menu"
                  border
                  class="pa-2 pr-4"
                  color="blue-grey-darken-3"
                  style="overflow-y: none"
                >
                  <v-card-title>
                    Locked Camera Settings
                  </v-card-title>
                  <v-card-text v-if="clientSettings.annotatorPreferences.lockedCamera">
                    <v-row class="align-center" density="compact">
                      <v-col>
                        <v-switch
                          v-model="transitionVal"
                          label="Transition"
                          density="compact"
                          hide-details
                          @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = clientSettings.annotatorPreferences.lockedCamera.transition ? false : 200"
                        />
                      </v-col>
                      <v-col
                        cols="2"
                        class="d-flex align-center justify-end"
                      >
                        <v-tooltip
                          open-delay="200"
                          location="bottom"
                        >
                          <template #activator="{ props }">
                            <v-icon
                              size="small"
                              v-bind="props"
                            >
                              mdi-help
                            </v-icon>
                          </template>
                          <span>Enables a transition to see where in the image the selected track is located</span>
                        </v-tooltip>
                      </v-col>
                    </v-row>
                    <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.transition" class="align-center" density="compact">
                      <v-col>
                        Transition Time (ms):
                      </v-col>
                      <v-col>
                        <v-slider
                          :model-value="clientSettings.annotatorPreferences.lockedCamera.transition"
                          min="100"
                          max="2000"
                          step="50"
                          density="compact"
                          hide-details
                          thumb-label="always"
                          @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = $event"
                        />
                      </v-col>
                    </v-row>
                    <v-row class="align-center" density="compact">
                      <v-col>
                        <v-switch
                          v-model="multBoundsVal"
                          label="Multiply Bounds"
                          density="compact"
                          hide-details
                          @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = clientSettings.annotatorPreferences.lockedCamera.multiBounds ? false : 2"
                        />
                      </v-col>
                      <v-col
                        cols="2"
                        class="d-flex align-center justify-end"
                      >
                        <v-tooltip
                          open-delay="200"
                          location="bottom"
                        >
                          <template #activator="{ props }">
                            <v-icon
                              size="small"
                              v-bind="props"
                            >
                              mdi-help
                            </v-icon>
                          </template>
                          <span>If set this will zoom into a Y times the bounds around the selected track. If not set it will use the current zoom level</span>
                        </v-tooltip>
                      </v-col>
                    </v-row>
                    <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.multiBounds" class="align-center" density="compact">
                      <v-col>
                        Multiply Bounds:
                      </v-col>
                      <v-col>
                        <v-slider
                          :model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds"
                          min="1"
                          max="4"
                          step="0.1"
                          density="compact"
                          hide-details
                          thumb-label="always"
                          @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = $event"
                        />
                      </v-col>
                    </v-row>
                  </v-card-text>
                </v-card>
              </v-menu>
              <v-btn
                icon
                size="small"
                title="(r)eset pan and zoom"
                @click="mediaController.resetZoom"
              >
                <v-icon>mdi-image-filter-center-focus</v-icon>
              </v-btn>
              <v-badge
                :model-value="!isDefaultImage"
                color="warning"
                dot
                location="bottom end"
              >
                <v-btn
                  data-testid="controls-image-adjust-btn"
                  icon
                  size="small"
                  :title="!isDefaultImage ? 'Image Adjustments (Modified)' : 'Image Adjustments'"
                  @click="toggleEnhancements"
                >
                  <v-icon>mdi-contrast-box</v-icon>
                </v-btn>
              </v-badge>
              <v-btn
                v-if="rawSyncAvailable"
                icon
                size="small"
                :color="mediaController.cameraSync.value ? 'primary' : 'default'"
                variant="text"
                title="Synchronize camera controls"
                @click="toggleRawSync"
              >
                <v-icon>
                  {{ mediaController.cameraSync.value ? 'mdi-link' : 'mdi-link-off' }}
                </v-icon>
              </v-btn>
            </template>
          </v-col>
          <v-col
            data-testid="controls-middle"
            class="pl-1 py-1"
            :class="{ 'bottom-controls-middle': bottomLayout }"
          >
            <slot name="middle" />
          </v-col>
          <v-col
            v-if="!bottomLayout"
            data-testid="controls-actions"
            class="pl-1 py-1 flex-grow-0 flex-shrink-1 d-flex"
            align="right"
          >
            <v-menu
              v-model="activeTimeFilter"
              location="start bottom"
              :close-on-content-click="false"
              open-on-hover
              open-delay="750"
              close-delay="500"
            >
              <template #activator="{ props }">
                <v-btn
                  data-testid="controls-time-filter-btn"
                  icon
                  size="small"
                  :color="timeFilterActive ? 'primary' : 'default'"
                  variant="text"
                  title="Filter tracks by time range"
                  v-bind="props"
                  @click="handleTimeFilterClick"
                >
                  <v-icon>
                    {{ timeFilterActive ? 'mdi-filter' : 'mdi-filter-outline' }}
                  </v-icon>
                </v-btn>
              </template>
              <v-card
                data-testid="controls-time-filter-menu"
                border
                class="pa-2 pr-4"
                color="blue-grey-darken-3"
                style="overflow-y: none"
              >
                <v-card-title>
                  Time Filter Settings
                </v-card-title>
                <v-card-text>
                  <v-row class="align-center" density="compact">
                    <v-col>
                      <div class="text-body-small mb-2">
                        Filter tracks to only show those that intersect with this time range.
                      </div>
                    </v-col>
                  </v-row>
                  <div v-if="timeFilterActive">
                    <v-row class="align-center time-filter-row" density="compact">
                      <v-col cols="auto" class="time-filter-label">
                        Min Frame:
                      </v-col>
                      <v-col>
                        <v-slider
                          :model-value="timeFilterMinDisplay"
                          :min="0"
                          :max="mediaController.maxFrame.value"
                          step="1"
                          density="compact"
                          hide-details
                          thumb-label="always"
                          @update:model-value="previewTimeFilterMin"
                          @start="startTimeFilterDrag"
                          @end="endTimeFilterDrag"
                        >
                          <template v-if="isVideo" #append>
                            <v-text-field
                              v-model="minTimeInput"
                              class="time-filter-input"
                              density="compact"
                              variant="outlined"
                              hide-details
                              placeholder="HH:MM:SS"
                              @blur="applyMinTime"
                              @keyup.enter="applyMinTime"
                            />
                          </template>
                        </v-slider>
                      </v-col>
                    </v-row>
                    <v-row class="align-center time-filter-row" density="compact">
                      <v-col cols="auto" class="time-filter-label">
                        Max Frame:
                      </v-col>
                      <v-col>
                        <v-slider
                          :model-value="timeFilterMaxDisplay"
                          :min="0"
                          :max="mediaController.maxFrame.value"
                          step="1"
                          density="compact"
                          hide-details
                          thumb-label="always"
                          @update:model-value="previewTimeFilterMax"
                          @start="startTimeFilterDrag"
                          @end="endTimeFilterDrag"
                        >
                          <template v-if="isVideo" #append>
                            <v-text-field
                              v-model="maxTimeInput"
                              class="time-filter-input"
                              density="compact"
                              variant="outlined"
                              hide-details
                              placeholder="HH:MM:SS"
                              @blur="applyMaxTime"
                              @keyup.enter="applyMaxTime"
                            />
                          </template>
                        </v-slider>
                      </v-col>
                    </v-row>
                  </div>
                  <div v-else>
                    <p>Click the filter icon to enable time filtering</p>
                  </div>
                </v-card-text>
              </v-card>
            </v-menu>
            <v-menu
              v-model="activeLockedCamera"
              location="start bottom"
              :close-on-content-click="false"
              open-on-hover
              open-delay="750"
              close-delay="500"
            >
              <template #activator="{ props }">
                <v-btn
                  data-testid="controls-lock-camera-btn"
                  icon
                  size="small"
                  :color="clientSettings.annotatorPreferences.lockedCamera.enabled ? 'primary' : 'default'"
                  variant="text"
                  title="center camera on selected track"
                  v-bind="props"
                  @click="clientSettings.annotatorPreferences.lockedCamera.enabled = !clientSettings.annotatorPreferences.lockedCamera.enabled"
                >
                  <v-icon>
                    {{ clientSettings.annotatorPreferences.lockedCamera.enabled ? 'mdi-lock-check' : 'mdi-lock-open' }}
                  </v-icon>
                </v-btn>
              </template>
              <v-card
                data-testid="controls-lock-camera-menu"
                border
                class="pa-2 pr-4"
                color="blue-grey-darken-3"
                style="overflow-y: none"
              >
                <v-card-title>
                  Locked Camera Settings
                </v-card-title>
                <v-card-text v-if="clientSettings.annotatorPreferences.lockedCamera">
                  <v-row class="align-center" density="compact">
                    <v-col>
                      <v-switch
                        v-model="transitionVal"
                        label="Transition"
                        density="compact"
                        hide-details
                        @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = clientSettings.annotatorPreferences.lockedCamera.transition ? false : 200"
                      />
                    </v-col>
                    <v-col
                      cols="2"
                      class="d-flex align-center justify-end"
                    >
                      <v-tooltip
                        open-delay="200"
                        location="bottom"
                      >
                        <template #activator="{ props }">
                          <v-icon
                            size="small"
                            v-bind="props"
                          >
                            mdi-help
                          </v-icon>
                        </template>
                        <span>Enables a transition to see where in the image the selected track is located</span>
                      </v-tooltip>
                    </v-col>
                  </v-row>
                  <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.transition" class="align-center" density="compact">
                    <v-col>
                      Transition Time (ms):
                    </v-col>
                    <v-col>
                      <v-slider
                        :model-value="clientSettings.annotatorPreferences.lockedCamera.transition"
                        min="100"
                        max="2000"
                        step="50"
                        density="compact"
                        hide-details
                        thumb-label="always"
                        @update:model-value="clientSettings.annotatorPreferences.lockedCamera.transition = $event"
                      />
                    </v-col>
                  </v-row>
                  <v-row class="align-center" density="compact">
                    <v-col>
                      <v-switch
                        v-model="multBoundsVal"
                        label="Multiply Bounds"
                        density="compact"
                        hide-details
                        @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = clientSettings.annotatorPreferences.lockedCamera.multiBounds ? false : 2"
                      />
                    </v-col>
                    <v-col
                      cols="2"
                      class="d-flex align-center justify-end"
                    >
                      <v-tooltip
                        open-delay="200"
                        location="bottom"
                      >
                        <template #activator="{ props }">
                          <v-icon
                            size="small"
                            v-bind="props"
                          >
                            mdi-help
                          </v-icon>
                        </template>
                        <span>If set this will zoom into a Y times the bounds around the selected track.  If not set it will use the current zoom level</span>
                      </v-tooltip>
                    </v-col>
                  </v-row>
                  <v-row v-if="!!clientSettings.annotatorPreferences.lockedCamera.multiBounds" class="align-center" density="compact">
                    <v-col>
                      Multiply Bounds:
                    </v-col>
                    <v-col>
                      <v-slider
                        :model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds"
                        min="1"
                        max="4"
                        step="0.1"
                        density="compact"
                        hide-details
                        thumb-label="always"
                        @update:model-value="clientSettings.annotatorPreferences.lockedCamera.multiBounds = $event"
                      />
                    </v-col>
                  </v-row>
                </v-card-text>
              </v-card>
            </v-menu>
            <v-btn
              icon
              size="small"
              title="(r)eset pan and zoom"
              @click="mediaController.resetZoom"
            >
              <v-icon>mdi-image-filter-center-focus</v-icon>
            </v-btn>
            <v-badge
              :model-value="!isDefaultImage"
              color="warning"
              dot
              location="bottom end"
            >
              <v-btn
                data-testid="controls-image-adjust-btn"
                icon
                size="small"
                :title="!isDefaultImage ? 'Image Adjustments (Modified)' : 'Image Adjustments'"
                @click="toggleEnhancements"
              >
                <v-icon>mdi-contrast-box</v-icon>
              </v-btn>
            </v-badge>

            <v-btn
              v-if="rawSyncAvailable"
              icon
              size="small"
              :color="mediaController.cameraSync.value ? 'primary' : 'default'"
              variant="text"
              title="Synchronize camera controls"
              @click="toggleRawSync"
            >
              <v-icon>
                {{ mediaController.cameraSync.value ? 'mdi-link' : 'mdi-link-off' }}
              </v-icon>
            </v-btn>
          </v-col>
        </template>
      </v-row>
      <div
        v-if="bottomLayout"
        data-testid="controls-bottom-filename"
        class="bottom-controls-filename px-1 py-1"
      >
        <slot name="middle" />
      </div>
    </v-card>
  </div>
</template>

<style scoped>
.aligned-gap-indicator {
  height: 4px;
  margin: -8px 0 4px;
  border-radius: 2px;
}

.bottom-controls-row {
  flex-wrap: nowrap;
}

.bottom-controls-row-nowrap {
  flex-wrap: nowrap;
}

.bottom-controls-row .bottom-controls-left {
  flex: 0 0 auto;
}

.bottom-controls-row .bottom-controls-actions {
  flex: 0 0 auto;
  flex-wrap: nowrap;
}

.controls-bottom-layout {
  flex-shrink: 0;
}

.bottom-controls-filename {
  display: flex;
  align-items: baseline;
  overflow-x: hidden;
  overflow-y: visible;
  white-space: nowrap;
  min-width: 0;
}

.bottom-controls-row-nowrap .bottom-controls-left {
  flex: 0 0 auto;
}

.bottom-controls-row-nowrap .bottom-controls-middle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.bottom-controls-row-nowrap .bottom-controls-actions {
  flex: 0 0 auto;
  margin-left: auto;
  justify-content: flex-end;
}

.time-filter-label {
  white-space: nowrap;
  padding-right: 8px;
}

.time-filter-input {
  width: 96px;
  margin-top: -6px;
  flex: 0 0 auto;
}

.time-filter-input :deep(input) {
  text-align: center;
  font-size: 12px;
  padding: 0 4px;
}
</style>

<style lang="scss">
/* Teleported menu content; must be unscoped */
.time-filter-menu-content {
  z-index: 20;
}
</style>
