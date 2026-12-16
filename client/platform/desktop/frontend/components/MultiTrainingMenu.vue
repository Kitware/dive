<script lang="ts">
import type { DataTableHeader } from 'vuetify';

import {
  computed, defineComponent, onBeforeMount, reactive, ref, watch, mergeProps,
} from 'vue';
import {
  Pipelines, TrainingConfigs, useApi,
} from 'dive-common/apispec';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { itemsPerPageOptions, simplifyTrainingName, isValidEmail } from 'dive-common/constants';
import { clientSettings } from 'dive-common/store/settings';
import DatasetPicker from 'dive-common/components/DatasetPicker.vue';
import TrainingSplitChip from 'dive-common/components/TrainingSplitChip.vue';
import { summarizeTrainingSplits } from 'dive-common/trainingSplit';
import {
  DEFAULT_TRAINING_CAMERAS, TRAINING_CAMERA_OPTIONS, TrainingCameras,
} from 'dive-common/trainingCameras';

import { useRoute, useRouter } from 'vue-router';
import { DesktopJob, RunTraining } from 'platform/desktop/constants';
import {
  listResumableTrainingJobs, resumeTraining, discardResumableTraining,
} from '../api';
import { datasets, JsonConfigCache } from '../store/dataset';

export default defineComponent({
  components: { DatasetPicker, TrainingSplitChip },
  setup() {
    const {
      runTraining, getPipelineList, getTrainingConfigurations,
    } = useApi();
    const { prompt } = usePrompt();
    const router = useRouter();
    const route = useRoute();

    const unsortedPipelines = ref({} as Pipelines);
    const labelFile = ref(null as File | null);
    const labelText = ref('');

    function clearLabelText() {
      labelText.value = '';
    }

    watch(labelFile, () => {
      if (labelFile.value) {
        const reader = new FileReader();
        reader.onload = (evt) => {
          labelText.value = evt.target?.result as string;
        };
        reader.readAsText(labelFile.value);
      }
    });

    onBeforeMount(async () => {
      unsortedPipelines.value = await getPipelineList();
    });

    /* Stage dataset ids handed off by another page (e.g. the Library selection). */
    onBeforeMount(() => {
      const query = route.query.datasetIds;
      const values = Array.isArray(query) ? query : [query];
      values
        .flatMap((value) => (value || '').split(','))
        .forEach((id) => {
          const meta = datasets.value[id];
          if (meta) {
            data.stagedItems[id] = meta;
          }
        });
    });
    const resumableJobs = ref([] as DesktopJob[]);

    async function refreshResumable() {
      resumableJobs.value = await listResumableTrainingJobs();
    }
    onBeforeMount(refreshResumable);

    const resumableItems = computed(() => resumableJobs.value.map((job) => ({
      job,
      title: job.title,
      config: (job.args as RunTraining).trainingConfig,
      datasetCount: job.datasetIds.length,
      started: job.startTime ? new Date(job.startTime).toLocaleString() : '',
    })));

    async function resumeJob(job: DesktopJob) {
      await resumeTraining(job);
      router.push({ name: 'jobs' });
    }

    async function discardJob(job: DesktopJob) {
      const confirmDiscard = await prompt({
        title: `Discard "${job.title}" training run`,
        text: 'Delete this run\'s intermediate training files? This cannot be undone.',
        positiveButton: 'Delete',
        negativeButton: 'Cancel',
        confirm: true,
      });
      if (!confirmDiscard) {
        return;
      }
      await discardResumableTraining(job);
      await refreshResumable();
    }

    const trainedPipelines = computed(() => {
      if (unsortedPipelines.value.trained) {
        return unsortedPipelines.value.trained.pipes.map((item) => item.name);
      }
      return [];
    });

    const nameRules = [
      (val: string) => (!trainedPipelines.value.includes(val) || 'A Trained pipeline with that name already exists'),
    ];
    const emailRules = [
      (val: string | null) => (!val || isValidEmail(val) || 'Enter a valid email address'),
    ];

    const data = reactive({
      stagedItems: {} as Record<string, JsonConfigCache>,
      trainingOutputName: '',
      selectedTrainingConfig: 'foo.whatever',
      fineTuneTraining: false,
      selectedFineTune: null as null | string,
      trainingConfigurations: {
        training: {
          configs: [],
          default: '',
        },
        models: {},
      } as TrainingConfigs,
      annotatedFramesOnly: false,
      monitorEmail: '' as string | null,
      timeLimitHours: '' as string | null,
      trainingCameras: DEFAULT_TRAINING_CAMERAS as TrainingCameras,
    });

    const headersTmpl: DataTableHeader[] = [
      {
        title: 'Dataset',
        key: 'name',
        sortable: true,
      },
      {
        title: 'Type',
        key: 'type',
        sortable: true,
        width: 160,
      },
      {
        title: 'fps',
        key: 'fps',
        sortable: true,
        width: 80,
      },
    ];

    onBeforeMount(async () => {
      const configs = await getTrainingConfigurations();
      data.trainingConfigurations = configs;
      data.selectedTrainingConfig = configs.training.default;
    });

    const modelNames = computed(() => {
      if (data.trainingConfigurations.models) {
        const list = Object.entries(data.trainingConfigurations.models)
          .map(([, value]) => value.name);
        return list;
      }
      return [];
    });

    function toggleStaged(meta: JsonConfigCache) {
      if (data.stagedItems[meta.id]) {
        delete data.stagedItems[meta.id];
      } else {
        data.stagedItems[meta.id] = meta;
      }
    }
    const availableItems = computed(() => Object.values(datasets.value));

    const stagedItems = computed(() => Object.values(data.stagedItems));

    const stagedIds = computed(() => Object.keys(data.stagedItems));

    /** A staged dataset is stereo or multicamera, so ask which cameras to use. */
    const includesMultiCamDataset = computed(() => stagedItems.value
      .some((item) => !!item.subType));

    /** Stage the picked datasets that are not staged yet. */
    function stageIds(ids: string[]) {
      ids.forEach((id) => {
        const meta = datasets.value[id];
        if (meta && !data.stagedItems[id]) toggleStaged(meta);
      });
    }

    function unstageIds(ids: string[]) {
      ids.forEach((id) => {
        if (data.stagedItems[id]) toggleStaged(data.stagedItems[id]);
      });
    }

    const splitSummary = computed(() => summarizeTrainingSplits(
      stagedItems.value.map((item) => item.trainingSplit),
    ));

    function timeLimitError(val: string | null): string | null {
      const hours = Number(val);
      return !val || (hours > 0 && Number.isFinite(hours)) ? null : 'Enter a number of hours';
    }
    const timeLimitRules = [(val: string | null) => timeLimitError(val) || true];

    const isReadyToTrain = computed(() => (
      stagedItems.value.length > 0
        && splitSummary.value.trainable
        && timeLimitError(data.timeLimitHours) === null
        && data.selectedTrainingConfig
        && data.trainingOutputName
        && (!data.monitorEmail || isValidEmail(data.monitorEmail))
    ));

    async function runTrainingOnFolder() {
      // Get the full data for fine tuning
      let foundTrainingModel;
      if (data.fineTuneTraining) {
        foundTrainingModel = Object.values(data.trainingConfigurations.models)
          .find((item) => item.name === data.selectedFineTune);
      }
      try {
        runTraining(
          stagedItems.value.map(({ id }) => id),
          data.trainingOutputName,
          data.selectedTrainingConfig,
          data.annotatedFramesOnly,
          labelText.value || undefined,
          foundTrainingModel,
          (data.monitorEmail || '').trim() || undefined,
          data.timeLimitHours ? Number(data.timeLimitHours) : undefined,
          includesMultiCamDataset.value ? data.trainingCameras : undefined,
        );
        router.push({ name: 'jobs' });
      } catch (err) {
        let text = 'Unable to run training';
        const trainingErr = err as { response?: { status?: number } };
        if (trainingErr.response && trainingErr.response.status === 403) {
          text = 'You do not have permission to run training on the selected resource(s).';
        }
        prompt({
          title: 'Training Failed',
          text,
          positiveButton: 'OK',
        });
      }
    }

    const resumableHeaders: DataTableHeader[] = [
      {
        title: 'Name',
        key: 'title',
        sortable: true,
      },
      {
        title: 'Configuration',
        key: 'config',
        sortable: true,
      },
      {
        title: 'Datasets',
        key: 'datasetCount',
        sortable: false,
        width: 100,
      },
      {
        title: 'Started',
        key: 'started',
        sortable: true,
        width: 200,
      },
      {
        title: 'Resume',
        key: 'resume',
        sortable: false,
        width: 90,
      },
      {
        title: 'Discard',
        key: 'discard',
        sortable: false,
        width: 90,
      },
    ];

    return {
      mergeProps,
      data,
      labelFile,
      clearLabelText,
      toggleStaged,
      stagedIds,
      stageIds,
      unstageIds,
      simplifyTrainingName,
      isReadyToTrain,
      includesMultiCamDataset,
      trainingCameraOptions: TRAINING_CAMERA_OPTIONS,
      timeLimitRules,
      runTrainingOnFolder,
      resumeJob,
      discardJob,
      nameRules,
      emailRules,
      itemsPerPageOptions,
      clientSettings,
      modelNames,
      resumable: {
        items: resumableItems,
        headers: resumableHeaders,
      },
      available: {
        items: availableItems,
        headers: headersTmpl,
      },
      splitSummary,
      staged: {
        items: stagedItems,
        headers: headersTmpl.concat({
          title: 'Split',
          key: 'trainingSplit',
          sortable: true,
          width: 110,
        }, {
          title: 'Exclude',
          key: 'action',
          sortable: false,
          width: 80,
        }),
      },
    };
  },
});
</script>

