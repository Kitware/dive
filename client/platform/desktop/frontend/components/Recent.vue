<script lang="ts">
import moment from 'moment';
import {
  computed, defineComponent, ref, Ref, watch,
} from 'vue';

import type { DatasetType, MultiCamImportArgs } from 'dive-common/apispec';
import { itemsPerPageOptions } from 'dive-common/constants';
import {
  JobType, DesktopMediaImportResponse, Job, ConversionArgs,
} from 'platform/desktop/constants';

import TooltipBtn from 'vue-media-annotator/components/TooltipButton.vue';

import { clientSettings } from 'dive-common/store/settings';
import ImportButton from 'dive-common/components/ImportButton.vue';
import ImportMultiCamDialog from 'dive-common/components/ImportMultiCamDialog.vue';
import TrainingSplitChip from 'dive-common/components/TrainingSplitChip.vue';
import TrainingSplitMenu from 'dive-common/components/TrainingSplitMenu.vue';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { useRequest } from 'dive-common/use';
import { getResponseError } from 'vue-media-annotator/utils';
import type { DataTableHeader } from 'vuetify';

import { useRouter } from 'vue-router';
import * as api from '../api';
import {
  JsonConfigCache, autoDiscover, recents, removeRecents, setRecents,
} from '../store/dataset';
import {
  settings,
  upgradedVersion, downgradedVersion, acknowledgeVersion, knownVersion,
  currentVersion, viameVersion, viamePathValid,
} from '../store/settings';
import { setOrGetConversionJob, cpuJobQueue, queuedCpuJobs } from '../store/jobs';
import BrowserLink from './BrowserLink.vue';
import DatasetSourceInfo from './DatasetSourceInfo.vue';
import NavigationBar from './NavigationBar.vue';
import ImportDialog from './ImportDialog.vue';
import BulkImportDialog from './BulkImportDialog.vue';
import ImportMultiCamBatchDialog from './ImportMultiCamBatchDialog.vue';
import ImportStereoBatchDialog from './ImportStereoBatchDialog.vue';

