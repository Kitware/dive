<script lang="ts">
import {
  computed, defineComponent, ref, onBeforeUnmount, watch,
} from 'vue';
import {
  getLocationType, GirderModel,
} from '@girder/components';
import { itemsPerPageOptions } from 'dive-common/constants';
import {
  getMultiCamIcon,
  getMultiCamSubType,
  getMultiCamTooltip,
} from 'dive-common/multicamDisplay';
import { clientSettings } from 'dive-common/store/settings';
import TrainingSplitChip from 'dive-common/components/TrainingSplitChip.vue';
import { LocationType } from '../store/types';
import { useLocation } from '../store/useLocation';
import { useJobs } from '../store/useJobs';
import Upload from './Upload.vue';
import eventBus from '../eventBus';
import { getBrowserPage, setBrowserPage } from '../browserPages';
import { getRouteFromLocation } from '../utils';
import { reportHandledPromiseRejection } from '../reportHandledPromiseRejection';

import DiveGirderBrowser from './DiveGirderBrowser.vue';

export default defineComponent({
  components: {
    DiveGirderBrowser,
    TrainingSplitChip,
    Upload,
  },

  setup() {
    const fileManager = ref();
    const uploading = ref(false);
    const uploaderDialog = ref(false);
    const {
      location, selected, locationIsViameFolder, setRouteFromLocation, setSelected,
    } = useLocation();
    const jobs = useJobs();

    // A new browser for each location, so it opens on the page remembered for that location.
    const locationKey = computed(() => (location.value ? getRouteFromLocation(location.value) : ''));
    watch(locationKey, () => setSelected([]));

    function setLocation(loc: LocationType) {
      setRouteFromLocation(loc).catch((reason) => {
        reportHandledPromiseRejection('DataBrowser: setRouteFromLocation', reason);
      });
    }

    function handleNotification() {
      fileManager.value.$refs.girderBrowser.refresh();
    }

    function updateUploading(newval: boolean) {
      uploading.value = newval;
      if (!newval) {
        fileManager.value.$refs.girderBrowser.refresh();
        uploaderDialog.value = false;
      }
    }

    function isAnnotationFolder(item: GirderModel) {
      return item._modelType === 'folder' && item.meta.annotate;
    }

    function isDatasetProcessing(item: GirderModel) {
      return item._modelType === 'folder' && !!jobs.getDatasetRunningState(item._id);
    }

    function multiCamSubType(item: GirderModel) {
      return getMultiCamSubType(item.meta);
    }

    function multiCamIcon(item: GirderModel) {
      const subType = multiCamSubType(item);
      return subType ? getMultiCamIcon(subType) : '';
    }

    function multiCamTooltip(item: GirderModel) {
      const subType = multiCamSubType(item);
      return subType ? getMultiCamTooltip(subType) : '';
    }

    const shouldShowUpload = computed(() => (
      location.value
      && !locationIsViameFolder.value
      && getLocationType(location.value) === 'folder'
      && !selected.value.length
    ));

    eventBus.$on('refresh-data-browser', handleNotification);
    onBeforeUnmount(() => {
      eventBus.$off('refresh-data-browser', handleNotification);
    });

    return {
      isDatasetProcessing,
      fileManager,
      location,
      locationKey,
      selected,
      locationIsViameFolder,
      jobs,
      shouldShowUpload,
      uploaderDialog,
      uploading,
      clientSettings,
      itemsPerPageOptions,
      /* methods */
      isAnnotationFolder,
      multiCamSubType,
      multiCamIcon,
      multiCamTooltip,
      getBrowserPage,
      setBrowserPage,
      handleNotification,
      setLocation,
      updateUploading,
    };
  },
});
</script>

<template>
  <DiveGirderBrowser
    :key="locationKey"
    ref="fileManager"
    v-model="selected"
    v-model:items-per-page="clientSettings.rowsPerPage"
    :selectable="!locationIsViameFolder"
    :new-folder-enabled="
      !selected.length && !locationIsViameFolder
    "
    :location="location"
    :items-per-page-options="itemsPerPageOptions"
    :page="getBrowserPage(location)"
    @update:page="setBrowserPage(location, $event)"
    @update:location="setLocation($event)"
  >
    <template #headerwidget>
      <v-dialog
        v-if="shouldShowUpload"
        v-model="uploaderDialog"
        max-width="800px"
        :persistent="uploading"
      >
        <template #activator="{ props }">
          <v-btn
            class="ma-0"
            variant="text"
            size="small"
            data-testid="girder-upload-btn"
            v-bind="props"
          >
            <v-icon
              start
              color="accent"
            >
              mdi-file-upload
            </v-icon>
            Upload
          </v-btn>
        </template>
        <Upload
          v-if="location"
          :location="location"
          @update:uploading="updateUploading"
          @close="uploaderDialog = false"
        />
      </v-dialog>
    </template>
    <template #row="{ item, index }">
      <div
        class="dataset-row"
        :data-testid="'girder-data-row-' + index"
      >
        <v-tooltip
          v-if="multiCamSubType(item)"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-icon
              size="small"
              class="mr-1"
              v-bind="props"
            >
              {{ multiCamIcon(item) }}
            </v-icon>
          </template>
          <span>{{ multiCamTooltip(item) }}</span>
        </v-tooltip>
        <span>{{ item.name }}</span>
        <v-chip
          v-if="!isAnnotationFolder(item) && isDatasetProcessing(item)"
          color="warning"
          size="x-small"
          variant="outlined"
          class="ml-2 my-0"
        >
          <v-icon
            start
            size="x-small"
            class="mdi-spin"
          >
            mdi-autorenew
          </v-icon>
          Processing
        </v-chip>
        <v-btn
          v-if="isAnnotationFolder(item)"
          class="ml-2"
          size="x-small"
          color="primary"
          variant="flat"
          :to="{ name: 'viewer', params: { id: item._id } }"
          @click.stop
        >
          Launch Annotator
        </v-btn>
        <v-chip
          v-if="(item.foreign_media_id)"
          color="white"
          size="x-small"
          variant="outlined"
          disabled
          class="my-0 mx-3"
        >
          cloned
        </v-chip>
        <v-chip
          v-if="(item.meta && item.meta.published)"
          color="green"
          size="x-small"
          variant="outlined"
          disabled
          class="my-0 mx-3"
        >
          published
        </v-chip>
        <TrainingSplitChip
          v-if="item.meta && item.meta.trainingSplit"
          :split="item.meta.trainingSplit"
          x-small
          class="ml-2"
        />
      </div>
    </template>
  </DiveGirderBrowser>
</template>

<style lang="scss" scoped>
.dataset-row {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
}
</style>
