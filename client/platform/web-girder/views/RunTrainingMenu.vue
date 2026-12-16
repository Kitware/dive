<script lang="ts">
import {
  defineComponent, computed, PropType, ref, onBeforeMount, watch, mergeProps,
} from 'vue';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';

import { useApi, TrainingConfigs } from 'dive-common/apispec';
import JobLaunchDialog from 'dive-common/components/JobLaunchDialog.vue';
import ImportButton from 'dive-common/components/ImportButton.vue';
import { summarizeTrainingSplits } from 'dive-common/trainingSplit';
import {
  DEFAULT_TRAINING_CAMERAS, TRAINING_CAMERA_OPTIONS, TrainingCameras,
} from 'dive-common/trainingCameras';
import { useRequest } from 'dive-common/use';
import { simplifyTrainingName, isValidEmail } from 'dive-common/constants';
import { useBrand } from 'platform/web-girder/store/useBrand';
import { useConfig } from 'platform/web-girder/store/useConfig';

export default defineComponent({
  name: 'RunTrainingMenu',

  components: { JobLaunchDialog, ImportButton },

  props: {
    selectedDatasetIds: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    /** Training split per selected dataset, aligned with selectedDatasetIds. */
    datasetSplits: {
      type: Array as PropType<(string | null)[]>,
      default: () => [],
    },
    /** A selected dataset is stereo or multicamera, so ask which cameras to use. */
    includesMultiCamDataset: {
      type: Boolean,
      default: false,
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
    const { brandData } = useBrand();
    const { getTrainingConfigurations, runTraining } = useApi();
    const { jobsDisabled, jobsDisabledMessage, maxTrainingHours } = useConfig();

    const trainingConfigurations = ref<TrainingConfigs | null>(null);
    const selectedTrainingConfig = ref<string | null>(null);
    const annotatedFramesOnly = ref<boolean>(false);
    const monitorEmail = ref<string | null>('');
    const emailRules = [
      (val: string | null) => (!val || isValidEmail(val) || 'Enter a valid email address'),
    ];
    const monitorEmailValid = computed(() => (
      !monitorEmail.value || isValidEmail(monitorEmail.value)
    ));
    const timeLimitHours = ref<string | null>('');
    // Empty is allowed: a server with a maximum then applies the maximum.
    function timeLimitError(val: string | null): string | null {
      if (!val) {
        return null;
      }
      if (!(Number(val) > 0) || !Number.isFinite(Number(val))) {
        return 'Enter a number of hours';
      }
      if (maxTrainingHours.value !== null && Number(val) > maxTrainingHours.value) {
        return `This server allows at most ${maxTrainingHours.value} hours`;
      }
      return null;
    }
    const timeLimitRules = [(val: string | null) => timeLimitError(val) || true];
    const timeLimitValid = computed(() => timeLimitError(timeLimitHours.value) === null);
    const timeLimitLabel = computed(() => (maxTrainingHours.value === null
      ? 'Time limit in hours (optional)'
      : `Time limit in hours (max ${maxTrainingHours.value})`));
    const timeLimitHint = computed(() => (maxTrainingHours.value === null
      ? 'Training stops after this long and keeps the best model so far'
      : `Counted from when training starts, not time in the queue. Training stops after this long and keeps the best model so far; ${maxTrainingHours.value} hours if left empty`));
    const fineTuning = ref<boolean>(false);
    const selectedFineTune = ref<string>('');
    const trainingCameras = ref<TrainingCameras>(DEFAULT_TRAINING_CAMERAS);
    const {
      request: _runTrainingRequest,
      reset: dismissJobDialog,
      state: jobState,
    } = useRequest();

    const successMessage = computed(() => `Started training on ${props.selectedDatasetIds.length} dataset(s)`);
    const splitSummary = computed(() => summarizeTrainingSplits(props.datasetSplits));

    const fineTuneModelList = computed(() => {
      const modelList: {text: string, type: 'user' | 'system', name: string}[] = [];
      if (trainingConfigurations.value?.models) {
        Object.entries(trainingConfigurations.value.models)
          .forEach(([, value]) => {
            modelList.push({
              text: `${value.name} - ${value.folderId ? 'User' : 'System'} Model`,
              type: value.folderId ? 'user' : 'system',
              name: value.name,
            });
          });
      }
      modelList.sort((a, b) => b.type.localeCompare(a.type));
      return modelList;
    });
    const selectedFineTuneObject = computed(() => {
      if (selectedFineTune.value !== '' && trainingConfigurations.value?.models) {
        return Object.values(trainingConfigurations.value.models)
          .find((model) => model.name === selectedFineTune.value);
      }
      return undefined;
    });
    onBeforeMount(async () => {
      const resp = await getTrainingConfigurations();
      // Normalize incomplete API payloads (e.g. empty/partial jobs settings).
      trainingConfigurations.value = {
        training: {
          configs: resp?.training?.configs ?? [],
          default: resp?.training?.default ?? '',
        },
        models: resp?.models ?? {},
      };
      selectedTrainingConfig.value = trainingConfigurations.value.training.default || null;
    });

    const trainingDisabled = computed(() => (
      props.selectedDatasetIds.length === 0 || jobsDisabled.value
    ));
    const trainingTooltip = computed(() => (
      jobsDisabled.value
        ? (jobsDisabledMessage.value || 'Jobs are temporarily disabled')
        : 'Train a detector model on this data'
    ));
    const trainingOutputName = ref<string | null>(null);
    const menuOpen = ref(false);
    const labelText = ref<string>('');
    const labelFile = ref<File>();

    async function runTrainingOnFolder() {
      const outputPipelineName = trainingOutputName.value;
      if (trainingDisabled.value || !outputPipelineName || jobsDisabled.value
        || !monitorEmailValid.value || !timeLimitValid.value) {
        return;
      }
      await _runTrainingRequest(() => {
        if (!trainingConfigurations.value || !selectedTrainingConfig.value) {
          throw new Error('Training configurations not found.');
        }
        return runTraining(
          props.selectedDatasetIds,
          outputPipelineName,
          selectedTrainingConfig.value,
          annotatedFramesOnly.value,
          labelText.value || undefined,
          selectedFineTuneObject.value,
          (monitorEmail.value || '').trim() || undefined,
          Number(timeLimitHours.value) || undefined,
          props.includesMultiCamDataset ? trainingCameras.value : undefined,
        );
      });
      menuOpen.value = false;
      trainingOutputName.value = null;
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

    const clearLabelText = () => {
      labelText.value = '';
    };

    return {
      mergeProps,
      mdAndDown,
      brandData,
      trainingConfigurations,
      selectedTrainingConfig,
      monitorEmail,
      emailRules,
      monitorEmailValid,
      annotatedFramesOnly,
      timeLimitHours,
      timeLimitRules,
      timeLimitLabel,
      timeLimitHint,
      timeLimitValid,
      maxTrainingHours,
      trainingOutputName,
      menuOpen,
      trainingDisabled,
      trainingTooltip,
      jobsDisabled,
      jobState,
      successMessage,
      splitSummary,
      dismissJobDialog,
      runTrainingOnFolder,
      labelFile,
      clearLabelText,
      simplifyTrainingName,
      // Fine-Tuning
      fineTuning,
      fineTuneModelList,
      selectedFineTune,
      // Stereo and multicamera datasets
      trainingCameras,
      trainingCameraOptions: TRAINING_CAMERA_OPTIONS,
    };
  },
});
</script>

<template>
  <div>
    <v-menu
      v-model="menuOpen"
      max-width="500"
      v-bind="menuOptions"
      :close-on-content-click="false"
      :disabled="jobsDisabled"
    >
      <template #activator="{ props: menuProps }">
        <v-tooltip
          location="bottom"
          :open-delay="250"
          :disabled="menuOptions.offsetX && !jobsDisabled"
        >
          <template #activator="{ props: tooltipProps }">
            <!-- Wrapper keeps tooltip working when the button is disabled -->
            <span
              class="d-inline-block"
              style="width: 100%"
              v-bind="tooltipProps"
            >
              <v-btn
                v-bind="mergeProps(buttonOptions, jobsDisabled ? {} : menuProps)"
                :disabled="trainingDisabled || buttonOptions.disabled"
              >
                <v-icon>
                  mdi-brain
                </v-icon>
                <span
                  v-show="!mdAndDown || buttonOptions.block"
                  class="pl-1"
                >
                  Run Training
                </span>
                <v-spacer />
                <v-icon>mdi-chevron-right</v-icon>
              </v-btn>
            </span>
          </template>
          <span>{{ trainingTooltip }}</span>
        </v-tooltip>
      </template>

      <template #default>
        <v-card
          v-if="trainingConfigurations"
          border
          class="training-menu"
        >
          <v-card-title class="pb-1">
            Run Training
          </v-card-title>

          <v-card-text>
            <p>
              Specify the name of the resulting pipeline
              and configuration file to use for training.
              Check the
              <a href="https://kitware.github.io/dive/Pipeline-Documentation/#training">
                documentation
              </a>
              for more information about these options.
            </p>
            <v-alert
              v-if="brandData.trainingMessage"
              density="compact"
              color="warning"
              variant="outlined"
            >
              {{ brandData.trainingMessage }}
            </v-alert>

            <v-text-field
              v-model="trainingOutputName"
              variant="outlined"
              density="default"
              class="my-4"
              label="New Model Name"
              hint="Choose a name for the newly trained model"
              persistent-hint
            />
            <v-select
              v-if="(trainingConfigurations.training.configs || []).length > 0"
              v-model="selectedTrainingConfig"
              variant="outlined"
              density="default"
              class="my-4"
              label="Configuration File"
              :items="trainingConfigurations.training.configs || []"
              item-title="name"
              item-value="name"
              :hint="selectedTrainingConfig ?? undefined"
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
                      <v-list-item-title>{{ simplifyTrainingName(item.name || String(item)) }}</v-list-item-title>
                    </v-list-item>
                  </template>
                  <span>{{ item.description }}</span>
                </v-tooltip>
              </template>
              <template #selection="{ item }">
                {{ simplifyTrainingName(item.name || String(item)) }}
              </template>
            </v-select>
            <v-row density="compact">
              <v-col cols="12" sm="6">
                <v-file-input
                  v-model="labelFile"
                  icon="mdi-folder-open"
                  label="Labels .txt, .csv, or .json (optional)"
                  hint="Combine or rename output classes using a labels .txt, .csv, or .json file"
                  variant="outlined"
                  density="compact"
                  persistent-hint
                  clearable
                  @click:clear="clearLabelText"
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="monitorEmail"
                  :rules="emailRules"
                  prepend-icon="mdi-email-outline"
                  variant="outlined"
                  density="compact"
                  clearable
                  label="Email progress reports to (optional)"
                  hint="Sends training progress, error and completion reports; requires mail to be configured on the training worker"
                  persistent-hint
                />
              </v-col>
              <v-col cols="12" sm="6">
                <v-text-field
                  v-model="timeLimitHours"
                  :rules="timeLimitRules"
                  type="number"
                  min="0"
                  :max="maxTrainingHours === null ? undefined : maxTrainingHours"
                  step="any"
                  prepend-icon="mdi-timer-outline"
                  variant="outlined"
                  density="compact"
                  clearable
                  :label="timeLimitLabel"
                  :hint="timeLimitHint"
                  persistent-hint
                />
              </v-col>
              <v-col
                v-if="includesMultiCamDataset"
                cols="12"
                sm="6"
              >
                <v-select
                  v-model="trainingCameras"
                  variant="outlined"
                  density="compact"
                  label="Stereo / Multicamera Datasets"
                  :items="trainingCameraOptions"
                  item-title="text"
                  hint="Train across every camera, or only the left or right camera, of each stereo or multicamera dataset"
                  persistent-hint
                />
              </v-col>
            </v-row>
            <v-checkbox
              v-model="annotatedFramesOnly"
              label="Use annotated frames only"
              hint="Train only on frames with groundtruth and ignore frames without annotations"
              persistent-hint
              class="pt-0"
            />
            <v-checkbox
              v-model="fineTuning"
              label="Fine Tune Model"
              hint="Fine Tune an existing model"
              persistent-hint
              class="pt-0"
            />
            <v-select
              v-if="fineTuning"
              v-model="selectedFineTune"
              variant="outlined"
              density="default"
              class="my-4"
              label="Fine Tune Model"
              :items="fineTuneModelList"
              item-value="name"
              item-title="text"
              hint="Model to Fine Tune"
              persistent-hint
            />
            <div
              v-if="splitSummary.labeled"
              class="text-body-small text-grey mt-2"
            >
              Split: {{ splitSummary.text }}. Unlabeled datasets train; validation datasets
              are held out to monitor training; test datasets are scored once training finishes.
            </div>
            <v-alert
              v-if="selectedDatasetIds.length > 0 && !splitSummary.trainable"
              density="compact"
              variant="outlined"
              type="warning"
              class="mt-2"
            >
              Every selected dataset is labeled validation or test; label at least one
              as Train or clear its split.
            </v-alert>
            <v-btn
              variant="flat"
              block
              color="primary"
              class="mt-4"
              :disabled="!trainingOutputName || !selectedTrainingConfig || !monitorEmailValid || !timeLimitValid
                || !splitSummary.trainable"
              @click="runTrainingOnFolder"
            >
              Train on {{ selectedDatasetIds.length }} dataset(s)
            </v-btn>
          </v-card-text>
        </v-card>
      </template>
    </v-menu>
    <JobLaunchDialog
      :value="jobState.count > 0"
      :loading="jobState.loading"
      :error="jobState.error ?? undefined"
      :message="successMessage"
      @close="dismissJobDialog"
    />
  </div>
</template>

<style lang="css" scoped>
.training-menu {
  max-height: 90vh;
  overflow-y: auto;
}

/* Vuetify 2 alerts were 16px, not the card text's 14px. */
.training-menu .v-alert {
  font-size: 1rem;
}
</style>
