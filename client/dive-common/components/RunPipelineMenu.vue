<script lang="ts">
import {
  computed,
  defineComponent,
  PropType,
  ref,
  Ref,
  onBeforeMount,
  onMounted,
  onBeforeUnmount,
  reactive,
  watch, mergeProps,
} from 'vue';
import { usePendingSaveCount } from 'vue-media-annotator/provides';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';
import {
  Pipelines,
  Pipe,
  useApi,
  SubType,
  DatasetType,
  NewDatasetJobConfig,
} from 'dive-common/apispec';
import JobLaunchDialog from 'dive-common/components/JobLaunchDialog.vue';
import SingleCameraAssociationDialog from 'dive-common/singleCamera/AssociationDialog.vue';
import {
  associationUnavailableReason, singleCameraContext, SingleCameraMode,
} from 'dive-common/singleCamera';
import { isStereoInteractiveModeEnabled } from 'dive-common/store/settings';
import JobConfigFilterTranscodeDialog from 'dive-common/components/JobConfigFilterTranscodeDialog.vue';
import RunPipelineToast from 'dive-common/components/RunPipelineToast.vue';
import {
  stereoPipelineMarker,
  multiCamPipelineMarkers,
  LargeImageType,
} from 'dive-common/constants';
import { parentDatasetId } from 'dive-common/compositeDatasetId';
import {
  filterPipelinesForDatasets,
  groupPipesByOwner,
  searchPipes,
} from 'dive-common/pipelineMenuFilters';
import {
  pipelineDisabledForMissingCalibration,
} from 'dive-common/pipelineCalibration';
import { pipelineCreatesNewDataset } from 'dive-common/pipelineCreatesDataset';
import { pipelineHasParams, pipelineRequiresParams } from 'dive-common/pipelineParams';
import { pipelineDisplayName } from 'dive-common/pipelineNames';
import pipelineRequiresInput from 'dive-common/pipelineRequiresInput';
import pipelineTypeDisplay from 'dive-common/pipelineTypeDisplay';
import { useRequest } from 'dive-common/use';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import PipelineParamsDialog from 'dive-common/components/PipelineParamsDialog.vue';
import PipelineCameraAssignDialog, {
  PipelineCameraAssignRequest, PipelineCameraAssignResult,
} from 'dive-common/components/PipelineCameraAssignDialog.vue';
import { orderedMultiCamCameraNames } from 'dive-common/multicamDisplay';
import {
  CameraRole, defaultDialogCameraOrder, fittedRegistrationPairs, pipelineCameraSlots,
} from 'dive-common/pipelineCameraOrder';
import PipelineCalibrationWarningIcon from 'dive-common/components/PipelineCalibrationWarningIcon.vue';

type MenuState = 'idle' | 'configuring';

/* Roughly the row count at which the submenu starts scrolling. */
const PIPE_SEARCH_THRESHOLD = 12;

