<template>
  <v-app>
    <router-view :key="sessionKey" />
    <ScoringDatasetPickerDialog />
  </v-app>
</template>

<script lang="ts">
import {
  computed, defineComponent, ref, watch,
} from 'vue';
import { clearReviewSession } from 'dive-common/review/reviewSession';
import { provideApi } from 'dive-common/apispec';
import { useRoute } from 'vue-router';
import { useDataset } from 'platform/web-girder/store/useDataset';
import { useLocation } from 'platform/web-girder/store/useLocation';
import { clearMultiCamMetaCache } from './api/multicamResolve';
import { useGirderRest } from './plugins/girder';
import type { GirderConfig } from './constants';
import {
  getPipelineList,
  deleteTrainedPipeline,
  runPipeline,
  watchPipelineJob,
  exportTrainedPipeline,
  getDatasetCalibration,
  loadFrameMetadata,
  getTrainingConfigurations,
  runTraining,
  saveConfig,
  bulkSetTrainingSplitUnderFolders,
  loadGlobalStyleSettings,
  saveGlobalStyleSettings,
  saveAttributes,
  saveAttributeTrackFilters,
  importAnnotationFile,
  getLastAnnotationImport,
  importCameraRegistration,
  loadDetections,
  loadReviewTracks,
  loadDatasetConfig,
  saveDetections,
  unwrap,
  getTiles,
  getTileURL,
  getTileHistogram,
  hasCalibrationFile,
  downloadCalibration,
  deleteCalibration,
  runScoring,
  watchScoringJob,
  listScoringResults,
  loadScoringResult,
  deleteScoringResult,
  listScoringSources,
  listScoringDatasets,
  listReviewDatasets,
  resolveReviewDatasetId,
  saveScoringExport,
  exportScoringPdf,
  pickScoringDataset,
  pickReviewDataset,
} from './api';
import ScoringDatasetPickerDialog from './components/ScoringDatasetPickerDialog.vue';
import {
  getLastCalibration,
  openFromDiskWithRegistry,
  saveCalibration,
  stashCalibrationFile,
  stashTransformFile,
  importCalibrationFile,
} from './multicamFileRegistry';
import { reportHandledPromiseRejection } from './reportHandledPromiseRejection';

export default defineComponent({
  name: 'App',
  components: { ScoringDatasetPickerDialog },
  setup() {
    const girderRest = useGirderRest();
    const accountId = computed(() => girderRest.user?._id || '');
    // Remount when the signed-in account changes, but not on logout. Keying on
    // '' would destroy/recreate the current heavy route before /login navigation
    // finishes and queue API calls behind the background token revoke.
    const sessionKey = ref(accountId.value);
    watch(accountId, (next) => {
      clearReviewSession();
      clearMultiCamMetaCache();
      if (next) {
        sessionKey.value = next;
      }
    });
    const route = useRoute();
    const { loadDataset } = useDataset();
    const { setLocationFromRoute } = useLocation();
    async function loadConfig(datasetId: string): Promise<GirderConfig> {
      return loadDataset(datasetId);
    }

    setLocationFromRoute(route).catch((reason) => {
      reportHandledPromiseRejection('App: setLocationFromRoute', reason);
    });

    provideApi({
      getPipelineList: unwrap(getPipelineList),
      deleteTrainedPipeline: unwrap(deleteTrainedPipeline),
      runPipeline: unwrap(runPipeline),
      watchPipelineJob,
      exportTrainedPipeline: unwrap(exportTrainedPipeline),
      getDatasetCalibration: unwrap(getDatasetCalibration),
      downloadCalibration,
      deleteCalibration,
      getTrainingConfigurations: unwrap(getTrainingConfigurations),
      runTraining: unwrap(runTraining),
      loadDetections,
      loadReviewTracks,
      loadFrameMetadata,
      saveDetections: unwrap(saveDetections),
      saveConfig: unwrap(saveConfig),
      bulkSetTrainingSplitUnderFolders: unwrap(bulkSetTrainingSplitUnderFolders),
      loadGlobalStyleSettings,
      saveGlobalStyleSettings,
      saveAttributes: unwrap(saveAttributes),
      saveAttributeTrackFilters: unwrap(saveAttributeTrackFilters),
      loadConfig,
      peekConfig: loadDatasetConfig,
      hasCalibrationFile,
      openFromDisk: openFromDiskWithRegistry,
      getLastCalibration,
      saveCalibration,
      stashCalibrationFile,
      stashTransformFile,
      importCalibrationFile,
      importAnnotationFile,
      getLastAnnotationImport,
      importCameraRegistration,
      getTiles,
      getTileURL,
      getTileHistogram,
      runScoring: unwrap(runScoring),
      watchScoringJob,
      listScoringResults: unwrap(listScoringResults),
      loadScoringResult: unwrap(loadScoringResult),
      deleteScoringResult,
      listScoringSources: unwrap(listScoringSources),
      listScoringDatasets,
      listReviewDatasets,
      resolveReviewDatasetId,
      pickScoringDataset,
      pickReviewDataset,
      saveScoringExport,
      exportScoringPdf,
    });
    return { sessionKey };
  },
});
</script>

<style lang="scss">
html {
  overflow-y: auto;
}

.text-xs-center {
  text-align: center !important;
}
</style>
