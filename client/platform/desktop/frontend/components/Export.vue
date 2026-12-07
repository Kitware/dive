<script lang="ts">
import {
  defineComponent, reactive, computed, toRef, watch, ref, mergeProps,
} from 'vue';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';

import {
  usePendingSaveCount, useHandler, useTrackFilters, useSelectedCamera,
} from 'vue-media-annotator/provides';
import AutosavePrompt from 'dive-common/components/AutosavePrompt.vue';
import { MultiType } from 'dive-common/constants';
import { referenceCameraName } from 'dive-common/multicamDisplay';
import { buildPerCameraRegistrationFiles } from 'vue-media-annotator/alignedView/cameraRegistrationFiles';
import {
  loadConfig, exportDataset, exportConfiguration, exportCalibrationFile,
  exportCameraRegistration, exportMulticamEverything,
} from 'platform/desktop/frontend/api';
import type { JsonConfig } from 'platform/desktop/constants';

type ExportType = 'dataset' | 'configuration' | 'trackJSON' | 'coco' | 'everything';

export default defineComponent({
  name: 'Export',

  components: { AutosavePrompt },

  props: {
    id: {
      type: String,
      required: true,
    },
    buttonOptions: {
      type: Object,
      default: () => ({}),
    },
    menuOptions: {
      type: Object,
      default: () => ({}),
    },
  },

  setup(props) {
    const { mdAndDown } = useDiveDisplay();
    const data = reactive({
      menuOpen: false,
      excludeBelowThreshold: true,
      excludeUncheckedTypes: false,
      activator: 0,
      err: null as unknown,
      meta: null as JsonConfig | null,
      outPath: '',
    });
    const savePrompt = ref(false);
    const pendingExportType = ref<ExportType>('dataset');

    const pendingSaveCount = usePendingSaveCount();
    const { save } = useHandler();
    const { checkedTypes } = useTrackFilters();
    const selectedCamera = useSelectedCamera();

    const parentId = computed(() => props.id.split('/')[0]);

    watch(toRef(data, 'menuOpen'), async (newval) => {
      if (newval) {
        data.meta = await loadConfig(parentId.value);
      } else {
        data.err = null;
        data.outPath = '';
      }
    });

    const thresholds = computed(() => (
      data.meta
        ? Object.keys(data.meta.confidenceFilters || {})
        : []));

    const isMulticamDataset = computed(() => data.meta?.type === MultiType);

    const activeCameraName = computed(() => {
      if (selectedCamera.value) {
        return selectedCamera.value;
      }
      const parts = props.id.split('/');
      return parts.length > 1 ? parts[1] : null;
    });

    const calibrationExportName = computed(() => {
      const multiCam = data.meta?.multiCam;
      return multiCam?.calibrationOriginalName
        ?? multiCam?.calibrationSourcePath?.replace(/^.*[\\/]/, '')
        ?? multiCam?.calibration?.replace(/^.*[\\/]/, '')
        ?? null;
    });
    const cameraFileSupported = computed(
      () => data.meta?.subType === 'stereo' && !!calibrationExportName.value,
    );

    // Cameras with an exportable registration: each pair files under its
    // non-reference camera (reference = first camera in display order),
    // matching how the backend groups pairs into
    // <camera>_to_<reference>_registration.json.
    const registrationFiles = computed(() => {
      const { meta } = data;
      if (!meta || meta.type !== MultiType || !meta.multiCam) {
        return [];
      }
      return buildPerCameraRegistrationFiles({
        homographies: meta.cameraHomographies ?? {},
        observations: meta.cameraCorrespondences ?? {},
        transformTypes: meta.cameraTransformTypes ?? {},
        source: meta.cameraRegistrationSource ?? null,
      }, referenceCameraName(meta.multiCam));
    });

    async function exportRegistration(camera: string) {
      const entry = registrationFiles.value.find((file) => file.camera === camera);
      if (!entry) return;
      const location = await window.diveDesktop.showSaveDialog({
        title: 'Export Camera Registration',
        defaultPath: entry.name,
      });
      if (location.canceled || !location.filePath) return;
      try {
        data.err = null;
        const { exportedPath } = await exportCameraRegistration(
          parentId.value,
          location.filePath,
          camera,
        );
        data.outPath = exportedPath;
      } catch (err) {
        data.err = err;
        throw err;
      }
    }

    async function exportCameraFile() {
      if (!calibrationExportName.value) return;
      const location = await window.diveDesktop.showSaveDialog({
        title: 'Export Camera File',
        defaultPath: calibrationExportName.value,
      });
      if (location.canceled || !location.filePath) return;
      try {
        data.err = null;
        await exportCalibrationFile(parentId.value, location.filePath);
        data.outPath = location.filePath;
      } catch (err) {
        data.err = err;
        throw err;
      }
    }

    async function doExport({ type, forceSave = false }: { type: ExportType; forceSave?: boolean}) {
      if (pendingSaveCount.value > 0 && forceSave) {
        await save();
        savePrompt.value = false;
      } else if (pendingSaveCount.value > 0) {
        pendingExportType.value = type;
        savePrompt.value = true;
        return;
      }
      try {
        const typeFilter = data.excludeUncheckedTypes ? checkedTypes.value : [];
        if (type === 'dataset') {
          data.err = null;
          data.outPath = await exportDataset(props.id, data.excludeBelowThreshold, typeFilter);
        } else if (type === 'trackJSON') {
          data.err = null;
          data.outPath = await exportDataset(props.id, data.excludeBelowThreshold, typeFilter, 'json');
        } else if (type === 'coco') {
          data.err = null;
          data.outPath = await exportDataset(props.id, data.excludeBelowThreshold, typeFilter, 'coco');
        } else if (type === 'configuration') {
          data.outPath = await exportConfiguration(props.id);
        } else if (type === 'everything') {
          data.err = null;
          data.outPath = await exportMulticamEverything(
            parentId.value,
            data.excludeBelowThreshold,
            typeFilter,
          );
        }
      } catch (err) {
        data.err = err;
        throw err;
      }
    }

    return {
      mergeProps,
      mdAndDown,
      data,
      doExport,
      exportCameraFile,
      exportRegistration,
      registrationFiles,
      cameraFileSupported,
      calibrationExportName,
      savePrompt,
      pendingExportType,
      thresholds,
      checkedTypes,
      isMulticamDataset,
      activeCameraName,
    };
  },
});
</script>