export default defineComponent({
  name: 'RunPipelineMenu',

  components: {
    JobLaunchDialog,
    SingleCameraAssociationDialog,
    JobConfigFilterTranscodeDialog,
    PipelineParamsDialog,
    PipelineCameraAssignDialog,
    RunPipelineToast,
    PipelineCalibrationWarningIcon,
  },

  props: {
    /**
     * Persist the viewer's annotations before a run reads them. Pass it only
     * inside a viewer, which also provides the pending save count.
     */
    beforeRun: {
      type: Function as PropType<() => Promise<void>>,
      default: undefined,
    },
    selectedDatasetIds: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    buttonOptions: {
      type: Object,
      default: () => ({}),
    },
    menuOptions: {
      type: Object,
      default: () => ({}),
    },
    /* Disable pipelines for large-image type */
    typeList: {
      type: Array as PropType<DatasetType[]>,
      default: () => ([]),
    },
    /* Which pipelines to show based on dataset subtypes */
    subTypeList: {
      type: Array as PropType<SubType[]>,
      default: () => ([]),
    },
    /* Which pipelines to show based on how many cameras they accept */
    cameraNumbers: {
      type: Array as PropType<number[]>,
      default: () => ([1]),
    },
    runningPipelines: {
      type: Array as PropType<string[]>,
      default: () => ([]),
    },
    readOnlyMode: {
      type: Boolean,
      default: false,
    },
    /* When true, gray out the Run button and show jobsDisabledMessage as tooltip */
    jobsDisabled: {
      type: Boolean,
      default: false,
    },
    jobsDisabledMessage: {
      type: String,
      default: '',
    },
    /* Time filter range from the viewer - [startFrame, endFrame] or null */
    timeFilter: {
      type: Array as unknown as PropType<[number, number] | null>,
      default: null,
    },
    /** Case-insensitive substrings; matching categories/pipes are omitted from the menu. */
    excludePipelineTerms: {
      type: Array as PropType<string[]>,
      default: () => ([]),
    },
    /** Splits trained models into the user's own and those shared with them; empty on desktop. */
    currentUserId: {
      type: String,
      default: '',
    },
  },

  setup(props) {
    const { mdAndDown } = useDiveDisplay();
    const { prompt } = usePrompt();
    const pendingSaveCount = props.beforeRun ? usePendingSaveCount() : ref(0);
    const {
      runPipeline, getPipelineList, hasCalibrationFile, loadConfig, saveConfig, loadDetections,
    } = useApi();
    const unsortedPipelines = ref({} as Pipelines);
    const {
      request: _runPipelineRequest,
      reset: dismissLaunchDialog,
      state: jobState,
    } = useRequest();

    const menuState: Ref<MenuState> = ref('idle');
    const configuring = computed(() => menuState.value === 'configuring');
    const selectedPipeline: Ref<Pipe | null> = ref(null);
    const associationCamera = ref('');
    const associationUnavailable = ref('');
    let resolveAssociation: (mode: SingleCameraMode | null) => void = () => {};
    function answerAssociation(mode: SingleCameraMode | null) {
      associationCamera.value = '';
      associationUnavailable.value = '';
      resolveAssociation(mode);
    }
    function askAssociation(camera: string, unavailableReason: string) {
      return new Promise<SingleCameraMode | null>((resolve) => {
        resolveAssociation = resolve;
        associationUnavailable.value = unavailableReason;
        associationCamera.value = camera;
      });
    }
    const selectedPipelineName = computed(() => (selectedPipeline.value ? selectedPipeline.value.name : ''));
    function cancelConfig() {
      menuState.value = 'idle';
    }
    const showParamsDialog = ref(false);
    const pipelineParams = ref<Record<string, string>>({});

    function openDiveParamsDialog(pipeline: Pipe) {
      selectedPipeline.value = pipeline;
      const defaults: Record<string, string> = {};
      pipeline?.metadata?.diveParams?.forEach((param) => {
        defaults[param.key] = param.default;
      });
      pipelineParams.value = defaults;
      showParamsDialog.value = true;
    }

    async function confirmPipelineExecution(updatedParams: Record<string, string>) {
      const kwiverParamsById: Record<string, Record<string, string>> = {};

      let datasetIds = props.selectedDatasetIds;
      const pipe = selectedPipeline.value;
      if (pipe) {
        if (multiCamPipelineMarkers.includes(pipe.type)
          || stereoPipelineMarker === pipe.type) {
          datasetIds = props.selectedDatasetIds.map((item) => parentDatasetId(item));
        }
      }

      datasetIds.forEach((id) => {
        kwiverParamsById[id] = updatedParams;
      });
      showParamsDialog.value = false;
      await _runPipelineOnSelectedItemInner(pipe!, undefined, undefined, kwiverParamsById);
    }

    const includesLargeImage = computed(() => props.typeList.includes(LargeImageType));

    const successMessage = computed(() => (
      `Started ${selectedPipeline.value ? pipelineDisplayName(selectedPipeline.value) : ''} on ${props.selectedDatasetIds.length} dataset(s).`));

    onBeforeMount(async () => {
      unsortedPipelines.value = await getPipelineList();
    });

    const calibrationAvailableByDatasetId = ref<Record<string, boolean>>({});
    /** The datasets whose calibration status is looked up: one entry per parent. */
    const calibrationParentIds = computed(
      () => [...new Set(props.selectedDatasetIds.map((id) => parentDatasetId(id)))],
    );

    async function refreshCalibrationStatus() {
      if (!hasCalibrationFile || calibrationParentIds.value.length === 0) {
        calibrationAvailableByDatasetId.value = {};
        return;
      }
      const entries = await Promise.all(
        calibrationParentIds.value.map(async (datasetId) => {
          const available = await hasCalibrationFile(datasetId);
          return [datasetId, available] as const;
        }),
      );
      calibrationAvailableByDatasetId.value = Object.fromEntries(entries);
    }

    // Watch the ids themselves, not the array: a parent that binds an inline
    // `[datasetId]` hands over a new array on every re-render, and each lookup
    // costs a folder read plus a per-item existence check.
    watch(() => calibrationParentIds.value.join(','), () => {
      refreshCalibrationStatus();
    }, { immediate: true });

    let removeCalibrationAssignedListener: (() => void) | null = null;

    // Listen for calibration assignment from backend (desktop only)
    onMounted(() => {
      if (typeof window !== 'undefined' && window.diveDesktop) {
        removeCalibrationAssignedListener = window.diveDesktop.on('calibration-assigned', () => {
          // Refresh calibration status when a pipeline assigns a calibration to a dataset
          refreshCalibrationStatus();
        });
      }
    });

    onBeforeUnmount(() => {
      if (removeCalibrationAssignedListener) {
        removeCalibrationAssignedListener();
        removeCalibrationAssignedListener = null;
      }
    });

    function isPipelineDisabledForCalibration(pipeline: Pipe) {
      return pipelineDisabledForMissingCalibration(
        pipeline,
        calibrationAvailableByDatasetId.value,
        props.selectedDatasetIds.map((id) => parentDatasetId(id)),
      );
    }

    function pipelineTooltipDisabled(pipeline: Pipe) {
      return !pipeline?.metadata?.description;
    }

    const pipelines = computed(() => filterPipelinesForDatasets(
      unsortedPipelines.value,
      props.subTypeList,
      props.cameraNumbers,
      props.typeList,
      props.excludePipelineTerms,
    ));

    /* Icon slots are reserved per category so the columns line up across rows. */
    function categoryPipes(pipeType: string) {
      return pipelines.value?.[pipeType]?.pipes ?? [];
    }

    const pipeSearch = reactive<Record<string, string>>({});

    function categorySearchable(pipeType: string) {
      return categoryPipes(pipeType).length > PIPE_SEARCH_THRESHOLD;
    }

    function visiblePipes(pipeType: string) {
      if (!categorySearchable(pipeType)) {
        return categoryPipes(pipeType);
      }
      return searchPipes(categoryPipes(pipeType), pipeSearch[pipeType] ?? '');
    }

    function onCategoryMenuToggle(pipeType: string, open: boolean) {
      if (!open) {
        pipeSearch[pipeType] = '';
      }
    }

    function pipeGroups(pipeType: string) {
      return groupPipesByOwner(visiblePipes(pipeType), props.currentUserId);
    }

    function categoryHasParams(pipeType: string) {
      return categoryPipes(pipeType).some(pipelineHasParams);
    }

    function categoryHasCalibrationWarning(pipeType: string) {
      return categoryPipes(pipeType).some(isPipelineDisabledForCalibration);
    }

    const pipelinesNotRunnable = computed(() => (
      props.selectedDatasetIds.length < 1
      || pipelines.value === null
      || props.jobsDisabled
    ));

    const pipelinesCurrentlyRunning = computed(
      () => props.selectedDatasetIds.reduce((acc, item) => acc || props.runningPipelines.includes(item), false),
    );

    const runPipelineTooltip = computed(() => {
      if (props.jobsDisabled) {
        return props.jobsDisabledMessage || 'Jobs are temporarily disabled';
      }
      if (pipelinesCurrentlyRunning.value) {
        return 'Pipeline is Currently running';
      }
      return 'Run CV algorithm pipelines on this data';
    });

    const singlePipelineValue = computed(() => {
      if (props.selectedDatasetIds.length === 1) {
        return props.runningPipelines.includes(props.selectedDatasetIds[0]);
      }
      return false;
    });

    // --- Multicam camera assignment -------------------------------------
    // Before a 2-cam/3-cam run the user sees which dataset camera DIVE
    // proposes for each pipeline input (by camera role, else by name) and
    // confirms or corrects it. Nothing about the placement is inferred at
    // run time behind their back.
    const cameraAssignRequest = ref<PipelineCameraAssignRequest | null>(null);
    let cameraAssignResolve: ((result: PipelineCameraAssignResult | null) => void) | null = null;

    function askCameraAssignment(request: PipelineCameraAssignRequest) {
      return new Promise<PipelineCameraAssignResult | null>((resolve) => {
        cameraAssignResolve = resolve;
        cameraAssignRequest.value = request;
      });
    }
    function settleCameraAssignment(result: PipelineCameraAssignResult | null) {
      cameraAssignRequest.value = null;
      const resolve = cameraAssignResolve;
      cameraAssignResolve = null;
      resolve?.(result);
    }

    /**
     * Confirmed input1..N camera order per dataset, or null when the user
     * cancelled. Persists confirmed roles onto the dataset when asked so the
     * next run (and other pipelines) prefill correctly.
     */
    async function confirmCameraOrders(
      pipeline: Pipe,
      datasetIds: string[],
    ): Promise<Record<string, string[]> | null> {
      const orders: Record<string, string[]> = {};
      // eslint-disable-next-line no-restricted-syntax
      for (const id of datasetIds) {
        // eslint-disable-next-line no-await-in-loop
        const config = await loadConfig(id);
        const cameras = orderedMultiCamCameraNames(config.multiCamMedia);
        if (!cameras.length) {
          throw new Error(`${config.name} is not a multi-camera dataset`);
        }
        const slots = pipelineCameraSlots(pipeline.metadata?.cameraOrder, cameras.length);
        if (slots.length !== cameras.length) {
          throw new Error(`${pipelineDisplayName(pipeline)} expects ${slots.length} cameras but ${config.name} has ${cameras.length} (${cameras.join(', ')})`);
        }
        const roles: Record<string, CameraRole> = config.cameraRoles ?? {};
        // eslint-disable-next-line no-await-in-loop
        const result = await askCameraAssignment({
          datasetName: config.name,
          pipelineName: pipelineDisplayName(pipeline),
          slots,
          cameras,
          proposed: defaultDialogCameraOrder(slots, cameras, roles),
          roles,
          registrationWarps: pipeline.metadata?.registrationWarps ?? [],
          fittedPairs: fittedRegistrationPairs(config.cameraHomographies),
        });
        if (!result) {
          return null;
        }
        orders[id] = result.order;
        if (result.roles) {
          const merged = { ...roles, ...result.roles };
          if (JSON.stringify(merged) !== JSON.stringify(roles)) {
            // eslint-disable-next-line no-await-in-loop
            await saveConfig(id, { cameraRoles: merged });
          }
        }
      }
      return orders;
    }

    /**
     * Pipelines that read annotations use the saved copy, so offer to save
     * pending edits first. Resolves false when the run should not go ahead.
     */
    async function confirmPendingSave(pipeline: Pipe): Promise<boolean> {
      if (!props.beforeRun || pendingSaveCount.value === 0 || !pipelineRequiresInput(pipeline)) {
        return true;
      }
      const confirmed = await prompt({
        title: 'Save changes before running?',
        text: [
          `${pipelineDisplayName(pipeline)} uses the saved annotations as input.`,
          'Save your unsaved changes to include them in the run.',
        ],
        confirm: true,
        positiveButton: 'Save and run',
        negativeButton: 'Cancel',
      });
      if (!confirmed) return false;
      try {
        await props.beforeRun();
      } catch {
        // The viewer reports its own save errors.
        return false;
      }
      return true;
    }

    async function _runPipelineOnSelectedItemInner(
      pipeline: Pipe,
      outputDatasetNameById?: Record<string, string>,
      outputParentFolderId?: string,
      kwiverParamsById?: Record<string, Record<string, string>>,
    ) {
      if (props.selectedDatasetIds.length === 0) {
        throw new Error('No selected datasets to run on');
      }
      if (!await confirmPendingSave(pipeline)) return;
      let datasetIds = props.selectedDatasetIds;
      const singleCameraModes: Record<string, SingleCameraMode> = {};
      if (!pipelineCreatesNewDataset(pipeline)
        && !multiCamPipelineMarkers.includes(pipeline.type)
        && stereoPipelineMarker !== pipeline.type) {
        datasetIds = [...datasetIds];
        try {
          if (props.cameraNumbers.some((count) => count > 1)) await props.beforeRun?.();
          const parents = new Set<string>();
          for (let i = 0; i < datasetIds.length; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            const context = await singleCameraContext({ loadConfig, loadDetections }, datasetIds[i]);
            if (context) {
              if (parents.has(context.parentId)) {
                throw new Error('Select only one camera per dataset for a single-camera pipeline run.');
              }
              parents.add(context.parentId);
              datasetIds[i] = context.datasetId;
              let mode: SingleCameraMode | null = 'separate';
              if (context.hasOtherTracks) {
                // eslint-disable-next-line no-await-in-loop
                const calibration = context.stereo && !!await hasCalibrationFile?.(context.parentId);
                const unavailable = associationUnavailableReason(
                  context.stereo,
                  calibration,
                  isStereoInteractiveModeEnabled(),
                ) || '';
                // eslint-disable-next-line no-await-in-loop
                mode = await askAssociation(context.datasetId, unavailable);
                if (!mode) return;
              }
              singleCameraModes[context.datasetId] = mode;
            }
          }
        } catch (error) {
          await prompt({ title: 'Cannot run pipeline', text: (error as Error).message });
          return;
        }
      }
      if (multiCamPipelineMarkers.includes(pipeline.type)
      || stereoPipelineMarker === pipeline.type) {
        datasetIds = props.selectedDatasetIds.map((item) => parentDatasetId(item));
      }
      let cameraOrderById: Record<string, string[]> = {};
      if (multiCamPipelineMarkers.includes(pipeline.type)) {
        const confirmed = await confirmCameraOrders(pipeline, datasetIds);
        if (!confirmed) {
          return;
        }
        cameraOrderById = confirmed;
      }
      selectedPipeline.value = pipeline;
      const frameRange = props.timeFilter;
      await _runPipelineRequest(() => Promise.all(
        datasetIds.map((id) => runPipeline(id, pipeline, {
          runtimeParams: frameRange ? { frameRange } : undefined,
          outputDatasetName: outputDatasetNameById?.[id],
          outputParentFolderId,
          kwiverParams: kwiverParamsById?.[id],
          cameraOrder: cameraOrderById[id],
          singleCameraMode: singleCameraModes[id],
        })),
      ));
    }

    async function runPipelineOnSelectedItem(pipeline: Pipe) {
      if (isPipelineDisabledForCalibration(pipeline)) {
        return;
      }
      // Only required params block the run; optional ones already hold the
      // .pipe file's own values, and stay reachable from the gear.
      if (pipelineRequiresParams(pipeline)) {
        openDiveParamsDialog(pipeline);
        return;
      }
      if (!pipelineCreatesNewDataset(pipeline)) {
        _runPipelineOnSelectedItemInner(pipeline);
      } else {
        // If a pipeline creates datasets, open the configuration dialog
        // to allow users to name that dataset
        // This is relevant for filter and transcode pipeline types
        // (including multicam filter_*_N-cam pipes categorized as 2-cam/3-cam)
        selectedPipeline.value = pipeline;
        menuState.value = 'configuring'; // force the dialog open
      }
    }

    /**
     * Handle a user confirming additional configuration for filter
     * or transcode pipelines, which create new datasets.
     */
    async function exitPipelineConfig(config: NewDatasetJobConfig) {
      menuState.value = 'idle'; // close the dialog
      if (selectedPipeline.value) {
        let nameByDatasetId = config.names;
        // Multicam/stereo pipes run against the parent dataset id; remap names
        // keyed by camera composite ids so the chosen name is applied.
        if (multiCamPipelineMarkers.includes(selectedPipeline.value.type)
          || stereoPipelineMarker === selectedPipeline.value.type) {
          nameByDatasetId = {};
          Object.entries(config.names).forEach(([id, name]) => {
            nameByDatasetId[parentDatasetId(id)] = name;
          });
        }
        _runPipelineOnSelectedItemInner(
          selectedPipeline.value,
          nameByDatasetId,
          config.parentFolderId,
        );
      }
      selectedPipeline.value = null; // reset selected pipeline state
    }

    return {
      mergeProps,
      mdAndDown,
      associationCamera,
      associationUnavailable,
      answerAssociation,
      jobState,
      pipelines,
      pipelinesNotRunnable,
      includesLargeImage,
      successMessage,
      dismissLaunchDialog,
      pipelineDisplayName,
      pipeTypeDisplay: pipelineTypeDisplay,
      runPipelineOnSelectedItem,
      pipelinesCurrentlyRunning,
      runPipelineTooltip,
      singlePipelineValue,
      selectedPipeline,
      selectedPipelineName,
      configuring,
      cancelConfig,
      menuState,
      exitPipelineConfig,
      pipelineParams,
      showParamsDialog,
      confirmPipelineExecution,
      isPipelineDisabledForCalibration,
      pipelineTooltipDisabled,
      openDiveParamsDialog,
      pipelineHasParams,
      categoryHasParams,
      categoryHasCalibrationWarning,
      pipeSearch,
      categorySearchable,
      visiblePipes,
      onCategoryMenuToggle,
      pipeGroups,
      cameraAssignRequest,
      settleCameraAssignment,
    };
  },
});
</script>

