<!--
  Batch multicam import: pick a root folder of collect folders (collect -> camera -> images),
  review the scan/validation summary, then import one multicam dataset per valid collect,
  continuing past per-collect failures.
-->
<script lang="ts">
import {
  computed, defineComponent, PropType, ref, Ref,
} from 'vue';
import type { DataTableHeader } from 'vuetify';
import {
  MultiCamBatchCollect,
  MultiCamBatchScanResult,
} from 'dive-common/multiCamBatchScan';

interface CollectStatus {
  state: 'ready' | 'blocked' | 'importing' | 'done' | 'failed';
  /** Failure detail, or non-fatal warnings for a completed import. */
  message?: string;
}

const headers: DataTableHeader[] = [
  {
    title: '', align: 'center', sortable: false, key: 'selected', width: '48',
  },
  {
    title: 'Dataset Name', align: 'start', sortable: false, key: 'name',
  },
  {
    title: 'Cameras', align: 'start', sortable: false, key: 'cameras',
  },
  {
    title: 'Issues', align: 'start', sortable: false, key: 'issues',
  },
  {
    title: 'Status', align: 'start', sortable: false, key: 'status', width: '160',
  },
];

export default defineComponent({
  name: 'ImportMultiCamBatchDialog',
  props: {
    chooseAndScan: {
      type: Function as PropType<() => Promise<MultiCamBatchScanResult | null>>,
      required: true,
    },
    importCollect: {
      type: Function as PropType<(
        collect: MultiCamBatchCollect,
        datasetName: string,
      ) => Promise<string[] | undefined>>,
      required: true,
    },
    chooseFolderLabel: {
      type: String,
      default: 'Choose Root Folder',
    },
    title: {
      type: String,
      default: 'Batch Multi Camera Import',
    },
    description: {
      type: String,
      default: (
        'Select a top-level folder whose subfolders are collects, each holding the same '
        + 'camera subfolders (for example EO, IR, UV). One multi camera dataset is created '
        + 'per collect. Registration .json files next to the camera folders are attached '
        + 'automatically. Flat collects of *_rgb / *_ir / *_uv images become one dataset '
        + 'with a camera per modality.'
      ),
    },
  },

  emits: ['abort'],

  setup(props) {
    const scan: Ref<MultiCamBatchScanResult | null> = ref(null);
    const scanning = ref(false);
    const importing = ref(false);
    const finished = ref(false);
    const errorMessage: Ref<string | null> = ref(null);
    const statuses: Ref<Record<string, CollectStatus>> = ref({});
    const selectedState: Ref<Record<string, boolean>> = ref({});
    const datasetNames: Ref<Record<string, string>> = ref({});

    const importableCollects = computed(() => (scan.value
      ? scan.value.collects.filter((collect) => collect.importArgs !== null)
      : []));

    const selectedImportableCollects = computed(() => importableCollects.value
      .filter((collect) => selectedState.value[collect.name]));

    const allImportableSelected = computed(() => {
      const importable = importableCollects.value;
      return importable.length > 0
        && importable.every((collect) => selectedState.value[collect.name]);
    });

    const someImportableSelected = computed(() => {
      const importable = importableCollects.value;
      const selectedCount = importable
        .filter((collect) => selectedState.value[collect.name]).length;
      return selectedCount > 0 && selectedCount < importable.length;
    });

    const canImport = computed(() => selectedImportableCollects.value.length > 0
      && selectedImportableCollects.value.every(
        (collect) => (datasetNames.value[collect.name] || '').trim().length > 0,
      ));

    const doneCount = computed(() => Object.values(statuses.value)
      .filter((status) => status.state === 'done').length);
    const failedCount = computed(() => Object.values(statuses.value)
      .filter((status) => status.state === 'failed').length);
    const blockedCount = computed(() => (scan.value
      ? scan.value.collects.length - importableCollects.value.length
      : 0));
    const notImportedCount = computed(() => importableCollects.value
      .filter((collect) => !selectedState.value[collect.name]).length);

    function resetAfterScan() {
      const nextStatuses: Record<string, CollectStatus> = {};
      const nextSelected: Record<string, boolean> = {};
      const nextDatasetNames: Record<string, string> = {};
      scan.value?.collects.forEach((collect) => {
        nextStatuses[collect.name] = { state: collect.importArgs ? 'ready' : 'blocked' };
        nextSelected[collect.name] = collect.importArgs !== null;
        nextDatasetNames[collect.name] = collect.importArgs?.datasetName || collect.name;
      });
      statuses.value = nextStatuses;
      selectedState.value = nextSelected;
      datasetNames.value = nextDatasetNames;
    }

    function toggleSelectAll(selected: boolean) {
      const next = { ...selectedState.value };
      importableCollects.value.forEach((collect) => {
        next[collect.name] = selected;
      });
      selectedState.value = next;
    }

    function setSelected(name: string, selected: boolean) {
      selectedState.value = { ...selectedState.value, [name]: selected };
    }

    async function chooseRootFolder() {
      errorMessage.value = null;
      scan.value = null;
      finished.value = false;
      scanning.value = true;
      try {
        scan.value = await props.chooseAndScan();
        if (scan.value) {
          resetAfterScan();
        }
      } catch (err) {
        errorMessage.value = String(err);
      } finally {
        scanning.value = false;
      }
    }

    async function runImports() {
      if (importing.value || !canImport.value) {
        return;
      }
      importing.value = true;
      errorMessage.value = null;
      // Sequential on purpose: concurrent imports can conflict behind the scenes
      // and per-collect failures must not stop the batch.
      // eslint-disable-next-line no-restricted-syntax
      for (const collect of selectedImportableCollects.value) {
        statuses.value = { ...statuses.value, [collect.name]: { state: 'importing' } };
        const datasetName = (datasetNames.value[collect.name] || collect.name).trim();
        try {
          // eslint-disable-next-line no-await-in-loop
          const warnings = await props.importCollect(collect, datasetName);
          statuses.value = {
            ...statuses.value,
            [collect.name]: {
              state: 'done',
              ...(warnings?.length ? { message: warnings.join(' ') } : {}),
            },
          };
        } catch (err) {
          statuses.value = {
            ...statuses.value,
            [collect.name]: { state: 'failed', message: String(err) },
          };
        }
      }
      importing.value = false;
      finished.value = true;
    }

    function statusChip(collect: MultiCamBatchCollect): { text: string; color: string } {
      if (!collect.importArgs) {
        return { text: 'Skipped', color: 'warning' };
      }
      if (!selectedState.value[collect.name]) {
        return { text: finished.value ? 'Not imported' : 'Not selected', color: 'grey-darken-1' };
      }
      const status = statuses.value[collect.name];
      switch (status?.state) {
        case 'importing':
          return { text: 'Importing', color: 'primary' };
        case 'done':
          return { text: 'Imported', color: 'success' };
        case 'failed':
          return { text: 'Failed', color: 'error' };
        default:
          return { text: 'Ready', color: 'grey-darken-1' };
      }
    }

    return {
      scan,
      scanning,
      importing,
      finished,
      errorMessage,
      statuses,
      selectedState,
      datasetNames,
      headers,
      importableCollects,
      selectedImportableCollects,
      allImportableSelected,
      someImportableSelected,
      canImport,
      doneCount,
      failedCount,
      blockedCount,
      notImportedCount,
      chooseRootFolder,
      runImports,
      statusChip,
      toggleSelectAll,
      setSelected,
    };
  },
});
</script>