<template>
  <v-menu
    v-model="data.menuOpen"
    :close-on-content-click="false"
    :nudge-width="280"
    v-bind="menuOptions"
    max-width="280"
  >
    <template #activator="{ props: menuProps }">
      <v-tooltip location="bottom">
        <template #activator="{ props: tooltipProps }">
          <v-btn
            class="ma-0"
            data-testid="topbar-export-btn"
            v-bind="mergeProps(buttonOptions, tooltipProps, menuProps)"
          >
            <div>
              <v-icon>
                mdi-export
              </v-icon>
              <span
                v-show="!mdAndDown || buttonOptions.block"
                class="pl-1"
              >
                Export
              </span>
            </div>
          </v-btn>
        </template>
        <span> Export Supplementary Data </span>
      </v-tooltip>
    </template>
    <template>
      <v-card
        v-if="data.menuOpen"
        data-testid="desktop-export-menu"
      >
        <v-card-title>
          Export options
        </v-card-title>

        <v-card-text class="pb-2">
          <v-dialog
            max-width="600"
            persistent
            :model-value="data.err"
            :overlay-opacity="0.95"
          >
            <v-card
              border
              data-testid="dialog-desktop-export-error"
            >
              <v-card-text class="pa-3">
                <v-card-text class="text-headline-large">
                  Error
                </v-card-text>
                <v-alert
                  type="error"
                >
                  {{ data.err }}
                </v-alert>
              </v-card-text>
              <v-card-actions>
                <v-spacer />
                <v-btn
                  color="primary"
                  @click="data.err = null"
                >
                  <v-icon>mdi-close</v-icon>
                  Dismiss
                </v-btn>
              </v-card-actions>
            </v-card>
          </v-dialog>
          <AutosavePrompt
            v-model="savePrompt"
            @save="doExport({ type: pendingExportType, forceSave: true })"
          />
          <v-alert
            v-if="data.outPath"
            density="compact"
            class="text-body-small"
            type="success"
          >
            Export succeeded.
          </v-alert>
          <v-alert
            v-if="isMulticamDataset && activeCameraName"
            type="info"
            variant="outlined"
            class="mb-2 active-camera-alert"
          >
            <div class="active-camera-label">
              Annotations export from the active camera
            </div>
            <div class="active-camera-name d-flex align-center">
              <v-icon class="mr-2">
                mdi-camera
              </v-icon>
              {{ activeCameraName }}
            </div>
          </v-alert>
          <div v-else>
            Export to Annotations
          </div>
          <template v-if="thresholds.length">
            <v-checkbox
              v-model="data.excludeBelowThreshold"
              label="exclude tracks below confidence threshold"
              dense
              hide-details
            />
            <div
              v-if="data.meta && data.meta.confidenceFilters"
              class="pt-2"
            >
              <div>Current thresholds:</div>
              <span
                v-for="(val, key) in data.meta.confidenceFilters"
                :key="key"
                class="pt-2"
              >
                ({{ key }}, {{ val }})
              </span>
            </div>
          </template>

          <template v-if="checkedTypes.length">
            <v-checkbox
              v-model="data.excludeUncheckedTypes"
              label="export checked types only"
              dense
              hint="Export only stored confidence pairs whose raw type names are checked; other pairs are removed from exported tracks"
              persistent-hint
              class="pt-0"
            />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-row>
            <v-col>
              <v-btn
                variant="flat"
                block
                class="my-1"
                data-testid="desktop-export-csv-btn"
                @click="doExport({ type: 'dataset' })"
              >
                <span>VIAME CSV</span>
              </v-btn>
              <v-btn
                variant="flat"
                block
                class="my-1"
                data-testid="desktop-export-coco-btn"
                @click="doExport({ type: 'coco' })"
              >
                <span>COCO JSON</span>
              </v-btn>
              <v-btn
                variant="flat"
                block
                class="my-1"
                data-testid="desktop-export-json-btn"
                @click="doExport({ type: 'trackJSON' })"
              >
                <span>DIVE JSON</span>
              </v-btn>
            </v-col>
          </v-row>
        </v-card-actions>
        <v-card-text class="pb-0">
          Export the dataset configuration, including
          attribute definitions, types, styles, thresholds, and dataset info.
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn
            variant="flat"
            block
            data-testid="desktop-export-configuration-btn"
            @click="doExport({ type: 'configuration' })"
          >
            Configuration
          </v-btn>
        </v-card-actions>
        <template v-if="cameraFileSupported">
          <v-card-text class="pb-0">
            Export the stereo camera / calibration file currently associated
            with this dataset.
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn
              variant="flat"
              block
              @click="exportCameraFile"
            >
              Camera File
            </v-btn>
          </v-card-actions>
        </template>
        <template v-if="registrationFiles.length">
          <v-card-text class="pb-0">
            Export the camera registration: one registration file per camera.
          </v-card-text>
          <v-card-actions>
            <v-row>
              <v-col>
                <v-btn
                  v-for="file in registrationFiles"
                  :key="file.camera"
                  variant="flat"
                  block
                  class="my-1"
                  :title="`Registration: ${file.camera}${file.destination ? ` → ${file.destination}` : ''}`"
                  @click="exportRegistration(file.camera)"
                >
                  <span class="registration-export-btn__label">
                    Registration: {{ file.camera }}{{ file.destination ? ` → ${file.destination}` : '' }}
                  </span>
                </v-btn>
              </v-col>
            </v-row>
          </v-card-actions>
        </template>
        <template v-if="isMulticamDataset">
          <v-card-text class="pb-0">
            Zip all cameras: annotations, calibration, and dataset metadata.
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn
              variant="flat"
              block
              @click="doExport({ type: 'everything' })"
            >
              Everything
            </v-btn>
          </v-card-actions>
        </template>
      </v-card>
    </template>
  </v-menu>
</template>

<style scoped>
.active-camera-alert {
  padding: 10px 12px;
}

.active-camera-label {
  font-size: 0.8125rem;
  line-height: 1.25;
  margin-bottom: 6px;
  opacity: 0.85;
}

.active-camera-name {
  font-size: 1.25rem;
  font-weight: 600;
  line-height: 1.3;
}

/* Long camera names overflow the block button otherwise; the full label is
   still available via the button's native title tooltip on hover. */
.registration-export-btn__label {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