<template>
  <div>
    <SingleCameraAssociationDialog
      :camera="associationCamera"
      :unavailable-reason="associationUnavailable"
      @answer="answerAssociation"
    />
    <v-menu
      max-width="230"
      max-height="none"
      content-class="pipeline-menu-content"
      v-bind="menuOptions"
      :close-on-content-click="false"
      :disabled="jobsDisabled"
    >
      <template #activator="{ props: menuProps }">
        <v-tooltip
          location="bottom"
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
                data-testid="topbar-run-pipeline-btn"
                v-bind="mergeProps(buttonOptions, jobsDisabled ? {} : menuProps)"
                :disabled="pipelinesNotRunnable || buttonOptions.disabled"
                :color="pipelinesCurrentlyRunning ? 'warning' : buttonOptions.color"
              >
                <v-icon> mdi-pipe </v-icon>
                <span
                  v-show="!mdAndDown || buttonOptions.block"
                  class="pl-1"
                >
                  Run pipeline
                </span>
                <v-spacer />
                <v-icon v-if="menuOptions.right">
                  mdi-chevron-right
                </v-icon>
              </v-btn>
            </span>
          </template>
          <span>{{ runPipelineTooltip }}</span>
        </v-tooltip>
      </template>

      <v-card v-if="pipelinesCurrentlyRunning" data-testid="topbar-run-pipeline-menu-running">
        <v-card-title> Pipeline Running </v-card-title>
        <v-card-text>
          Data cannot be edited while a pipeline is queued.
          Pipelines produce output that will replace the existing annotations.
          You can check the status of your job or cancel it
        </v-card-text>
        <v-row class="pb-1">
          <!-- Viewer Loaded with single Job Running -->
          <v-btn
            v-if="singlePipelineValue && singlePipelineValue !== true"
            size="large"
            variant="flat"
            :href="singlePipelineValue"
            target="_blank"
            color="info"
            class="ma-auto"
          >
            View Running Job
          </v-btn>
          <!-- Desktop Job Running or Home/DataBrowser View -->
          <v-btn
            v-else
            size="large"
            variant="flat"
            to="/jobs"
            color="info"
            class="ma-auto"
          >
            View Running Job
          </v-btn>
        </v-row>
      </v-card>
      <v-card v-else-if="readOnlyMode" data-testid="topbar-run-pipeline-menu-readonly">
        <v-card-title> Read only Mode</v-card-title>
        <v-card-text>
          This Dataset is in ReadOnly Mode.  You cannot run pipelines on this dataset.
        </v-card-text>
      </v-card>
      <v-card v-else-if="includesLargeImage" data-testid="topbar-run-pipeline-menu-large-image">
        <v-card-title> Large Image</v-card-title>
        <v-card-text>
          Pipelines are not supported yet for Large Images.
        </v-card-text>
      </v-card>
      <v-card
        v-else-if="pipelines"
        data-testid="topbar-run-pipeline-menu"
        border
      >
        <v-card-title class="pb-2">
          VIAME Pipelines
        </v-card-title>

        <v-card-text class="pb-0">
          Choose a pipeline type. Check the
          <a
            href="https://kitware.github.io/dive/Pipeline-Documentation/"
            target="_blank"
          >docs</a>
          for more information about these options.
          <v-row class="px-3 pipeline-categories-row">
            <v-col
              v-for="(pipeType, categoryIndex) in Object.keys(pipelines)"
              :key="pipeType"
              cols="12"
              :class="{ 'pipeline-category-col--last': categoryIndex === Object.keys(pipelines).length - 1 }"
            >
              <v-menu
                :key="pipeType"
                location="end"
                max-height="none"
                content-class="pipeline-menu-content"
                @update:model-value="onCategoryMenuToggle(pipeType, $event)"
              >
                <template #activator="{ props }">
                  <v-btn
                    :data-testid="'topbar-run-pipeline-category-' + categoryIndex"
                    variant="flat"
                    block
                    v-bind="props"
                  >
                    {{ pipeTypeDisplay(pipeType) }}
                    <v-icon
                      end
                      color="accent"
                      class="ml-2"
                    >
                      mdi-menu-right
                    </v-icon>
                  </v-btn>
                </template>

                <v-list
                  :data-testid="'topbar-run-pipeline-submenu-' + categoryIndex"
                  density="compact"
                  border
                  class="pipeline-submenu-list"
                >
                  <div
                    v-if="categorySearchable(pipeType)"
                    class="pipeline-search"
                    @click.stop
                  >
                    <v-text-field
                      v-model="pipeSearch[pipeType]"
                      :data-testid="'topbar-run-pipeline-search-' + categoryIndex"
                      placeholder="Search name or description"
                      prepend-inner-icon="mdi-magnify"
                      density="compact"
                      variant="outlined"
                      single-line
                      hide-details
                      clearable
                      autofocus
                    />
                  </div>
                  <v-list-item
                    v-if="categorySearchable(pipeType) && !visiblePipes(pipeType).length"
                    disabled
                  >
                    <v-list-item-title class="font-weight-regular">
                      No matching pipelines
                    </v-list-item-title>
                  </v-list-item>
                  <template
                    v-for="group in pipeGroups(pipeType)"
                    :key="group.key"
                  >
                    <v-list-subheader
                      v-if="group.title && group.pipes.length"
                      class="pipeline-group-header"
                      :data-testid="`topbar-run-pipeline-group-${group.key}`"
                    >
                      <v-icon
                        size="small"
                        class="mr-2"
                      >
                        {{ group.key === 'mine' ? 'mdi-account' : 'mdi-account-multiple' }}
                      </v-icon>
                      {{ group.title }}
                      <span class="pipeline-group-count">{{ group.pipes.length }}</span>
                    </v-list-subheader>
                    <v-tooltip
                      v-for="pipeline in group.pipes"
                      :key="`${pipeline.folderId ?? ''}-${pipeline.name}-${pipeline.pipe}`"
                      location="left"
                      :open-delay="250"
                      :disabled="pipelineTooltipDisabled(pipeline)"
                      max-width="400"
                      content-class="pipeline-description-tooltip"
                    >
                      <template #activator="{ props }">
                        <v-list-item
                          v-bind="props"
                          :class="{ 'pipeline-item--unavailable': isPipelineDisabledForCalibration(pipeline) }"
                          @click="runPipelineOnSelectedItem(pipeline)"
                        >
                          <v-list-item-title class="font-weight-regular pipeline-item-title">
                            <span class="pipeline-item-name">{{ pipelineDisplayName(pipeline) }}</span>
                            <span
                              v-if="group.key === 'shared'"
                              class="pipeline-item-owner"
                            >{{ pipeline.ownerLogin }}</span>
                            <span class="pipeline-item-actions">
                              <span
                                v-if="categoryHasCalibrationWarning(pipeType)"
                                class="pipeline-item-action"
                              >
                                <PipelineCalibrationWarningIcon
                                  v-if="isPipelineDisabledForCalibration(pipeline)"
                                />
                              </span>
                              <span
                                v-if="categoryHasParams(pipeType)"
                                class="pipeline-item-action"
                              >
                                <!-- The gear is its own hit target: clicking it
                                  configures, clicking anywhere else on the entry
                                  runs with the pipeline's own defaults. -->
                                <v-btn
                                  v-if="pipelineHasParams(pipeline)"
                                  icon
                                  size="small"
                                  class="pipeline-params-button"
                                  :aria-label="`Configure ${pipelineDisplayName(pipeline)}`"
                                  @click.stop="openDiveParamsDialog(pipeline)"
                                >
                                  <v-icon>mdi-cog-outline</v-icon>
                                </v-btn>
                              </span>
                            </span>
                          </v-list-item-title>
                        </v-list-item>
                      </template>
                      <RunPipelineToast :pipeline="pipeline" />
                    </v-tooltip>
                  </template>
                </v-list>
              </v-menu>
            </v-col>
          </v-row>
        </v-card-text>
      </v-card>
    </v-menu>
    <JobLaunchDialog
      :value="jobState.count > 0"
      :loading="jobState.loading"
      :error="jobState.error ?? undefined"
      :message="successMessage"
      @close="dismissLaunchDialog"
    />
    <JobConfigFilterTranscodeDialog
      :value="menuState === 'configuring'"
      :pipeline-name="selectedPipelineName"
      :selected-dataset-ids="selectedDatasetIds"
      @cancel="cancelConfig"
      @submit="exitPipelineConfig"
    />
    <PipelineParamsDialog
      v-model="showParamsDialog"
      :pipeline="selectedPipeline"
      :params="pipelineParams"
      @confirm="confirmPipelineExecution"
    />
    <PipelineCameraAssignDialog
      :value="cameraAssignRequest !== null"
      :request="cameraAssignRequest"
      @cancel="settleCameraAssignment(null)"
      @confirm="settleCameraAssignment($event)"
    />
  </div>
