<script lang="ts">
import { defineComponent } from 'vue';
import {
  useTrackViewerSettingsStore,
} from 'vue-media-annotator/provides';

export default defineComponent({
  name: 'TrackViewerSettings',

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
    return {
      showAxesBox,
      onlyShowSelectedTrack,
      cameraParallelProjection,
      detectionGlyphSize,
      adjustCubeAxesBoundsManually,
      cubeAxesBounds,
    };
  },
});
</script>

<template>
  <v-card>
    <v-card-text>
      <v-list>
        <v-list-item title="Only show selected track">
          <template #prepend>
            <v-switch
              v-model="onlyShowSelectedTrack"
              color="purple"
              hide-details
              class="mr-3"
            />
          </template>
        </v-list-item>

        <v-list-item title="Camera parallel Projection">
          <template #prepend>
            <v-switch
              v-model="cameraParallelProjection"
              color="purple"
              hide-details
              class="mr-3"
            />
          </template>
        </v-list-item>
      </v-list>

      <v-text-field
        v-model="detectionGlyphSize"
        type="number"
        step="0.1"
        min="0"
        label="Detection glyph size (% of scene)"
      />

      <v-checkbox
        v-model="showAxesBox"
        label="Show axes box"
        hide-details
      />

      <v-checkbox
        v-if="showAxesBox"
        v-model="adjustCubeAxesBoundsManually"
        label="Adjust Axes Range manually"
      />

      <div v-if="showAxesBox && adjustCubeAxesBoundsManually">
        <div class="d-flex flex-grow-1">
          <v-text-field
            :model-value="cubeAxesBounds.xrange[0]"
            label="minX"
            type="number"
            step="0.01"
            variant="outlined"
            density="compact"
            class="mr-2"
            @update:model-value="cubeAxesBounds.xrange[0] = Number($event)"
          />

          <v-text-field
            :model-value="cubeAxesBounds.xrange[1]"
            label="maxX"
            type="number"
            variant="outlined"
            step="0.01"
            @update:model-value="cubeAxesBounds.xrange[1] = Number($event)"
          />
        </div>

        <div class="d-flex">
          <v-text-field
            :model-value="cubeAxesBounds.yrange[0]"
            label="minY"
            type="number"
            step="0.01"
            class="mr-2"
            variant="outlined"
            @update:model-value="cubeAxesBounds.yrange[0] = Number($event)"
          />
          <v-text-field
            :model-value="cubeAxesBounds.yrange[1]"
            label="maxY"
            type="number"
            variant="outlined"
            step="0.01"
            @update:model-value="cubeAxesBounds.yrange[1] = Number($event)"
          />
        </div>

        <div class="d-flex">
          <v-text-field
            :model-value="cubeAxesBounds.zrange[0]"
            label="minZ"
            type="number"
            step="0.01"
            variant="outlined"
            class="mr-2"
            @update:model-value="cubeAxesBounds.zrange[0] = Number($event)"
          />
          <v-text-field
            :model-value="cubeAxesBounds.zrange[1]"
            label="maxZ"
            type="number"
            variant="outlined"
            step="0.01"
            @update:model-value="cubeAxesBounds.zrange[1] = Number($event)"
          />
        </div>
      </div>
    </v-card-text>
  </v-card>
</template>
