<script lang="ts">
import {
  defineComponent, ref, PropType, computed, watch,
  Ref,
  reactive,
} from 'vue';
import type { DatasetType } from 'dive-common/apispec';
import FileNameTimeDisplay from 'vue-media-annotator/components/controls/FileNameTimeDisplay.vue';
import {
  Controls,
  EventChart,
  injectAggregateController,
  LineChart,
  Timeline,
} from 'vue-media-annotator/components';
import { clientSettings } from 'dive-common/store/settings';
import context from 'dive-common/store/context';
import {
  useHandler,
  useAttributesFilters,
  useCameraRegistration,
  useCameraStore,
  useSelectedCamera,
  useTime,
} from '../../src/provides';

export default defineComponent({
  components: {
    Controls,
    EventChart,
    FileNameTimeDisplay,
    LineChart,
    Timeline,
  },
  props: {
    lineChartData: {
      type: Array as PropType<unknown[]>,
      required: true,
    },
    eventChartData: {
      type: Object as PropType<Record<string, unknown>>,
      required: true,
    },
    groupChartData: {
      type: Object as PropType<Record<string, unknown>>,
      required: true,
    },
    datasetType: {
      type: String as PropType<DatasetType>,
      required: true,
    },
    collapsed: {
      type: Boolean,
      default: false,
    },
    isDefaultImage: {
      type: Boolean as PropType<boolean>,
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
  emits: ['update:collapsed', 'select-group'],
  setup(_, { emit }) {
    const handler = useHandler();
    const currentView = ref('Detections');
    const ticks = ref([0.25, 0.5, 0.75, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0, 7.0, 8.0]);
    const cameraStore = useCameraStore();
    const multiCam = ref(cameraStore.camMap.value.size > 1);
    const selectedCamera = useSelectedCamera();
    const activeCountSettings = ref(false);
    const countView: Ref<'tracks' | 'detections'> = ref(clientSettings.timelineCountSettings.defaultView);
    const help = reactive({
      countType: 'Swap between counting tracks vs counting detections',
      showTotal: 'In the graph show a line for the total counts',
    });

    const hasGroups = computed(
      () => !!cameraStore.camMap.value.get(selectedCamera.value)?.groupStore.sorted.value.length,
    );
    const { timelineEnabled, attributeTimelineData } = useAttributesFilters();
    // Format the Attribute data if it is available
    const attributeData = computed(() => {
      if (timelineEnabled.value) {
        let startFrame = Infinity;
        let endFrame = -Infinity;
        attributeTimelineData.value.forEach((item) => {
          startFrame = Math.min(startFrame, item.minFrame);
          endFrame = Math.max(endFrame, item.maxFrame);
        });
        const timelineData = attributeTimelineData.value.map((item) => item.data);
        return {
          startFrame,
          endFrame,
          data: timelineData,
        };
      }
      return null;
    });
    /**
     * Toggles on and off the individual timeline views
     * Resizing is handled by the Annator itself.
     */
    function toggleView(type: 'Detections' | 'Events' | 'Groups' | 'Attributes') {
      currentView.value = type;
      emit('update:collapsed', false);
    }
    watch(timelineEnabled, () => {
      if (!timelineEnabled.value && currentView.value === 'Attributes') {
        toggleView('Events');
      }
    });

    const toggleCountView = () => {
      if (countView.value === 'detections') {
        countView.value = 'tracks';
      } else {
        countView.value = 'detections';
      }
      clientSettings.timelineCountSettings.defaultView = countView.value;
    };

    function handleSelectTrack(trackId: number, modifiers?: { ctrl: boolean }) {
      handler.trackSelect(trackId, false, modifiers);
    }

    const aggregateController = injectAggregateController();
    const {
      volume, setVolume, setSpeed, speed,
    } = aggregateController.value;
    /**
     * Registration-frame markers for the Timeline work-area, shown ONLY
     * while the Camera Registration panel is open (the same signal the
     * viewer's registrationActive keys off) -- outside that tab the timeline
     * stays exactly as it is today.
     *
     * Observation frames are camA-local, but the Timeline draws in the
     * SELECTED camera's local frame space. Those two spaces only coincide
     * when the rig drops no frames (or when camA happens to be selected):
     * a rig whose cameras drop frames independently accumulates an offset,
     * putting every marker a frame or two off. Translate through the aligned
     * timeline, and drop markers whose capture has no frame on the selected
     * camera -- there is no honest place to draw those.
     */
    const cameraRegistration = useCameraRegistration();
    const registrationMarkers = computed(() => {
      if (context.state.active !== 'CameraRegistration') {
        return [];
      }
      const key = cameraRegistration.activePairKey();
      // Touch observations so edits recompute the markers.
      // eslint-disable-next-line no-void
      void cameraRegistration.observations.value;
      if (!key) {
        return [];
      }
      const [camA] = key.split('::');
      const target = selectedCamera.value;
      return cameraRegistration.framesForPair(key)
        // Only frames that actually carry points. A producer records the
        // candidates it considered and discarded too (auto-register proposes
        // more frames than it matches, then prunes) -- those have no points
        // and nothing to toggle, so a marker for them is just noise on the
        // scrubber. The frame list still lists them with their skip reason.
        .filter((row) => row.frame !== null && row.count > 0)
        .map((row) => ({
          frame: aggregateController.value.translateCameraFrame(camA, row.frame as number, target),
          enabled: row.enabled,
        }))
        .filter((marker): marker is { frame: number; enabled: boolean } => (
          marker.frame !== undefined
        ));
    });
    // The timeline charts (line/event charts) are built from trackStores in
    // the selected camera's own local frame space. Under an aligned timeline
    // (SEAL feature 5) the aggregate controller's frame/maxFrame/seek operate
    // in global slot space, which diverges from local frames -- so the
    // playhead, axis extent, and chart click-seeks all stay in local space:
    // time.frame + the selected camera's maxFrame, with seeks translated
    // through seekCameraFrame. All three are passthroughs when alignment
    // isn't active. (Controls.vue's main scrubber correctly stays in global
    // space; mixing that maxFrame here with a local playhead caused drift.)
    const { frame: localFrame } = useTime();
    const timelineMaxFrame = computed(() => {
      try {
        return aggregateController.value.getController(selectedCamera.value).maxFrame.value;
      } catch {
        // Selected camera's annotator hasn't mounted yet (e.g. mid load);
        // fall back to the aggregate max rather than throwing.
        return aggregateController.value.maxFrame.value;
      }
    });
    function seekToFrame(frame: number) {
      aggregateController.value.seekCameraFrame(selectedCamera.value, frame);
    }
    return {
      currentView,
      toggleView,
      maxFrame: timelineMaxFrame,
      multiCam,
      frame: localFrame,
      seek: seekToFrame,
      volume,
      setVolume,
      speed,
      setSpeed,
      ticks,
      hasGroups,
      attributeData,
      registrationMarkers,
      timelineEnabled,
      activeCountSettings,
      clientSettings,
      countView,
      help,
      toggleCountView,
      handleSelectTrack,
    };
  },
});
</script>

<template>
  <v-col
    data-testid="controls-container"
    :style="bottomLayout
      ? 'position: relative; padding: 0px; margin: 0px; width: 100%; height: 100%; display: flex; flex-direction: column; min-height: 0;'
      : 'position: absolute; bottom: 0px; padding: 0px; margin: 0px; width: 100%;'"
  >
    <Controls
      :is-default-image="isDefaultImage"
      :dataset-type="datasetType"
      :bottom-layout="bottomLayout"
      :wrap-bottom-controls="wrapBottomControls"
    >
      <template #timelineControls>
        <div data-testid="timeline-view-buttons" :style="{ 'min-width': bottomLayout && wrapBottomControls ? 'auto' : '270px', 'white-space': 'nowrap', width: bottomLayout && wrapBottomControls ? 'auto' : '100%' }">
          <v-tooltip
            v-if="!bottomLayout || !wrapBottomControls"
            open-delay="200"
            location="bottom"
          >
            <template #activator="{ props }">
              <v-icon
                data-testid="timeline-collapse-toggle"
                size="small"
                v-bind="props"
                @click="$emit('update:collapsed', !collapsed)"
              >
                {{ collapsed ? 'mdi-chevron-up-box' : 'mdi-chevron-down-box' }}
              </v-icon>
            </template>
            <span>Collapse/Expand Timeline</span>
          </v-tooltip>

          <v-menu
            v-model="activeCountSettings"
            location="top start"
            :offset="8"
            :close-on-content-click="false"
            open-on-hover
            open-delay="750"
            close-delay="500"
          >
            <template #activator="{ props }">
              <v-btn
                class="ml-1"
                :class="{ 'timeline-button': currentView !== 'Detections' || collapsed }"
                :variant="currentView === 'Detections' && !collapsed ? 'outlined' : 'flat'"
                size="x-small"
                tab-index="-1"
                v-bind="props"
                @click="toggleView('Detections')"
              >
                <span class="mr-1"># of</span>{{ countView }}
              </v-btn>
            </template>
            <v-card
              data-testid="timeline-count-settings-menu"
              border
              class="pa-2 pr-4"
              color="blue-grey-darken-3"
              style="overflow-y: none"
            >
              <v-card-title>
                Count Settings
              </v-card-title>
              <v-card-text>
                <v-row
                  class="align-center"
                  density="compact"
                >
                  <v-col
                    cols="10"
                    class="py-1"
                  >
                    <v-btn size="small" @click="toggleCountView()">
                      Swap to {{ countView === 'detections' ? 'Tracks' : 'Detections' }}
                    </v-btn>
                  </v-col>
                  <v-col
                    cols="2"
                    class="py-1 d-flex align-center justify-end"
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
                      <span>{{ help.countType }}</span>
                    </v-tooltip>
                  </v-col>
                </v-row>
                <v-row
                  class="align-center"
                  density="compact"
                >
                  <v-col
                    cols="10"
                    class="py-1"
                  >
                    <v-switch
                      v-model="clientSettings.timelineCountSettings.totalCount"
                      label="Show Total Count"
                      class="my-0 ml-1 pt-0"
                      density="compact"
                      hide-details
                    />
                  </v-col>
                  <v-col
                    cols="2"
                    class="py-1 d-flex align-center justify-end"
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
                      <span>{{ help.showTotal }}</span>
                    </v-tooltip>
                  </v-col>
                </v-row>
              </v-card-text>
            </v-card>
          </v-menu>
          <v-btn
            class="ml-1"
            :class="{ 'timeline-button': currentView !== 'Events' || collapsed }"
            :variant="currentView === 'Events' && !collapsed ? 'outlined' : 'flat'"
            size="x-small"
            tab-index="-1"
            @click="toggleView('Events')"
          >
            Events
          </v-btn>
          <v-btn
            v-if="!multiCam && hasGroups"
            class="ml-1"
            :class="{ 'timeline-button': currentView !== 'Groups' || collapsed }"
            :variant="currentView === 'Groups' && !collapsed ? 'outlined' : 'flat'"
            size="x-small"
            tab-index="-1"
            @click="toggleView('Groups')"
          >
            Groups
          </v-btn>
          <v-btn
            v-if="!multiCam && timelineEnabled"
            class="ml-1"
            :class="{ 'timeline-button': currentView !== 'Attributes' || collapsed }"
            :variant="currentView === 'Attributes' && !collapsed ? 'outlined' : 'flat'"
            size="x-small"
            tab-index="-1"
            @click="toggleView('Attributes')"
          >
            Attributes
          </v-btn>
        </div>
      </template>
      <template #middle>
        <div
          data-testid="controls-middle-content"
          class="d-inline-flex align-center"
          :class="{ 'middle-content-bottom': bottomLayout }"
        >
          <file-name-time-display
            v-if="datasetType === 'image-sequence' || datasetType === 'large-image' || datasetType === 'multi'"
            :class="bottomLayout ? 'filename-toolbar' : 'text-middle px-3'"
            display-type="filename"
            :truncate-filename="bottomLayout"
          />
          <span
            v-else-if="datasetType === 'video'"
            class="video-media-controls"
            :class="{ 'video-media-controls--bottom': bottomLayout && wrapBottomControls }"
          >
            <span class="volume-control">
              <v-menu
                :close-on-content-click="false"
                location="top start"
                open-on-hover
                close-delay="500"
                open-delay="250"
              >
                <template #activator="{ props }">
                  <v-btn
                    icon
                    size="small"
                    :title="volume === 0 ? 'Unmute' : 'Mute'"
                    v-bind="props"
                    @click="(!volume && setVolume(1)) || (volume && setVolume(0))"
                  >
                    <v-icon>
                      {{ volume === 0 ? 'mdi-volume-off' : 'mdi-volume-medium' }}
                    </v-icon>
                  </v-btn>
                </template>
                <v-card
                  data-testid="controls-volume-menu"
                  class="media-slider-card"
                >
                  <v-slider
                    class="media-slider"
                    :model-value="volume"
                    min="0"
                    max="1.0"
                    step="0.05"
                    direction="vertical"
                    hide-details
                    @update:model-value="setVolume"
                  />
                  <b class="media-slider-label">{{ volume * 100 }}%</b>
                </v-card>
              </v-menu>
            </span>
            <span class="speed-control">
              <v-menu
                :close-on-content-click="false"
                location="top start"
                open-on-hover
                close-delay="500"
                open-delay="250"
              >
                <template #activator="{ props }">
                  <v-badge
                    :model-value="speed != 1.0"
                    color="#0277bd88"
                    text-color="white"
                    :content="`${speed}X`"
                    location="top end"
                    floating
                  >
                    <v-btn
                      icon
                      size="small"
                      title="Reset playback speed"
                      v-bind="props"
                      @click="setSpeed(1)"
                    >
                      <v-icon>mdi-speedometer</v-icon>
                    </v-btn>
                  </v-badge>
                </template>
                <v-card
                  data-testid="controls-speed-menu"
                  class="media-slider-card"
                  rounded="lg"
                >
                  <v-slider
                    class="media-slider"
                    :model-value="ticks.indexOf(speed)"
                    min="0"
                    :max="ticks.length - 1"
                    step="1"
                    show-ticks="always"
                    :tick-size="4"
                    direction="vertical"
                    hide-details
                    @update:model-value="setSpeed(ticks[$event])"
                  />
                  <b class="media-slider-label">{{ speed }}x</b>
                </v-card>
              </v-menu>
            </span>
            <file-name-time-display
              class="text-middle video-time-display"
              :class="{ 'video-time-display--bottom': bottomLayout && wrapBottomControls }"
              display-type="time"
            />
            <v-tooltip
              v-if="!bottomLayout || !wrapBottomControls"
              open-delay="200"
              location="bottom"
            >
              <template #activator="{ props }">
                <v-icon
                  size="small"
                  class="video-info-icon"
                  v-bind="props"
                >
                  mdi-information
                </v-icon>
              </template>
              <span>
                annotation framerate may be downsampled.
                <br>
                frame numbers start at zero.
              </span>
            </v-tooltip>
          </span>
          <v-tooltip
            v-if="datasetType !== 'video' && (!bottomLayout || !wrapBottomControls)"
            open-delay="200"
            location="bottom"
          >
            <template #activator="{ props }">
              <v-icon
                size="small"
                class="mx-2"
                v-bind="props"
              >
                mdi-information
              </v-icon>
            </template>
            <span>
              annotation framerate may be downsampled.
              <br>
              frame numbers start at zero.
            </span>
          </v-tooltip>
        </div>
      </template>
    </Controls>
    <Timeline
      v-if="(!collapsed)"
      :max-frame="maxFrame"
      :frame="frame"
      :display="!collapsed"
      :dataset-type="datasetType"
      :bottom-layout="bottomLayout"
      :markers="registrationMarkers"
      @seek="seek"
    >
      <template
        #child="{
          startFrame,
          endFrame,
          maxFrame: childMaxFrame,
          clientWidth,
          clientHeight,
          margin,
        }"
      >
        <line-chart
          v-if="currentView === 'Detections'"
          :start-frame="startFrame"
          :end-frame="endFrame"
          :max-frame="childMaxFrame"
          :data="lineChartData"
          :client-width="clientWidth"
          :client-height="clientHeight"
          :margin="margin"
        />
        <event-chart
          v-if="currentView === 'Events'"
          :start-frame="startFrame"
          :end-frame="endFrame"
          :max-frame="childMaxFrame"
          :data="eventChartData"
          :client-width="clientWidth"
          :margin="margin"
          @select-track="handleSelectTrack"
        />
        <event-chart
          v-if="currentView === 'Groups'"
          :start-frame="startFrame"
          :end-frame="endFrame"
          :max-frame="childMaxFrame"
          :data="groupChartData"
          :client-width="clientWidth"
          :margin="margin"
          @select-track="$emit('select-group', $event)"
        />
        <line-chart
          v-if="currentView === 'Attributes'"
          :start-frame="startFrame"
          :end-frame="endFrame"
          :max-frame="endFrame"
          :data="attributeData ? attributeData.data : []"
          :client-width="clientWidth"
          :client-height="clientHeight"
          :margin="margin"
          :atrributes-chart="true"
        />
      </template>
    </Timeline>
  </v-col>
</template>

<style lang="scss" scoped>
.text-middle {
  vertical-align: baseline;
  font-family: monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: bold;
}
.timeline-button {
  border: thin solid transparent;
}
.middle-content-bottom {
  display: flex;
  align-items: center;
  white-space: nowrap;
  overflow-x: hidden;
  overflow-y: visible;
  min-width: 0;
}
.middle-content-bottom .filename-toolbar {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
}

.video-media-controls {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.volume-control {
  display: inline-flex;
  padding-left: 16px;
}

.speed-control {
  display: inline-flex;
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  justify-content: center;
  align-items: center;
  overflow: visible;
}

.speed-control :deep(.v-badge) {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  width: 28px;
  height: 28px;
  overflow: visible;
}

.speed-control :deep(.v-badge__wrapper) {
  width: 28px;
  height: 28px;
  justify-content: center;
  align-items: center;
  overflow: visible;
}

.speed-control :deep(.v-badge__badge) {
  min-width: 32px;
  justify-content: center;
  pointer-events: none;
}

.video-time-display {
  margin-left: 28px;
}

.video-time-display--bottom {
  margin-left: 4px;
}

.video-media-controls--bottom .volume-control {
  padding-left: 6px;
}

.video-media-controls--bottom .speed-control {
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
}

.video-info-icon {
  margin-left: 4px;
}

.media-slider-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow: visible;
  width: 56px;
  padding: 12px 16px 8px;
}

.media-slider-label {
  font-size: 11px;
  margin-top: 4px;
}

.media-slider-card :deep(.media-slider.v-input--vertical > .v-input__control) {
  min-height: 140px;
}
</style>
