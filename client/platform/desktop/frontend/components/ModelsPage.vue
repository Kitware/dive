<script lang="ts">
import {
  computed, defineComponent, onBeforeMount, ref,
} from 'vue';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { Pipelines, useApi, Pipe } from 'dive-common/apispec';
import { DataTableHeader } from 'vuetify';
import { useRouter } from 'vue-router';
import { invoke as ipcInvoke } from 'platform/desktop/frontend/ipc';
import NavigationBar from './NavigationBar.vue';

export default defineComponent({
  name: 'ModelsPage',
  components: { NavigationBar },
  setup() {
    const { mdAndDown } = useDiveDisplay();
    const {
      getPipelineList, deleteTrainedPipeline, exportTrainedPipeline,
    } = useApi();
    const { prompt } = usePrompt();
    const router = useRouter();

    const unsortedPipelines = ref({} as Pipelines);
    const search = ref('');
    const busy = ref(false);
    const error = ref('');

    async function refresh() {
      unsortedPipelines.value = await getPipelineList();
    }
    onBeforeMount(refresh);

    async function importModel() {
      const selected = await window.diveDesktop.showOpenDialog({
        title: 'Import model ZIP',
        filters: [{ name: 'Model ZIP', extensions: ['zip'] }],
        properties: ['openFile'],
      });
      if (selected.canceled || !selected.filePaths.length) return;
      busy.value = true;
      error.value = '';
      try {
        await ipcInvoke('import-model-pack', selected.filePaths[0]);
        await refresh();
      } catch (err) {
        error.value = String(err);
      } finally {
        busy.value = false;
      }
    }

    async function exportZip(item: Pipe) {
      const selected = await window.diveDesktop.showSaveDialog({
        title: 'Export model to ZIP',
        defaultPath: `${item.name}.zip`,
        filters: [{ name: 'Model ZIP', extensions: ['zip'] }],
      });
      if (selected.canceled || !selected.filePath) return;
      busy.value = true;
      error.value = '';
      try {
        await ipcInvoke('export-model-pack', item, selected.filePath);
      } catch (err) {
        error.value = String(err);
      } finally {
        busy.value = false;
      }
    }

    /**
     * The user's own pipelines: trained ones, plus stereo and N-camera ones
     * (listed under those categories), which are told apart from shipped
     * pipelines by carrying a full path.
     */
    const trainedModels = computed(() => Object.entries(unsortedPipelines.value)
      .flatMap(([type, category]) => category.pipes
        .filter((pipe) => type === 'trained' || /^(\/|[A-Za-z]:[\\/])/.test(pipe.pipe))));

    async function deleteModel(item: Pipe) {
      const confirmDelete = await prompt({
        title: `Delete "${item.name}" model`,
        text: 'Delete this model pack, including all of its pipelines, weights, and supporting files?',
        positiveButton: 'Delete',
        negativeButton: 'Cancel',
        confirm: true,
      });

      if (confirmDelete) {
        try {
          await deleteTrainedPipeline(item);
          unsortedPipelines.value = await getPipelineList();
        } catch (err) {
          let text = 'Unable to delete model';
          text = `${text}: ${err}`;
          prompt({
            title: 'Delete Failed',
            text,
            positiveButton: 'OK',
          });
        }
      }
    }

    async function exportModel(item: Pipe) {
      if (!item.onnxConvertible) return;
      const selected = await window.diveDesktop.showSaveDialog({
        title: 'Convert model to ONNX',
        defaultPath: 'model.onnx',
        filters: [{ name: 'ONNX model', extensions: ['onnx'] }],
      });
      if (selected.canceled || !selected.filePath) return;
      try {
        await exportTrainedPipeline(selected.filePath, item);
        router.push('/jobs');
      } catch (err) {
        error.value = String(err);
      }
    }

    function onnxTooltip(item: Pipe) {
      return item.onnxConvertible
        ? 'Convert to ONNX'
        : 'ONNX conversion requires a .weights, .ckpt, or .pth file in the model pack';
    }

    const trainedHeadersTmpl: DataTableHeader[] = [
      {
        title: 'Model',
        key: 'name',
        sortable: true,
      },
      {
        title: 'Edit',
        key: 'edit',
        sortable: false,
        width: 80,
      },
      {
        title: 'Export to ZIP',
        key: 'zip',
        sortable: false,
        width: 120,
      },
      {
        title: 'Convert to ONNX',
        key: 'export',
        sortable: false,
        width: 160,
      }, {
        title: 'Delete',
        key: 'delete',
        sortable: false,
        width: 80,
      },
    ];

    return {
      mdAndDown,
      busy,
      error,
      importModel,
      exportZip,
      deleteModel,
      exportModel,
      onnxTooltip,
      items: trainedModels,
      headers: trainedHeadersTmpl,
      search,
    };
  },
});
</script>

<template>
  <v-main>
    <navigation-bar />
    <v-container :fluid="mdAndDown">
      <v-card class="trained-models-wrapper mt-4 pa-6">
        <v-card-title>
          Trained Models
          <v-spacer />
          <v-btn color="primary" :disabled="busy" @click="importModel">
            <v-icon start>
              mdi-import
            </v-icon>
            Import
          </v-btn>
        </v-card-title>
        <v-card-text>
          <p>Below is a list of your trained and imported models. It doesn't include pretrained models provided by VIAME.</p>
          <v-alert v-if="error" type="error" closable>
            {{ error }}
          </v-alert>
          <v-progress-linear v-if="busy" indeterminate />
        </v-card-text>

        <template v-if="items.length > 0">
          <v-text-field
            v-model="search"
            label="Search..."
            prepend-inner-icon="mdi-magnify"
            density="compact"
            variant="solo-filled"
            single-line
          />
        </template>

        <v-data-table
          v-bind="{ headers: headers, items: items }"
          no-data-text="You don't have any trained model"
          :search="search"
        >
          <template #[`item.edit`]="{ item }">
            <v-btn
              color="info"
              size="small"
              title="Edit pipeline settings"
              aria-label="Edit pipeline settings"
              :to="{ name: 'pipeline-editor', query: { type: item.type, pipe: item.pipe } }"
            >
              <v-icon>mdi-pencil</v-icon>
            </v-btn>
          </template>

          <template #[`item.zip`]="{ item }">
            <v-btn color="info" size="small" :disabled="busy" title="Export to ZIP" aria-label="Export to ZIP" @click="exportZip(item)">
              <v-icon>mdi-folder-zip</v-icon>
            </v-btn>
          </template>

          <template #[`item.export`]="{ item }">
            <v-tooltip location="bottom" max-width="280">
              <template #activator="{ props }">
                <span
                  class="d-inline-block"
                  v-bind="props"
                >
                  <v-btn
                    :key="item.name"
                    :disabled="busy || !item.onnxConvertible"
                    color="info"
                    size="small"
                    aria-label="Convert to ONNX"
                    @click="exportModel(item)"
                  >
                    <v-icon>mdi-export</v-icon>
                  </v-btn>
                </span>
              </template>
              <span>{{ onnxTooltip(item) }}</span>
            </v-tooltip>
          </template>

          <template #[`item.delete`]="{ item }">
            <v-btn
              :key="item.name"
              :disabled="busy"
              color="error"
              size="small"
              @click="deleteModel(item)"
            >
              <v-icon>mdi-trash-can</v-icon>
            </v-btn>
          </template>
        </v-data-table>
      </v-card>
    </v-container>
  </v-main>
</template>

<style lang="scss" scoped>
.trained-models-wrapper {
  max-width: 1200px;
  margin: auto;
}
</style>
