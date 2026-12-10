<script lang="ts">
import {
  computed,
  defineComponent,
  ref,
  watch, mergeProps,
} from 'vue';
import {
  useCameraStore,
  useHandler,
  useSelectedCamera,
  useSelectedTrackId,
  useTime,
  useTrackFilters,
  useEditingMode,
} from 'vue-media-annotator/provides';
import { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import { Mousetrap } from 'vue-media-annotator/types';

import OutlinedLabeledGroup from './OutlinedLabeledGroup.vue';
import ToolbarExpandToggle from './ToolbarExpandToggle.vue';

interface ToolbarButton {
  id: string;
  icon: string;
  tooltip: string;
  action?: () => void;
  disabled?: boolean;
  color?: string;
  menu?: { items: Array<{ label: string; action: () => void }> };
}

export default defineComponent({
  name: 'MultiCamToolbar',
  components: {
    OutlinedLabeledGroup,
    ToolbarExpandToggle,
  },
  setup() {
    const selectedCamera = useSelectedCamera();
    const selectedTrackId = useSelectedTrackId();
    const cameraStore = useCameraStore();
    const handler = useHandler();
    const { frame } = useTime();
    const enabledTracksRef = useTrackFilters().enabledAnnotations;
    const inEditingMode = useEditingMode();

    const cameras = computed(() => cameraStore.orderedCameraNames());
    const canary = ref(false);
    const STORAGE_KEY = 'multiCamToolbar.expanded';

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

    function _depend(): boolean {
      return canary.value;
    }

    // Get info about which cameras have tracks/detections for selected track
    const cameraTrackInfo = computed(() => {
      const info: Record<string, { hasTrack: boolean; hasDetection: boolean }> = {};
      _depend();
      if (
        selectedTrackId.value !== null
        && selectedCamera.value
        && enabledTracksRef.value.length > 0
      ) {
        cameraStore.camMap.value.forEach((camera, key) => {
          const track = camera.trackStore.getPossible(selectedTrackId.value as AnnotationId);
          const hasTrack = track !== undefined && track.features.length > 0;
          info[key] = {
            hasTrack,
            hasDetection:
              hasTrack
              && camera.trackStore
                .get(selectedTrackId.value as AnnotationId)
                ?.getFeature(frame.value)[0] !== null,
          };
        });
      }
      return info;
    });

    const camerasWithTrack = computed(
      () => Object.entries(cameraTrackInfo.value).filter(([, v]) => v.hasTrack).length,
    );

    const currentCameraHasTrack = computed(
      () => cameraTrackInfo.value[selectedCamera.value]?.hasTrack ?? false,
    );

    const currentCameraHasDetection = computed(
      () => cameraTrackInfo.value[selectedCamera.value]?.hasDetection ?? false,
    );

    const currentCameraIsDetection = computed(() => {
      if (selectedTrackId.value === null) return false;
      const track = cameraStore.camMap.value.get(selectedCamera.value)
        ?.trackStore.getPossible(selectedTrackId.value);
      // State edits must update the actions even without a camera/selection change.
      if (!track?.revision.value) return false;
      return track.featureIndex.length === 1;
    });

    const deleteTrackTooltip = computed(() => (
      currentCameraIsDetection.value
        ? 'Delete detection from current camera'
        : 'Delete track from current camera'
    ));

    // Other cameras that don't have this track (available for linking)
    const linkableCameras = computed(() => cameras.value.filter(
      (cam) => !cameraTrackInfo.value[cam]?.hasTrack,
    ));

    // Can unlink when current camera has track and multiple cameras have the track
    const canUnlink = computed(
      () => currentCameraHasTrack.value && camerasWithTrack.value > 1,
    );

    // Can link when there are cameras without the track
    const canLink = computed(() => linkableCameras.value.length > 0);

    // When only one camera can be linked, skip the picker menu
    const singleLinkableCamera = computed(
      () => (linkableCameras.value.length === 1 ? linkableCameras.value[0] : null),
    );

    const useLinkMenu = computed(() => canLink.value && linkableCameras.value.length > 1);

    // The opposite camera (first camera that isn't the currently selected one)
    const oppositeCamera = computed(() => cameras.value.find(
      (cam) => cam !== selectedCamera.value,
    ));

    // Delete detection from current camera/frame
    const deleteDetection = async () => {
      if (selectedTrackId.value === null || !selectedCamera.value) return;
      canary.value = !canary.value;
      const track = cameraStore.getTrack(selectedTrackId.value, selectedCamera.value);
      const allTracks = cameraStore.getTrackAll(selectedTrackId.value);
      if (track.length === 1) {
        await handler.removeTrack([selectedTrackId.value], allTracks.length > 1, selectedCamera.value);
        if (allTracks.length === 1) {
          handler.trackSelect(null, false);
        }
      } else {
        track.toggleKeyframe(frame.value);
      }
    };

    // Delete entire track from current camera
    const deleteTrackFromCamera = async () => {
      if (selectedTrackId.value === null || !selectedCamera.value) return;
      canary.value = !canary.value;
      const allTracks = cameraStore.getTrackAll(selectedTrackId.value);
      await handler.removeTrack([selectedTrackId.value], allTracks.length > 1, selectedCamera.value);
      if (allTracks.length === 1) {
        handler.trackSelect(null, false);
      }
    };

    // Unlink current camera from track
    const unlinkCurrentCamera = () => {
      if (selectedTrackId.value === null || !selectedCamera.value) return;
      handler.unlinkCameraTrack(selectedTrackId.value, selectedCamera.value);
      canary.value = !canary.value;
    };

    // Start linking to another camera
    const startLinkingToCamera = (camera: string) => {
      if (inEditingMode.value) {
        handler.trackSelect(selectedTrackId.value, false);
      }
      if (selectedCamera.value !== camera) {
        handler.selectCamera(camera, false);
      }
      handler.startLinking(camera);
    };

    // Edit or create detection on a camera
    const editOnCamera = (camera: string) => {
      handler.selectCamera(camera, true);
    };

    // Edit on the opposite camera
    const editOnOppositeCamera = () => {
      if (oppositeCamera.value) {
        editOnCamera(oppositeCamera.value);
      }
    };

    const linkToAvailableCamera = () => {
      if (singleLinkableCamera.value) {
        startLinkingToCamera(singleLinkableCamera.value);
      }
    };

    const toggleExpanded = () => {
      isExpanded.value = !isExpanded.value;
    };

    const toolbarButtons = computed((): ToolbarButton[] => {
      // Ensure reactivity by accessing canary
      _depend();
      const buttons: ToolbarButton[] = [
        {
          id: 'edit-opposite',
          icon: 'mdi-pencil-plus',
          tooltip: `Edit detection on ${oppositeCamera.value} (e)`,
          action: editOnOppositeCamera,
        },
      ];

      if (canLink.value) {
        if (singleLinkableCamera.value) {
          buttons.push({
            id: 'link',
            icon: 'mdi-link-variant-plus',
            tooltip: `Link track to ${singleLinkableCamera.value}`,
            action: linkToAvailableCamera,
          });
        } else {
          buttons.push({
            id: 'link',
            icon: 'mdi-link-variant-plus',
            tooltip: 'Link track to camera',
            menu: {
              items: linkableCameras.value.map((cam) => ({
                label: `Link to ${cam}`,
                action: () => startLinkingToCamera(cam),
              })),
            },
          });
        }
      } else {
        buttons.push({
          id: 'unlink',
          icon: 'mdi-link-variant-minus',
          tooltip: 'Unlink track from current camera',
          action: unlinkCurrentCamera,
          disabled: !canUnlink.value,
          color: canUnlink.value ? 'warning' : undefined,
        });
      }

      if (!currentCameraIsDetection.value) {
        buttons.push({
          id: 'delete-detection',
          icon: 'mdi-star-minus',
          tooltip: 'Delete detection from current camera',
          action: deleteDetection,
          disabled: !currentCameraHasDetection.value,
        });
      }
      buttons.push({
        id: 'delete-track',
        icon: 'mdi-delete',
        tooltip: deleteTrackTooltip.value,
        action: deleteTrackFromCamera,
        disabled: !currentCameraHasTrack.value,
        color: currentCameraHasTrack.value ? 'error' : undefined,
      });

      return buttons;
    });

    // Create a key for the menu to force re-render when buttons change
    const menuKey = computed(() => {
      _depend();
      return `${selectedTrackId.value}-${toolbarButtons.value.length}-${canLink.value}-${canUnlink.value}`;
    });

    const mousetrap: Mousetrap[] = [
      { bind: 'e', handler: editOnOppositeCamera },
    ];

    return {
      mergeProps,
      mousetrap,
      selectedTrackId,
      selectedCamera,
      cameras,
      cameraTrackInfo,
      camerasWithTrack,
      currentCameraHasTrack,
      currentCameraHasDetection,
      currentCameraIsDetection,
      deleteTrackTooltip,
      linkableCameras,
      singleLinkableCamera,
      useLinkMenu,
      canUnlink,
      canLink,
      oppositeCamera,
      deleteDetection,
      deleteTrackFromCamera,
      unlinkCurrentCamera,
      startLinkingToCamera,
      linkToAvailableCamera,
      editOnCamera,
      editOnOppositeCamera,
      isExpanded,
      toggleExpanded,
      toolbarButtons,
      menuKey,
    };
  },
});
</script>

<template>
  <span
    v-if="selectedTrackId !== null && cameras.length > 1"
    v-mousetrap="mousetrap"
    data-testid="multicam-toolbar"
    class="toolbar-group-host"
  >
    <!-- Dropdown mode when collapsed -->
    <v-menu
      v-if="!isExpanded"
      :key="menuKey"
      location="bottom"
      :close-on-content-click="false"
    >
      <template #activator="{ props }">
        <v-btn
          data-testid="multicam-toolbar-activator"
          v-bind="props"
          class="mx-1 mode-button toolbar-group-activator"
          variant="elevated"
          size="small"
        >
          <v-icon>mdi-image-multiple</v-icon>
          <toolbar-expand-toggle
            :expanded="false"
            @click="toggleExpanded"
          />
        </v-btn>
      </template>
      <v-list data-testid="multicam-toolbar-menu" density="compact">
        <v-list-item
          v-for="button in toolbarButtons"
          :key="`${button.id}-menu`"
        >
          <template #prepend>
            <v-btn
              v-if="!button.menu"
              :color="button.color"
              :disabled="button.disabled"
              class="mx-1 mode-button"
              variant="elevated"
              size="small"
              @click="button.action"
            >
              <v-icon>{{ button.icon }}</v-icon>
            </v-btn>
            <v-menu
              v-else
              location="bottom"
            >
              <template #activator="{ props: menuProps }">
                <v-btn
                  v-bind="menuProps"
                  class="mx-1 mode-button"
                  variant="elevated"
                  size="small"
                >
                  <v-icon>{{ button.icon }}</v-icon>
                </v-btn>
              </template>
              <v-list density="compact">
                <v-list-item
                  v-for="item in button.menu.items"
                  :key="item.label"
                  @click="item.action"
                >
                  <v-list-item-title>{{ item.label }}</v-list-item-title>
                </v-list-item>
              </v-list>
            </v-menu>
          </template>
          <v-list-item-title>{{ button.tooltip }}</v-list-item-title>
        </v-list-item>
      </v-list>
    </v-menu>

    <!-- Full button mode when expanded -->
    <outlined-labeled-group v-else data-testid="multicam-toolbar-group">
      <template #legend>
        <span class="d-inline-flex align-center">
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-image-multiple
          </v-icon>
          <span>Multi-Cam Tools</span>
          <toolbar-expand-toggle
            :expanded="true"
            @click="toggleExpanded"
          />
        </span>
      </template>
      <!-- Edit/Add detection on opposite camera -->
      <v-tooltip location="bottom">
        <template #activator="{ props }">
          <v-btn
            size="small"
            class="mx-1 mode-button"
            variant="elevated"
            v-bind="props"
            @click="editOnOppositeCamera"
          >
            <v-icon>mdi-pencil-plus</v-icon>
          </v-btn>
        </template>
        <span>Edit detection on {{ oppositeCamera }} (e)</span>
      </v-tooltip>

      <!-- Link/Unlink button - switches between modes -->
      <!-- Link mode: when there are cameras without the track -->
      <v-menu
        v-if="useLinkMenu"
        location="bottom"
      >
        <template #activator="{ props }">
          <v-tooltip location="bottom">
            <template #activator="{ props: tooltipProps }">
              <v-btn
                v-bind="mergeProps(props, tooltipProps)"
                size="small"
                class="mx-1 mode-button"
                variant="elevated"
              >
                <v-icon>mdi-link-variant-plus</v-icon>
              </v-btn>
            </template>
            <span>Link track to camera</span>
          </v-tooltip>
        </template>
        <v-list data-testid="multicam-link-camera-menu" density="compact">
          <v-list-item
            v-for="camera in linkableCameras"
            :key="camera"
            @click="startLinkingToCamera(camera)"
          >
            <v-list-item-title>Link to {{ camera }}</v-list-item-title>
          </v-list-item>
        </v-list>
      </v-menu>
      <v-tooltip
        v-else-if="canLink"
        location="bottom"
      >
        <template #activator="{ props }">
          <v-btn
            size="small"
            class="mx-1 mode-button"
            variant="elevated"
            v-bind="props"
            @click="linkToAvailableCamera"
          >
            <v-icon>mdi-link-variant-plus</v-icon>
          </v-btn>
        </template>
        <span>Link track to {{ singleLinkableCamera }}</span>
      </v-tooltip>
      <!-- Unlink mode: when current camera has track and multiple cameras have it -->
      <v-tooltip
        v-else
        location="bottom"
      >
        <template #activator="{ props }">
          <v-btn
            size="small"
            class="mx-1 mode-button"
            variant="elevated"
            :color="canUnlink ? 'warning' : undefined"
            :disabled="!canUnlink"
            v-bind="props"
            @click="unlinkCurrentCamera"
          >
            <v-icon>mdi-link-variant-minus</v-icon>
          </v-btn>
        </template>
        <span>Unlink track from current camera</span>
      </v-tooltip>

      <!-- Delete detection from current camera -->
      <v-tooltip
        v-if="!currentCameraIsDetection"
        location="bottom"
      >
        <template #activator="{ props }">
          <v-btn
            size="small"
            class="mx-1 mode-button"
            variant="elevated"
            :disabled="!currentCameraHasDetection"
            v-bind="props"
            @click="deleteDetection"
          >
            <v-icon>mdi-star-minus</v-icon>
          </v-btn>
        </template>
        <span>Delete detection from current camera</span>
      </v-tooltip>

      <!-- Delete track from current camera -->
      <v-tooltip location="bottom">
        <template #activator="{ props }">
          <v-btn
            size="small"
            class="mx-1 mode-button"
            variant="elevated"
            :color="currentCameraHasTrack ? 'error' : undefined"
            :disabled="!currentCameraHasTrack"
            v-bind="props"
            @click="deleteTrackFromCamera"
          >
            <v-icon>mdi-delete</v-icon>
          </v-btn>
        </template>
        <span>{{ deleteTrackTooltip }}</span>
      </v-tooltip>
    </outlined-labeled-group>
  </span>
</template>

<style scoped lang="scss">
@import './toolbarGroup.scss';

.multicam-toolbar {
  flex-shrink: 0;
}
.mode-button {
  border: 1px solid grey;
  min-width: 36px;
}
</style>