<template>
  <div class="multitraining-menu">
    <div class="mb-4">
      <v-card-title class="text-headline-large px-0">
        Training configuration
      </v-card-title>
      <v-card-text class="px-0">
        Name the model and choose a configuration, then add datasets below.
      </v-card-text>
      <v-row
        class="mt-4 pt-0"
        density="compact"
      >
        <v-col sm="5">
          <v-text-field
            v-model="data.trainingOutputName"
            :rules="nameRules"
            variant="outlined"
            density="compact"
            aria-required
            label="Output Name (Required)"
          />
        </v-col>
        <v-col sm="7">
          <v-select
            v-model="data.selectedTrainingConfig"
            variant="outlined"
            density="compact"
            label="Configuration File (Required)"
            :items="data.trainingConfigurations.training.configs"
            item-title="name"
            item-value="name"
            :hint="data.selectedTrainingConfig"
            persistent-hint
          >
            <template #item="{ item, props: itemProps }">
              <v-tooltip
                location="left"
                :open-delay="250"
                :disabled="!item.description"
                max-width="300"
                content-class="pipeline-description-tooltip"
              >
                <template #activator="{ props: tooltipProps }">
                  <v-list-item
                    v-bind="mergeProps(itemProps, tooltipProps)"
                  >
                    <template #title>
                      {{ simplifyTrainingName(item.name) }}
                    </template>
                  </v-list-item>
                </template>
                <span>{{ item.description }}</span>
              </v-tooltip>
            </template>
            <template #selection="{ internalItem }">
              {{ simplifyTrainingName(internalItem.title) }}
            </template>
          </v-select>
        </v-col>
      </v-row>
      <v-row
        class="my-4 pt-0"
        density="compact"
      >
        <v-col cols="12" sm="6">
          <v-file-input
            v-model="labelFile"
            icon="mdi-folder-open"
            label="Labels .txt, .csv, or .json (optional)"
            hint="Combine or rename output classes using a labels .txt, .csv, or .json file"
            persistent-hint
            density="compact"
            variant="outlined"
            hide-details
            clearable
            @click:clear="clearLabelText"
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="data.monitorEmail"
            :rules="emailRules"
            prepend-icon="mdi-email-outline"
            variant="outlined"
            density="compact"
            clearable
            label="Email progress reports to (optional)"
            hint="Sends training progress, error and completion reports; requires mail to be configured for VIAME"
            persistent-hint
          />
        </v-col>
        <v-col cols="12" sm="6">
          <v-text-field
            v-model="data.timeLimitHours"
            :rules="timeLimitRules"
            type="number"
            min="0"
            step="any"
            prepend-icon="mdi-timer-outline"
            variant="outlined"
            density="compact"
            clearable
            label="Time limit in hours (optional)"
            hint="Training stops after this long and keeps the best model so far"
            persistent-hint
          />
        </v-col>
      </v-row>
      <v-row
        v-if="includesMultiCamDataset"
        class="mt-4"
      >
        <v-col cols="6">
          <v-select
            v-model="data.trainingCameras"
            :items="trainingCameraOptions"
            item-title="text"
            label="Stereo / Multicamera Datasets"
            hint="Train across every camera, or only the left or right camera, of each stereo or multicamera dataset"
            persistent-hint
            density="compact"
            variant="outlined"
          />
        </v-col>
      </v-row>
      <div class="d-flex flex-row mt-4">
        <v-checkbox
          v-model="data.annotatedFramesOnly"
          label="Use annotated frames only"
          density="compact"
          hint="Train only on frames with groundtruth and ignore frames without annotations"
          persistent-hint
          class="py-0 my-0"
        />
      </div>
      <div class="d-flex flex-row mt-2">
        <v-checkbox
          v-model="data.fineTuneTraining"
          label="Fine Tuning"
          hint="Fine tune an existing model"
        />
        <v-spacer />
        <v-select
          v-if="data.fineTuneTraining"
          v-model="data.selectedFineTune"
          :items="modelNames"
          label="Fine Tune Model"
        />
      </div>
    </div>
    <div>
      <v-card-title class="text-headline-large px-0">
        Available for training
      </v-card-title>
      <v-card-text class="px-0">
        These datasets meet the requirements for the chosen training configuration.
      </v-card-text>
      <DatasetPicker
        :items="available.items.value"
        :selected-ids="stagedIds"
        :headers="available.headers"
        no-data-text="No data meets criteria for chosen configuration"
        @add="stageIds([$event])"
        @add-many="stageIds"
        @remove="unstageIds([$event])"
        @remove-many="unstageIds"
      >
        <template #row-actions="{ item }">
          <v-btn
            icon
            size="x-small"
            color="info"
            variant="text"
            title="Open in the viewer"
            @click="$router.push({ name: 'viewer', params: { id: item.id } })"
          >
            <v-icon size="small">
              mdi-eye
            </v-icon>
          </v-btn>
        </template>
      </DatasetPicker>
    </div>

    <div class="mb-4 selected-datasets">
      <v-card-title class="text-headline-large px-0">
        Selected datasets ({{ staged.items.value.length }})
      </v-card-title>
      <v-data-table
        v-bind="{ headers: staged.headers, items: staged.items.value }"
        hide-default-footer
        density="compact"
        :hide-default-header="staged.items.value.length === 0"
        no-data-text="Add datasets from the list above."
      >
        <template #[`item.trainingSplit`]="{ item }">
          <TrainingSplitChip
            v-if="item.trainingSplit"
            :key="item.id"
            :split="item.trainingSplit"
            x-small
          />
          <span
            v-else
            :key="`${item.id}-unlabeled`"
            class="text-grey text-body-small"
          >
            unlabeled
          </span>
        </template>
        <template #[`item.action`]="{ item }">
          <v-btn
            :key="item.name"
            color="error"
            size="x-small"
            @click="toggleStaged(item)"
          >
            <v-icon>mdi-minus</v-icon>
          </v-btn>
        </template>
      </v-data-table>
      <div
        v-if="splitSummary.labeled"
        class="text-body-small text-grey mt-2"
      >
        Split: {{ splitSummary.text }}. Unlabeled datasets train; validation datasets
        are held out to monitor training; test datasets are scored once training finishes.
      </div>
      <v-alert
        v-if="staged.items.value.length > 0 && !splitSummary.trainable"
        density="compact"
        variant="outlined"
        type="warning"
        class="mt-2"
      >
        Every selected dataset is labeled validation or test; label at least one
        as Train or clear its split.
      </v-alert>
      <div class="d-flex flex-row mt-4">
        <v-spacer />
        <v-btn
          :disabled="!isReadyToTrain"
          color="primary"
          @click="runTrainingOnFolder"
        >
          Train on ({{ staged.items.value.length }}) Datasets
        </v-btn>
      </div>
    </div>

    <div v-if="resumable.items.value.length">
      <v-card-title class="text-headline-large px-0">
        Interrupted training runs
      </v-card-title>
      <v-card-text class="px-0">
        These runs did not finish, but their intermediate files are still on disk.
        Resuming continues from the last saved training state.
      </v-card-text>
      <v-data-table
        density="compact"
        v-bind="{ headers: resumable.headers, items: resumable.items.value }"
        hide-default-footer
      >
        <template #[`item.config`]="{ item }">
          {{ simplifyTrainingName(item.config || '') }}
        </template>
        <template #[`item.resume`]="{ item }">
          <v-btn
            color="primary"
            size="x-small"
            @click="resumeJob(item.job)"
          >
            <v-icon size="small">
              mdi-play
            </v-icon>
          </v-btn>
        </template>
        <template #[`item.discard`]="{ item }">
          <v-btn
            color="error"
            size="x-small"
            @click="discardJob(item.job)"
          >
            <v-icon size="small">
              mdi-trash-can
            </v-icon>
          </v-btn>
        </template>
      </v-data-table>
    </div>
  </div>
</template>