</template>

<style>
/* Vuetify sets overflow-y: auto on the overlay content; scroll only on the list */
.pipeline-menu-content.v-overlay__content {
  overflow-y: visible;
  overflow-x: visible;
  contain: none;
  max-height: none !important;
}

.pipeline-submenu-list {
  max-height: 60vh;
  overflow-y: auto;
  overflow-x: hidden;
  /* Otherwise the scrollbar is carved out of the width the menu already sized
     itself to, and the widest rows overflow by that much. */
  scrollbar-gutter: stable;
}

.pipeline-search {
  position: sticky;
  top: 0;
  z-index: 1;
  min-width: 280px;
  padding: 4px 8px 8px;
  background: rgb(var(--v-theme-surface));
}

.pipeline-item-title.v-list-item-title {
  display: flex;
  align-items: center;
}

/* Truncates rather than pushing the icons out of their columns. */
.pipeline-item-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Strong enough to read as a section break between the user's models and
   the shared ones; the default subheader is easy to miss. */
.pipeline-group-header.v-list-subheader {
  min-height: 32px;
  margin-top: 4px;
  padding-inline: 12px !important;
  background: rgba(var(--v-theme-primary), 0.12);
  border-left: 3px solid rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-surface));
  font-size: 0.75rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  opacity: 1;
}

.pipeline-group-header .v-list-subheader__text {
  display: flex;
  align-items: center;
  width: 100%;
}

.pipeline-group-count {
  margin-left: auto;
  padding: 0 8px;
  border-radius: 10px;
  background: rgba(var(--v-theme-primary), 0.24);
  font-weight: 600;
  letter-spacing: normal;
}

.pipeline-item-owner {
  flex: 0 1 auto;
  max-width: 40%;
  margin-left: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity));
}

.pipeline-item-actions {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  /* Keep the gear's hit area clear of the name, so a click meant for the name
     does not land on the button. */
  margin-left: 16px;
}

.pipeline-item-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
}

.pipeline-item-action + .pipeline-item-action {
  margin-left: 8px;
}

.pipeline-categories-row {
  margin-top: -2px;
}

.pipeline-category-col--last {
  padding-bottom: 12px;
  margin-bottom: 12px;
}

.pipeline-description-tooltip.v-overlay__content {
  background: #3a3a3a;
  color: #fff;
}

.pipeline-item--unavailable {
  opacity: 0.55;
  cursor: not-allowed;
  background: rgba(251, 140, 0, 0.08);
}
</style>
