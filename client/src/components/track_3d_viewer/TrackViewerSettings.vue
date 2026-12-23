<script lang="ts">
import { defineComponent } from 'vue';
import {
  useTrackViewerSettingsStore,
} from 'vue-media-annotator/provides';

type Axis = 'xrange' | 'yrange' | 'zrange';

export default defineComponent({
  name: 'TrackViewerSettings',

  props: {
    width: {
      type: Number,
      default: 300,
    },
  },

  setup() {
    const trackViewerSettingsStore = useTrackViewerSettingsStore();
    const {
      onlyShowSelectedTrack,
      cameraParallelProjection,
      detectionGlyphSize,
      adjustCubeAxesBoundsManually,
      cubeAxesBounds,
      showAxesBox,
    } = trackViewerSettingsStore;

    const axes: { key: Axis; label: string }[] = [
      { key: 'xrange', label: 'X' },
      { key: 'yrange', label: 'Y' },
      { key: 'zrange', label: 'Z' },
    ];

    function setBound(axis: Axis, index: 0 | 1, value: string | number) {
      const num = Number(value);
      if (!Number.isFinite(num)) return;
      // Keep every range non-empty: min must stay below max
      const [min, max] = cubeAxesBounds.value[axis];
      if (index === 0 ? num >= max : num <= min) return;
      cubeAxesBounds.value[axis][index] = num;
    }

    function setGlyphSize(value: string | number) {
      const num = Number(value);
      if (Number.isFinite(num) && num > 0) detectionGlyphSize.value = num;
    }

    return {
      axes,
      onlyShowSelectedTrack,
      cameraParallelProjection,
      detectionGlyphSize,
      adjustCubeAxesBoundsManually,
      cubeAxesBounds,
      showAxesBox,
      setBound,
      setGlyphSize,
    };
  },
});
</script>

<template>
  <div
    class="track-viewer-settings pa-2"
    data-testid="track-viewer-settings"
    :style="{ width: `${width}px` }"
  >
    <div class="text-label-large mb-2">
      Track 3D Viewer
    </div>
    <v-switch
      v-model="onlyShowSelectedTrack"
      label="Only show selected track"
      color="primary"
      density="compact"
      hide-details
    />
    <v-switch
      v-model="cameraParallelProjection"
      label="Parallel projection"
      color="primary"
      density="compact"
      hide-details
    />
    <v-text-field
      :model-value="detectionGlyphSize"
      class="mt-2"
      type="number"
      step="0.1"
      min="0"
      label="Detection glyph size (% of scene)"
      variant="outlined"
      density="compact"
      hide-details
      @update:model-value="setGlyphSize"
    />
    <v-checkbox
      v-model="showAxesBox"
      label="Show axes box"
      density="compact"
      hide-details
    />
    <v-checkbox
      v-if="showAxesBox"
      v-model="adjustCubeAxesBoundsManually"
      label="Set axes range manually"
      density="compact"
      hide-details
    />
    <template v-if="showAxesBox && adjustCubeAxesBoundsManually">
      <div
        v-for="axis in axes"
        :key="axis.key"
        class="d-flex mt-2"
      >
        <v-text-field
          :model-value="cubeAxesBounds[axis.key][0]"
          :label="`min ${axis.label}`"
          type="number"
          step="0.01"
          variant="outlined"
          density="compact"
          hide-details
          class="mr-2"
          @update:model-value="setBound(axis.key, 0, $event)"
        />
        <v-text-field
          :model-value="cubeAxesBounds[axis.key][1]"
          :label="`max ${axis.label}`"
          type="number"
          step="0.01"
          variant="outlined"
          density="compact"
          hide-details
          @update:model-value="setBound(axis.key, 1, $event)"
        />
      </div>
    </template>
  </div>
</template>