export default defineComponent({
  components: {
    BrowserLink,
    DatasetSourceInfo,
    ImportButton,
    ImportDialog,
    BulkImportDialog,
    NavigationBar,
    ImportMultiCamDialog,
    ImportMultiCamBatchDialog,
    ImportStereoBatchDialog,
    TooltipBtn,
    TrainingSplitChip,
    TrainingSplitMenu,
  },

  setup() {
    const router = useRouter();
    const importMultiCamDialog = ref(false);
    const importMultiCamBatchDialog = ref(false);
    const importStereoBatchDialog = ref(false);
    const pendingImportPayload: Ref<DesktopMediaImportResponse[] | null> = ref(null);
    const bulkImport = ref(false);
    const searchText: Ref<string | null> = ref('');
    const stereo = ref(false);
    const multiCamOpenType: Ref<'image-sequence'|'video'> = ref('image-sequence');
    const importing = ref(false);
    const { prompt } = usePrompt();
    const {
      error, loading: checkingMedia, request, reset: resetError,
    } = useRequest();

    async function presentImportWarnings(imports: ConversionArgs[]) {
      const warnings = Array.from(new Set(imports.flatMap(({ importWarnings }) => (
        importWarnings || []
      ))));
      if (warnings.length) {
        await prompt({
          title: 'Import Warnings',
          text: warnings,
          positiveButton: 'Okay',
        });
      }
    }

    async function open(dstype: DatasetType | 'bulk' | 'text', directory = false) {
      bulkImport.value = false;

      const ret = await api.openFromDisk(dstype, directory);
      if (ret.canceled) {
        return;
      }

      if (dstype !== 'bulk') {
        pendingImportPayload.value = [await request(() => api.importMedia(ret.filePaths[0]))];
        return;
      }

      bulkImport.value = true;
      const foundImports = await request(() => api.bulkImportMedia(ret.filePaths[0]));
      if (!foundImports.length) {
        prompt({ title: 'No datasets found', text: 'Please check that your import path is correct and try again.', positiveButton: 'Okay' });
        pendingImportPayload.value = null;
        return;
      }

      pendingImportPayload.value = foundImports;
    }

    /** Accept args from the dialog, as it may have modified some parts */
    async function finalizeBulkImport(argsArray: DesktopMediaImportResponse[]) {
      importing.value = true;

      const argsWithSettings = argsArray.map((args) => ({
        ...args,
        useNativePlayback: args.jsonConfig.type === 'video'
          && (settings.value?.nativeVideoPlayback ?? false),
      }));

      const imports = await request(async () => Promise.all(
        argsWithSettings.map((args) => api.finalizeImport(args)),
      ));
      pendingImportPayload.value = null;

      await presentImportWarnings(imports);

      imports.forEach(async (conversionArgs) => {
        // Queue conversion job
        if (conversionArgs.mediaList.length > 0) {
          await api.convert(conversionArgs);
        }
        const recentsMeta = await api.loadConfig(conversionArgs.meta.id);
        setRecents(recentsMeta);
      });

      importing.value = false;
    }

    /** Accept args from the dialog, as it may have modified some parts */
    async function finalizeImport(args: DesktopMediaImportResponse) {
      importing.value = true;
      await request(async () => {
        const argsWithSettings: DesktopMediaImportResponse = {
          ...args,
          useNativePlayback: args.jsonConfig.type === 'video'
            && (settings.value?.nativeVideoPlayback ?? false),
        };
        const conversionArgs = await api.finalizeImport(argsWithSettings);
        await presentImportWarnings([conversionArgs]);
        pendingImportPayload.value = null; // close dialog
        if (conversionArgs.mediaList.length === 0) {
          router.push({
            name: 'viewer',
            params: { id: conversionArgs.meta.id },
          });
        } else {
          // Queue conversion job
          await api.convert(conversionArgs);
          // Display new data and await transcoding to complete
          const recentsMeta = await api.loadConfig(conversionArgs.meta.id);
          setRecents(recentsMeta);
        }
      });
      importing.value = false;
    }

    const queuedConversionDatasetIds = ref([] as string[]);
    watch(() => queuedCpuJobs, () => {
      queuedConversionDatasetIds.value = [];
      cpuJobQueue.jobSpecs.forEach((spec: Job) => {
        if (spec.type === JobType.Conversion) {
          queuedConversionDatasetIds.value.push(spec.meta.id);
        }
      });
    }, { deep: true });

    function openMultiCamDialog(args: {stereo: boolean; openType: 'image-sequence' | 'video'}) {
      stereo.value = args.stereo;
      multiCamOpenType.value = args.openType;
      importMultiCamDialog.value = true;
    }

    async function multiCamImport(args: MultiCamImportArgs) {
      importMultiCamDialog.value = false;
      pendingImportPayload.value = [await request(() => api.importMultiCam(args))];
    }

    const selectedRecents = ref([] as JsonConfigCache[]);
    const selectedIds = computed(() => new Set(selectedRecents.value.map((item) => item.id)));

    function isSelected(item: JsonConfigCache) {
      return selectedIds.value.has(item.id);
    }

    function toggleSelected(item: JsonConfigCache) {
      if (isSelected(item)) {
        selectedRecents.value = selectedRecents.value.filter((v) => v.id !== item.id);
      } else {
        selectedRecents.value = selectedRecents.value.concat([item]);
      }
    }

    async function confirmDeleteSelected() {
      const items = selectedRecents.value;
      if (items.length === 0) {
        return;
      }
      const result = await prompt({
        title: `Delete ${items.length} dataset${items.length > 1 ? 's' : ''}`,
        text: ['Do you want to delete the selected datasets?',
          '',
          '1.  Deleting datasets will not remove source media, such as images or video.',
          '2.  It will not remove annotations files that were imported when the datasets were created.',
          '3.  This will remove any annotations that have been created in DIVE for these datasets',
          '4.  Use the Export button for a dataset to create a copy of the last set of annotations'],
        positiveButton: 'Delete',
        negativeButton: 'Cancel',
        confirm: true,
      });
      if (!result) {
        return;
      }
      const failures: { id: string; name: string; reason: string }[] = [];
      // Continue through the full selection so one failure does not skip the rest
      // eslint-disable-next-line no-restricted-syntax
      for (const item of items) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await api.deleteDataset(item.id);
          removeRecents(item.id);
        } catch (err) {
          failures.push({ id: item.id, name: item.name, reason: getResponseError(err) });
        }
      }
      const failedIds = new Set(failures.map((failure) => failure.id));
      selectedRecents.value = items.filter((item) => failedIds.has(item.id));
      if (failures.length > 0) {
        const deletedCount = items.length - failures.length;
        await prompt({
          title: deletedCount > 0
            ? 'Some datasets could not be deleted'
            : 'Failed to delete datasets',
          text: [
            deletedCount > 0
              ? `Deleted ${deletedCount} of ${items.length} datasets. The following could not be deleted:`
              : 'None of the selected datasets could be deleted:',
            ...failures.map((failure) => `${failure.name}: ${failure.reason}`),
          ],
          positiveButton: 'Okay',
        });
      }
    }

    const filteredRecents = computed(() => recents.value
      .filter((v) => v.name.toLowerCase().indexOf((searchText.value || '').toLowerCase()) >= 0));
    const visibleRecents = ref([] as JsonConfigCache[]);
    /** v-data-table reports the rows on the current page as items wrapping the original in raw. */
    function setVisibleRecents(rows: { raw: JsonConfigCache }[]) {
      visibleRecents.value = rows.map((row) => row.raw);
    }
    const allSelected = computed(() => visibleRecents.value.length > 0
      && visibleRecents.value.every((item) => selectedIds.value.has(item.id)));
    const someSelected = computed(() => visibleRecents.value.some(
      (item) => selectedIds.value.has(item.id),
    ));

    function toggleSelectAll() {
      if (allSelected.value) {
        const visibleIds = new Set(visibleRecents.value.map((item) => item.id));
        selectedRecents.value = selectedRecents.value.filter((item) => !visibleIds.has(item.id));
      } else {
        selectedRecents.value = selectedRecents.value.concat(
          visibleRecents.value.filter((item) => !selectedIds.value.has(item.id)),
        );
      }
    }

    function selectedIdsQuery() {
      return { datasetIds: selectedRecents.value.map((item) => item.id).join(',') };
    }

    function runPipelineOnSelected() {
      router.push({ name: 'pipeline', query: selectedIdsQuery() });
    }

    function runTrainingOnSelected() {
      router.push({ name: 'training', query: selectedIdsQuery() });
    }

    function scoreSelected() {
      router.push({ name: 'scoring', query: selectedIdsQuery() });
    }

    function reviewSelected() {
      router.push({ name: 'review', query: selectedIdsQuery() });
    }

    function indexSelected() {
      router.push({ name: 'query', query: { ...selectedIdsQuery(), view: 'datasets' } });
    }
    function getTypeIcon(recent: JsonConfigCache) {
      if (recent.subType) {
        if (recent.subType === 'stereo') {
          return 'mdi-binoculars';
        } if (recent.subType === 'multicam') {
          return 'mdi-camera-burst';
        }
      }
      if (recent.type === 'video') {
        return 'mdi-file-video';
      }
      if (recent.type === 'large-image') {
        return 'mdi-map';
      }
      if (recent.imageListPath) {
        return 'mdi-view-list-outline';
      }
      return 'mdi-image-multiple';
    }

    async function preloadCheck(recent: JsonConfigCache) {
      //Attempts to preload the data to see if there are any isues
      try {
        await api.checkDataset(recent.id);
      } catch (e) {
        const recentsMeta = await api.loadConfig(recent.id);
        setRecents(recentsMeta);
        await prompt({
          title: 'Error Loading Data',
          text: [
            `There was an error loading data from ${recent.name}`,
            'Correct the error using the Error Details or delete and re-import the dataset',
            String(e),
          ],
          positiveButton: 'Okay',
        });
        return;
      }
      router.push({ name: 'viewer', params: { id: recent.id } });
    }

    function parseRecentDate(value: string) {
      if (!value) {
        return moment.invalid();
      }
      const normalized = value.replace(/\s+\([^)]*\)$/, '');
      return moment(normalized, [moment.ISO_8601, moment.RFC_2822, 'ddd MMM DD YYYY HH:mm:ss [GMT]ZZ'], true);
    }

    const headers: DataTableHeader[] = [
      {
        title: '',
        key: 'select',
        sortable: false,
        width: 40,
      },
      {
        title: 'Type',
        key: 'type',
        sortable: false,
        width: 40,
      },
      {
        title: 'Name',
        key: 'name',
        sortable: true,
      },
      {
        title: 'Split',
        key: 'trainingSplit',
        align: 'center',
        sortable: true,
        width: 130,
      },
      {
        title: 'Accessed',
        key: 'accessedAt',
        align: 'center',
        sortable: true,
        sort: (a: string, b: string) => parseRecentDate(b).valueOf() - parseRecentDate(a).valueOf(),
        width: 140,
      },
    ];
    function splitTargetIds(item: JsonConfigCache) {
      return selectedIds.value.size > 1 && selectedIds.value.has(item.id)
        ? Array.from(selectedIds.value)
        : [item.id];
    }
    const splitSaved = () => autoDiscover();
    const toDisplayString = (dateString: string) => {
      const parsed = parseRecentDate(dateString);
      return parsed.isValid() ? parsed.format('MM/DD/YY HH:mm') : dateString;
    };

    return {
      // methods
      acknowledgeVersion,
      open,
      finalizeBulkImport,
      finalizeImport,
      multiCamImport,
      setOrGetConversionJob,
      openMultiCamDialog,
      getTypeIcon,
      importMedia: api.importMedia,
      confirmDeleteSelected,
      runPipelineOnSelected,
      runTrainingOnSelected,
      splitSaved,
      splitTargetIds,
      scoreSelected,
      reviewSelected,
      indexSelected,
      isSelected,
      toggleSelected,
      toggleSelectAll,
      preloadCheck,
      toDisplayString,
      resetError,
      // state
      multiCamOpenType,
      stereo,
      filteredRecents,
      visibleRecents,
      setVisibleRecents,
      selectedRecents,
      allSelected,
      someSelected,
      pendingImportPayload,
      bulkImport,
      searchText,
      error,
      importing,
      importMultiCamDialog,
      importMultiCamBatchDialog,
      importStereoBatchDialog,
      headers,
      upgradedVersion,
      downgradedVersion,
      knownVersion,
      currentVersion,
      viameVersion,
      viamePathValid,
      checkingMedia,
      clientSettings,
      // -1 is the table's "All"; Vuetify labels it from its own locale.
      itemsPerPageOptions: [...itemsPerPageOptions, 1000, -1],
      // A constant, not an inline array in the template: a new array on every
      // render would reset the sort the user picked.
      sortBy: [{ key: 'accessedAt', order: 'asc' as const }],
      queuedConversionDatasetIds,
    };
  },
});
</script>