<template>
  <v-card
    data-testid="dialog-import-multicam-batch"
    border
    class="import-card"
  >
    <v-card-title class="text-headline-small">
      {{ title }}
    </v-card-title>
    <v-card-text>
      <p class="text-grey-lighten-1">
        {{ description }}
      </p>
      <v-row
        no-gutters
        class="align-center mb-3"
      >
        <v-btn
          color="primary"
          :disabled="scanning || importing"
          @click="chooseRootFolder"
        >
          <v-icon class="mr-2">
            mdi-folder-multiple-image
          </v-icon>
          {{ chooseFolderLabel }}
        </v-btn>
        <span
          v-if="scan"
          class="ml-4 text-grey"
        >
          {{ scan.rootPath }}
        </span>
      </v-row>
      <v-progress-linear
        v-if="scanning"
        indeterminate
        color="light-blue"
        class="mb-3"
      />
      <v-alert
        v-if="errorMessage"
        type="error"
        variant="outlined"
        density="compact"
      >
        {{ errorMessage }}
      </v-alert>
      <template v-if="scan">
        <v-alert
          v-for="problem in scan.problems"
          :key="problem"
          type="error"
          variant="outlined"
          density="compact"
        >
          {{ problem }}
        </v-alert>
        <div
          v-if="scan.cameraNames.length"
          class="mb-2"
        >
          <span class="mr-2">Cameras:</span>
          <v-chip
            v-for="camera in scan.cameraNames"
            :key="camera"
            size="small"
            class="mr-1"
          >
            {{ camera }}
          </v-chip>
        </div>
        <v-data-table
          :headers="headers"
          :items="scan.collects"
          item-value="name"
          disable-sort
          :items-per-page="-1"
          hide-default-footer
          density="compact"
        >
          <template #[`header.selected`]>
            <v-checkbox-btn
              :model-value="allImportableSelected"
              :indeterminate="someImportableSelected"
              :disabled="!importableCollects.length || importing || finished"
              @update:model-value="toggleSelectAll"
            />
          </template>
          <template #[`item.selected`]="{ item }">
            <v-checkbox-btn
              v-if="item.importArgs"
              :model-value="selectedState[item.name]"
              :disabled="importing || finished"
              @update:model-value="setSelected(item.name, $event)"
            />
          </template>
          <template #[`item.name`]="{ item }">
            <template v-if="item.importArgs">
              <v-text-field
                v-model="datasetNames[item.name]"
                density="compact"
                hide-details
                placeholder="Dataset name"
                :disabled="importing || finished || !selectedState[item.name]"
              />
              <div class="text-grey text-body-small">
                Collect folder: {{ item.name }}
              </div>
            </template>
            <span
              v-else
              class="text-grey"
            >{{ item.name }}</span>
          </template>
          <template #[`item.cameras`]="{ item }">
            <span v-if="item.cameras.length">
              <v-chip
                v-for="camera in item.cameras"
                :key="camera.name"
                size="x-small"
                class="mr-1"
              >
                {{ camera.name }} ({{ camera.imageCount }})
              </v-chip>
            </span>
            <span
              v-else
              class="text-grey"
            >none</span>
            <div
              v-if="item.transformFiles.length"
              class="text-grey text-body-small"
            >
              Registration: {{ item.transformFiles.join(', ') }}
            </div>
          </template>
          <template #[`item.issues`]="{ item }">
            <div
              v-for="problem in item.problems"
              :key="`problem-${problem}`"
              class="text-error text-body-small"
            >
              {{ problem }}
            </div>
            <div
              v-for="warning in item.warnings"
              :key="`warning-${warning}`"
              class="text-warning text-body-small"
            >
              {{ warning }}
            </div>
            <div
              v-if="statuses[item.name] && statuses[item.name].message"
              class="text-body-small"
              :class="statuses[item.name].state === 'done' ? 'text-warning' : 'text-error'"
            >
              {{ statuses[item.name].message }}
            </div>
          </template>
          <template #[`item.status`]="{ item }">
            <v-chip
              size="small"
              variant="outlined"
              :color="statusChip(item).color"
            >
              {{ statusChip(item).text }}
            </v-chip>
          </template>
        </v-data-table>
        <v-alert
          v-if="finished"
          :type="failedCount ? 'warning' : 'success'"
          variant="outlined"
          density="compact"
          class="mt-3"
        >
          Imported {{ doneCount }} of {{ selectedImportableCollects.length }} selected collects
          <template v-if="failedCount">
            ({{ failedCount }} failed)
          </template>
          <template v-if="blockedCount">
            ({{ blockedCount }} skipped due to validation problems)
          </template>
          <template v-if="notImportedCount">
            ({{ notImportedCount }} not selected)
          </template>
        </v-alert>
      </template>
      <v-row
        no-gutters
        class="align-center mt-4"
      >
        <v-spacer />
        <v-btn
          variant="outlined"
          class="mr-3"
          :disabled="importing"
          @click="$emit('abort', doneCount)"
        >
          {{ finished ? 'Close' : 'Cancel' }}
        </v-btn>
        <v-btn
          color="primary"
          :disabled="!canImport || importing || finished"
          :loading="importing"
          @click="runImports"
        >
          Import {{ selectedImportableCollects.length }}
          Collect{{ selectedImportableCollects.length === 1 ? '' : 's' }}
        </v-btn>
      </v-row>
    </v-card-text>
  </v-card>
</template>
