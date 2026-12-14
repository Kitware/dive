<script lang="ts">
import { computed, defineComponent } from 'vue';
import {
  useDatasetId,
  useTrackFilters,
  useTrackStyleManager,
} from 'vue-media-annotator/provides';
import ConfidenceFilter from 'dive-common/components/ConfidenceFilter.vue';
import { useApi } from 'dive-common/apispec';
import { DefaultConfidence } from 'vue-media-annotator/BaseFilterControls';

export default defineComponent({
  name: 'TypeThreshold',

  components: { ConfidenceFilter },

  setup() {
    const trackFilters = useTrackFilters();
    const datasetIdRef = useDatasetId();
    const { saveConfig } = useApi();

    function saveThreshold() {
      saveConfig(datasetIdRef.value, {
        confidenceFilters: trackFilters.confidenceFilters.value,
      });
    }

    function resetThresholds() {
      trackFilters.setConfidenceFilters({ default: DefaultConfidence });
      saveThreshold();
    }

    const disableAnnotationFiltersRef = computed(() => trackFilters.disableAnnotationFilters.value);

    return {
      checkedTypesRef: trackFilters.checkedTypes,
      confidenceFiltersRef: trackFilters.confidenceFilters,
      typeStylingRef: useTrackStyleManager().typeStyling,
      disableAnnotationFiltersRef,
      resetThresholds,
      saveThreshold,
    };
  },
});
</script>

<template>
  <div data-testid="typelist-threshold" class="mx-4">
    <span class="text-body-medium">
      Any individual type thresholds take effect when they are set higher than the base threshold.
    </span>
    <v-divider class="my-3" />
    <ConfidenceFilter
      v-model:confidence="confidenceFiltersRef.default"
      :disabled="disableAnnotationFiltersRef"
      text="Base Confidence Threshold"
      @end="saveThreshold"
    />
    <v-divider class="my-3" />
    <div
      v-for="(type, index) in checkedTypesRef"
      :key="type"
      :data-testid="'typelist-threshold-row-' + index"
      class="slidercontainer"
    >
      <ConfidenceFilter
        v-model:confidence="confidenceFiltersRef[type]"
        :disabled="disableAnnotationFiltersRef"
        :text="type"
        :color="typeStylingRef.color(type)"
        @end="saveThreshold"
      />
    </div>
    <v-btn
      data-testid="typelist-threshold-reset-btn"
      block
      variant="flat"
      class="my-3"
      color="warning"
      @click="resetThresholds"
    >
      Reset Thresholds
    </v-btn>
  </div>
</template>

<style scoped>
.slider {
  width: 100%; /* Width of the outside container */
}
</style>