<template>
  <v-main>
    <v-dialog
      persistent
      opacity="0.95"
      max-width="80%"
      width="800"
      :model-value="checkingMedia || importMultiCamDialog"
    >
      <v-card v-if="checkingMedia" border data-testid="dialog-desktop-checking-media">
        <v-card-title class="text-headline-small">
          {{ bulkImport ? 'Importing...' : 'Calculating...' }}
          <v-progress-linear
            indeterminate
            color="light-blue"
          />
        </v-card-title>
      </v-card>
      <ImportMultiCamDialog
        v-else-if="importMultiCamDialog"
        :stereo="stereo"
        :data-type="multiCamOpenType"
        :enable-subfolder-import="true"
        :enable-transform-import="true"
        :import-media="importMedia"
        @begin-multicam-import="multiCamImport($event)"
        @abort="importMultiCamDialog = false"
      />
    </v-dialog>
    <v-dialog
      :model-value="importMultiCamBatchDialog"
      persistent
      opacity="0.95"
      max-width="80%"
      width="1000"
    >
      <ImportMultiCamBatchDialog
        v-if="importMultiCamBatchDialog"
        @abort="importMultiCamBatchDialog = false"
      />
    </v-dialog>
    <v-dialog
      :model-value="importStereoBatchDialog"
      persistent
      opacity="0.95"
      max-width="80%"
      width="1000"
    >
      <ImportStereoBatchDialog
        v-if="importStereoBatchDialog"
        @abort="importStereoBatchDialog = false"
      />
    </v-dialog>
    <v-dialog
      :model-value="pendingImportPayload !== null"
      persistent
      :width="bulkImport ? '1400' : '800'"
      opacity="0.95"
      max-width="80%"
    >
      <template v-if="pendingImportPayload !== null">
        <BulkImportDialog
          v-if="bulkImport"
          :import-data="pendingImportPayload"
          @finalize-import="finalizeBulkImport($event)"
          @abort="pendingImportPayload = null"
        />
        <ImportDialog
          v-else
          :import-data="pendingImportPayload[0]"
          :disabled="importing"
          @finalize-import="finalizeImport($event)"
          @abort="pendingImportPayload = null"
        />
      </template>
    </v-dialog>
    <navigation-bar />
    <v-container>
      <v-col>
        <v-alert
          v-if="upgradedVersion"
          data-testid="desktop-recent-upgraded-alert"
          color="success-darken-2"
          closable
          @update:model-value="acknowledgeVersion"
        >
          <h2>
            Upgraded to DIVE Desktop Release {{ upgradedVersion }}
          </h2>
          Read the
          <BrowserLink
            href="https://github.com/Kitware/dive/releases"
            display="inline"
          >
            release logs
          </BrowserLink>
          to find out what's new.
        </v-alert>
        <v-alert
          v-if="downgradedVersion"
          data-testid="desktop-recent-downgraded-alert"
          type="warning"
          color="warning-darken-1"
        >
          <h3>
            Downgrade detected
          </h3>
          You're using {{ downgradedVersion }}, but a newer version
          {{ knownVersion }} has been launched before.  Downgrading is not recommended.
        </v-alert>
        <v-row>
          <v-col
            md="6"
            sm="6"
          >
            <h1
              class="text-display-small mb-1 font-weight-light"
              data-testid="desktop-recent-title"
            >
              DIVE Annotation Tool
            </h1>
            <div
              class="text-body-medium text-grey mb-4"
              data-testid="desktop-recent-version"
            >
              <span>DIVE v{{ currentVersion }}</span>
              <span v-if="viamePathValid">
                &middot; VIAME {{ viameVersion ? `v${viameVersion}` : '(version unknown)' }}
              </span>
            </div>
            <h3 data-testid="desktop-recent-links-heading">
              Useful Links
            </h3>
            <div>
              <BrowserLink
                display="inline"
                href="https://kitware.github.io/dive/"
              >
                User Guide
              </BrowserLink>
            </div>
            <div>
              <BrowserLink
                display="inline"
                href="https://viame.kitware.com/#/collection/5e4c256ca0fc86aa03120c34"
              >
                Public example data
              </BrowserLink>
            </div>
            <div>
              <BrowserLink
                display="inline"
                href="https://viametoolkit.org/"
              >
                viametoolkit.org
              </BrowserLink>
            </div>
          </v-col>
          <v-col
            md="6"
            sm="6"
            data-testid="desktop-recent-import-buttons"
          >
            <ImportButton
              name="Bulk Import"
              data-testid="desktop-recent-bulk-import-btn"
              icon="mdi-folder-multiple"
              open-type="bulk"
              class="my-3"
              :bulk-import="true"
              :stereo-batch-import="true"
              @open="open($event)"
              @multi-cam-batch="importMultiCamBatchDialog = true"
              @stereo-batch="importStereoBatchDialog = true"
            />
            <ImportButton
              name="Open Image Sequence"
              data-testid="desktop-recent-open-image-sequence-btn"
              icon="mdi-folder-open"
              open-type="image-sequence"
              class="my-3"
              :multi-cam-import="true"
              :large-image-import="true"
              @open="open($event)"
              @multi-cam="openMultiCamDialog"
            />
            <ImportButton
              name="Open Video"
              data-testid="desktop-recent-open-video-btn"
              icon="mdi-file-video"
              open-type="video"
              class="my-3"
              :multi-cam-import="true"
              @open="open($event)"
              @multi-cam="openMultiCamDialog"
            />
          </v-col>
        </v-row>
        <v-row>
          <v-card
            class="px-4 py-2 my-4"
            min-width="100%"
            data-testid="desktop-recent-card"
          >
            <div
              v-if="filteredRecents.length > 0 || searchText"
              class="recent-toolbar d-flex flex-row flex-wrap mb-2"
              data-testid="desktop-recent-toolbar"
            >
              <div class="text-headline-large font-weight-light">
                Recent
              </div>
              <v-spacer />
              <template v-if="selectedRecents.length > 0">
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="primary"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-run-pipeline-btn"
                      v-bind="props"
                      @click="runPipelineOnSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-play
                      </v-icon>
                      Run Pipeline
                    </v-btn>
                  </template>
                  <span>Run a pipeline on the selected datasets</span>
                </v-tooltip>
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="primary"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-training-btn"
                      v-bind="props"
                      @click="runTrainingOnSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-brain
                      </v-icon>
                      Training
                    </v-btn>
                  </template>
                  <span>Train a model on the selected datasets</span>
                </v-tooltip>
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="primary"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-index-btn"
                      v-bind="props"
                      @click="indexSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-database-plus
                      </v-icon>
                      Index
                    </v-btn>
                  </template>
                  <span>Build search indexes for the selected datasets</span>
                </v-tooltip>
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="primary"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-review-btn"
                      v-bind="props"
                      @click="reviewSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-view-grid-outline
                      </v-icon>
                      Review
                    </v-btn>
                  </template>
                  <span>Review the selected datasets' annotations as a grid</span>
                </v-tooltip>
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="primary"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-score-btn"
                      v-bind="props"
                      @click="scoreSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-chart-box-outline
                      </v-icon>
                      Score
                    </v-btn>
                  </template>
                  <span>Score the selected datasets against ground truth</span>
                </v-tooltip>
                <v-tooltip location="bottom">
                  <template #activator="{ props }">
                    <v-btn
                      class="align-self-center"
                      color="error"
                      variant="outlined"
                      size="small"
                      data-testid="desktop-recent-delete-btn"
                      v-bind="props"
                      @click="confirmDeleteSelected"
                    >
                      <v-icon
                        start
                        size="small"
                      >
                        mdi-delete
                      </v-icon>
                      Delete ({{ selectedRecents.length }})
                    </v-btn>
                  </template>
                  <span>Delete all selected datasets</span>
                </v-tooltip>
              </template>
              <v-text-field
                v-model="searchText"
                density="compact"
                variant="outlined"
                clearable
                hide-details
                placeholder="search"
                class="recent-search flex-grow-0 flex-shrink-0 ml-auto"
                color="grey-darken-1"
              >
                <template #append-inner>
                  <v-icon
                    color="grey-darken-1"
                  >
                    mdi-magnify
                  </v-icon>
                </template>
              </v-text-field>
            </div>
            <h2
              v-else
              class="text-headline-large font-weight-light mb-2"
              data-testid="desktop-recent-empty-title"
            >
              Open images or video to get started
            </h2>
            <v-data-table
              v-bind="{ headers: headers, items: filteredRecents }"
              v-model:items-per-page="clientSettings.rowsPerPage"
              density="compact"
              :sort-by="sortBy"
              item-value="id"
              :items-per-page-options="itemsPerPageOptions"
              no-data-text="No data loaded"
              data-testid="desktop-recent-table"
              @update:current-items="setVisibleRecents"
            >
              <template #[`header.select`]>
                <v-checkbox-btn
                  :model-value="allSelected"
                  :indeterminate="someSelected && !allSelected"
                  :ripple="false"
                  @update:model-value="toggleSelectAll"
                />
              </template>
              <template #[`item.type`]="{ item }">
                <tooltip-btn
                  :key="item.id"
                  class="pr-2"
                  color="primary-lighten-2"
                  :tooltip-text="item.subType ? item.subType : item.type"
                  :icon="getTypeIcon(item)"
                  @click="preloadCheck(item)"
                />
              </template>
              <template #[`item.name`]="{ item, index }">
                <span
                  :key="item.id"
                  class="recent-name"
                  :data-testid="'desktop-recent-row-' + index"
                >
                  <div v-if="setOrGetConversionJob(item.id)">
                    <span class="text-primary-darken-1 text-title-medium pt-1">
                      {{ item.name }}
                    </span>
                    <span class="pl-4">
                      Converting
                      <v-icon class="mdi-spin">
                        mdi-autorenew
                      </v-icon>
                    </span>
                  </div>
                  <div v-else-if="item.error">
                    <span
                      class="text-error text-title-medium pt-1 link"
                      @click="preloadCheck(item)"
                    >
                      {{ item.name }}
                    </span>
                    <v-tooltip location="bottom">
                      <template #activator="{ props }">
                        <v-icon
                          color="error"
                          v-bind="props"
                        >
                          mdi-alert-circle
                        </v-icon>
                      </template>
                      <span>{{ item.error }}</span>
                    </v-tooltip>
                  </div>
                  <div v-else-if="queuedConversionDatasetIds.includes(item.id)">
                    <span class="text-primary-darken-1 text-title-medium pt-1">
                      {{ item.name }}
                    </span>
                    <v-chip size="small">
                      Awaiting Conversion
                      <v-icon
                        end
                        class="mdi-spin"
                      >
                        mdi-autorenew
                      </v-icon>
                    </v-chip>
                  </div>
                  <div
                    v-else
                    class="link text-primary-lighten-3 text-title-medium pt-1"
                    style="line-height: initial;"
                    @click="preloadCheck(item)"
                  >
                    {{ item.name }}
                  </div>
                  <div class="text-grey text-body-small d-flex align-center">
                    <dataset-source-info
                      :dataset-id="item.id"
                      class="flex-shrink-0 mr-1"
                    />
                    <span>
                      {{
                        item.imageListPath
                          || item.originalBasePath
                          || 'Data imported from several locations'
                      }}
                    </span>
                  </div>
                </span>
              </template>
              <template #[`item.accessedAt`]="{ item }">
                <span
                  :key="item.id"
                  class="text-grey text-body-medium"
                >
                  {{ toDisplayString(item.accessedAt) }}
                </span>
              </template>
              <template #[`item.trainingSplit`]="{ item }">
                <TrainingSplitMenu
                  :key="item.id"
                  :dataset-ids="splitTargetIds(item)"
                  @saved="splitSaved"
                >
                  <template #activator="{ props, saving }">
                    <v-btn
                      variant="text"
                      size="x-small"
                      class="px-1"
                      :loading="saving"
                      v-bind="props"
                    >
                      <TrainingSplitChip
                        v-if="item.trainingSplit"
                        :split="item.trainingSplit"
                        x-small
                      />
                      <span
                        v-else
                        class="text-grey"
                      >
                        None
                      </span>
                      <v-icon size="small">
                        mdi-menu-down
                      </v-icon>
                    </v-btn>
                  </template>
                </TrainingSplitMenu>
              </template>
              <template #[`item.select`]="{ item }">
                <v-checkbox-btn
                  :key="item.id"
                  :model-value="isSelected(item)"
                  :ripple="false"
                  @update:model-value="toggleSelected(item)"
                />
              </template>
            </v-data-table>
          </v-card>
        </v-row>
      </v-col>
    </v-container>
    <v-snackbar
      :model-value="error !== null"
      :timeout="-1"
      color="error"
    >
      {{ error }}
      <template #actions>
        <v-btn
          variant="text"
          @click="resetError"
        >
          Close
        </v-btn>
      </template>
    </v-snackbar>
  </v-main>
</template>

<style lang="scss">
/* v2's `shrink` field kept the input's intrinsic width (~240px). */
.recent-search {
  flex-basis: 240px;
}
.recent-toolbar {
  gap: 8px;
}
/* Paths have no spaces to break at. `anywhere` (unlike `break-word`) also lets the
   column shrink, so a long path can't push the other columns out of view. */
.recent-name {
  overflow-wrap: anywhere;
}
.icon-col {
  max-width: 40px;
}
.link {
  &:hover{
    cursor: pointer;
    text-decoration: underline;
  }
}
</style>
