<script lang="ts">
import {
  canMapPoint, pointUnchanged, applyMappedPoint, pointTargetState, detectionTransferJob, unmappedPoints,
} from 'dive-common/use/stereo/keypointTransfer';
import resegmentedLines from 'dive-common/use/stereo/resegmentedLines';
import { headTailFeatures, isHeadTailPoint } from 'vue-media-annotator/headTail';
import {
  computed, defineComponent, ref, watch, Ref, onMounted, onBeforeUnmount, nextTick,
} from 'vue';
import { ANNOTATION_SOURCE_QUERY } from 'dive-common/scoring/viewerNavigation';
import { parseViewerFocus } from 'dive-common/review/viewerNavigation';
import { useRoute, useRouter } from 'vue-router';
import Viewer, { StereoViewLinkParams } from 'dive-common/components/Viewer.vue';
import RunPipelineMenu from 'dive-common/components/RunPipelineMenu.vue';
import ImportAnnotations from 'dive-common//components/ImportAnnotations.vue';
import CalibrationMenu from 'dive-common/components/CalibrationMenu.vue';
import SidebarContext from 'dive-common/components/SidebarContext.vue';
import context from 'dive-common/store/context';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { SegmentationPredictRequest, SegmentationPolygon, TextQueryModelOptions } from 'dive-common/apispec';
import { clientSettings } from 'dive-common/store/settings';
import { resolveConfidenceThreshold } from 'dive-common/typeHierarchy';
import { isStereoscopicDatasetConfig } from 'dive-common/multicamDisplay';
import type {
  StereoAnnotationCompleteParams,
  StereoAnnotationResetParams,
  StereoSegmentationFinalizeParams,
  NewAnnotationGeometryParams,
} from 'dive-common/use/useModeManager';
import { HeadPointKey, TailPointKey, HeadTailLineKey } from 'dive-common/recipes/headtail';
import {
  createStereoLengthRendering,
  STEREO_LENGTH_ATTRIBUTE_NAME,
} from 'dive-common/utils/stereoLengthRendering';
import type { RectBounds } from 'vue-media-annotator/utils';
import type Track from 'vue-media-annotator/track';
import {
  segmentationPredict, segmentationStereoSegment, segmentationInitialize, segmentationIsReady,
  segmentationPolygonKeypoints,
  segmentationEnsureStarted,
  segmentationSam3Installed,
  loadConfig, saveConfig, textQuery, vlmDetect,
  runTextQueryPipeline, runVlmTextQueryPipeline,
  stereoEnable, stereoDisable, stereoSetFrame, stereoTransferLine, stereoTransferPoints,
  stereoMeasureLine, stereoAggregateLengths,
  onStereoDisparityReady, onStereoDisparityError, onStereoStopped,
  openLink,
  setScoringAnnotationPreviewFile,
} from 'platform/desktop/frontend/api';
import {
  componentsBounds, isSegmentationPolygonKey, segmentationComponents, segmentationPolygonFeatures,
} from 'dive-common/recipes/segmentationPolygons';
import { boundsEnclosing } from 'dive-common/use/autoPopulate';
import { StitchedSide, tagStitchedPath } from 'vue-media-annotator/stitchedStereo';
import { invoke as ipcInvoke, send as ipcSend } from 'platform/desktop/frontend/ipc';
import type { SegmentFrameFunc } from 'dive-common/use/segmentation/useSegmentInterpolated';
import populateAnnotation, { hasAutomaticLine } from '../autoPopulate';
import shouldTransferStereoSegmentation, { stereoTargetState } from '../stereoSegmentation';
import Export from './Export.vue';
import JobTab from './JobTab.vue';
import AnnotationOtherMenu from './AnnotationOtherMenu.vue';
import DatasetSourceInfo from './DatasetSourceInfo.vue';
import TextQueryContext from './TextQueryContext.vue';
import VideoSearchContext from './VideoSearchContext.vue';
import RevisionHistory from './RevisionHistory.vue';
import {
  createVideoSearch, provideVideoSearch, VideoSearchMediaInfo,
} from '../useVideoSearch';
import { createVlm, provideTextQuery, provideVlm } from '../useVlm';
import { datasets, rememberAnnotation } from '../store/dataset';
import { settings } from '../store/settings';
import { runningJobs } from '../store/jobs';
import { setCloseGuard } from '../store/closeGuard';

// Renderer-safe path helpers. Node's 'path' module is externalized in the
// renderer (contextIsolation), so npath.* is unavailable here.
function isAbsolutePath(p: string): boolean {
  return /^([A-Za-z]:[\\/]|[\\/])/.test(p);
}
function joinPath(base: string, file: string): string {
  if (!base) return file;
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base.replace(/[\\/]+$/, '')}${sep}${file}`;
}

// Desktop-only context panel: registered here (not in the shared context
// store) so the web build does not pick it up.
context.register({
  description: 'Image Query',
  component: VideoSearchContext,
});
context.register({
  description: 'Text Query',
  component: TextQueryContext,
});

context.register({
  description: 'Revision History',
  component: RevisionHistory,
});

// v2 `outlined` + `text` + `depressed` was a transparent button with a border.
const buttonOptions = {
  variant: 'outlined',
  color: 'grey-lighten-1',
  class: ['mx-1'],
};
const menuOptions = {
  location: 'bottom',
};
export default defineComponent({
  components: {
    Export,
    JobTab,
    AnnotationOtherMenu,
    DatasetSourceInfo,
    RunPipelineMenu,
    SidebarContext,
    Viewer,
    ImportAnnotations,
    CalibrationMenu,
    ...context.getComponents(),
  },

  async beforeRouteLeave(to, from, next) {
    if (await this.viewerRef.navigateAwayGuard()) {
      next();
    } else {
      next(false);
    }
  },

  // Switching straight from one dataset to another keeps this component mounted
  // and only changes the :id param, so beforeRouteLeave does not fire. Guard it
  // too: the id watcher in Viewer reloads by discarding, which would throw away
  // unsaved edits without asking.
  async beforeRouteUpdate(to, from, next) {
    if (await this.viewerRef.navigateAwayGuard()) {
      next();
    } else {
      next(false);
    }
  },

  props: {
    id: { // always the base ID
      type: String,
      required: true,
    },
  },
  setup(props) {
    const { prompt } = usePrompt();
    const route = useRoute();
    const router = useRouter();
    const viewerRef = ref();
    const subTypeList = computed(() => [datasets.value[props.id]?.subType || null]);
    const isStereoscopicDataset = computed(() => subTypeList.value[0] === 'stereo');
    const camNumbers = computed(() => [datasets.value[props.id]?.cameraNumber || 1]);
    const readonlyMode = computed(() => settings.value?.readonlyMode || false);
    const scoringPreviewFile = computed(() => {
      const file = route.query.scoringFile;
      return typeof file === 'string' && file ? file : '';
    });
    watch(scoringPreviewFile, (file) => {
      setScoringAnnotationPreviewFile(file || null);
      if (viewerRef.value) {
        viewerRef.value.reloadAnnotations();
      }
    }, { immediate: true });
    const annotationSourceLabel = computed(() => {
      const value = route.query[ANNOTATION_SOURCE_QUERY];
      return typeof value === 'string' ? value : '';
    });
    const annotationSourceReturnable = computed(() => !!annotationSourceLabel.value);
    /** Frame / track deep link from the review grid. */
    const viewerFocus = computed(() => parseViewerFocus(route.query));

    /** Past annotation revision being inspected (read-only), from the `revision` query. */
    const revisionNum = computed(() => {
      const value = route.query.revision;
      const parsed = typeof value === 'string' ? Number.parseInt(value, 10) : NaN;
      return Number.isNaN(parsed) ? undefined : parsed;
    });
    async function routeRevision(revision: number | undefined) {
      const query = { ...route.query };
      if (revision === undefined) {
        delete query.revision;
      } else {
        query.revision = revision.toString();
      }
      // The viewer reads its `revision` prop while loading, so let the route and
      // the prop settle before reloading.
      await router.replace({ name: 'viewer', params: { id: props.id }, query }).catch(() => undefined);
      await nextTick();
      viewerRef.value?.reloadAnnotations();
    }
    function returnToCurrentAnnotations() {
      router.replace({ name: 'viewer', params: { id: props.id } });
    }

    const selectedCamera = ref('');
    watch(runningJobs, async (_previous, current) => {
      // Check the current props.id so multicam files also trigger a reload
      const currentJob = current.find((item) => item.job.datasetIds.reduce((prev, datasetId) => (datasetId.includes(props.id) ? datasetId : prev), ''));
      if (currentJob && currentJob.job.jobType === 'pipeline') {
        if (currentJob.job.exitCode === 0) {
          const result = await prompt({
            title: 'Pipeline Finished',
            text: [`Pipeline: ${currentJob.job.title}`,
              'finished running successfully on the current dataset.  Click reload to load the annotations.  The current annotations will be replaced with the pipeline output.',
            ],
            confirm: true,
            positiveButton: 'Reload',
            negativeButton: 'Cancel',
          });
          if (result) {
            viewerRef.value.reloadAnnotations();
          }
        } else {
          await prompt({
            title: 'Pipeline Incomplete',
            text: [`Pipeline: ${currentJob.job.title}`,
              'either failed or was cancelled by the user',
            ],
          });
        }
      }
    });
    function changeCamera(cameraName: string) {
      selectedCamera.value = cameraName;
    }
    // When using multiCam some elements require a modified ID to be used
    const modifiedId = computed(() => {
      if (selectedCamera.value) {
        return `${props.id}/${selectedCamera.value}`;
      }
      return props.id;
    });
    // Held as a computed rather than an inline `[modifiedId]` in the template:
    // an inline array is a new value on every re-render, which makes the
    // pipeline menu re-look-up the dataset's calibration on every click.
    const pipelineDatasetIds = computed(() => [modifiedId.value]);
    const readOnlyMode = computed(() => settings.value?.readonlyMode || !!scoringPreviewFile.value
      || revisionNum.value !== undefined);
    const timeFilter: Ref<[number, number] | null> = ref(null);
    const textQueryAvailable = ref(false);
    const sam3Installed = ref(false);
    const vlm = createVlm((frameNum: number) => {
      const imagePath = segmentationGetImagePath?.(frameNum) || getImagePathForFrame(frameNum);
      return imagePath ? { imagePath, frameTime: segmentationGetFrameTime?.(frameNum) } : null;
    });
    provideVlm(vlm);

    async function refreshTextQueryAvailability() {
      const [sam3, models] = await Promise.all([
        segmentationSam3Installed().then((r) => r.installed).catch(() => false),
        vlm.refreshModels(),
      ]);
      sam3Installed.value = sam3;
      textQueryAvailable.value = sam3 || models.some((m) => m.installed);
      return textQueryAvailable.value;
    }

    async function loadTextQueryModels(): Promise<TextQueryModelOptions> {
      await refreshTextQueryAvailability();
      return {
        sam3: sam3Installed.value,
        vlm: {
          available: vlm.state.available,
          models: vlm.state.models,
          error: vlm.state.error || undefined,
        },
      };
    }

    // Keep button chrome current if the add-on is installed while this
    // viewer stays open (e.g. manual extract, or another desktop window).
    onMounted(() => {
      window.addEventListener('focus', refreshTextQueryAvailability);
    });
    onBeforeUnmount(() => {
      window.removeEventListener('focus', refreshTextQueryAvailability);
    });

    watch(() => settings.value?.viamePath, () => {
      refreshTextQueryAvailability();
    });

    watch(
      () => viewerRef.value?.trackFilters?.timeFilters?.value,
      (value) => {
        timeFilter.value = value ?? null;
      },
      { immediate: true },
    );

    const runningPipelines = computed(() => {
      const results: string[] = [];
      // Check if any running job contains the root props.id
      // for multicam this is why we use the reduce to check each id
      // Scoring only reads annotations, so it never locks the viewer.
      if (runningJobs.value.find(
        (item) => item.job.jobType !== 'scoring'
          && item.job.datasetIds.reduce((prev: boolean, current) => (current.includes(props.id) && prev), true),
      )) {
        results.push(props.id);
      }
      return results;
    });
    // Revisions are explained by Viewer itself; give the other locks a reason.
    const readOnlyReason = computed(() => {
      if (settings.value?.overrides?.readonlyMode) return 'forced by DIVE_READONLY_MODE';
      if (settings.value?.readonlyMode) return 'enabled in Settings';
      if (scoringPreviewFile.value) return 'previewing scoring results';
      if (runningPipelines.value.length > 0) return 'a pipeline is running';
      return '';
    });

    let loadFailed = false;
    async function handleLoadError(message: string, largeImage?: boolean) {
      if (loadFailed) {
        return;
      }
      loadFailed = true;
      if (largeImage) {
        await largeImageWarning();
      } else {
        await prompt({
          title: 'Error Loading Data',
          text: [message],
          positiveButton: 'Okay',
        });
      }
      router.push({ name: 'recent' });
    }

    async function largeImageWarning() {
      await prompt({
        title: 'Large Image Warning',
        text: ['The current Image Sequence dataset has a large resolution',
          'This may prevent the image from being shown on certain hardware/browsers',
        ],
        positiveButton: 'Okay',
      });
    }

    /**
     * Build a function that resolves frame numbers to image file paths from dataset metadata.
     */
    function buildImagePathGetter(meta: {
      originalBasePath: string;
      originalImageFiles: string[];
      type: string;
      originalVideoFile?: string;
      stitchedSide?: StitchedSide;
    }, forInteractiveService = false): (frameNum: number) => string {
      const {
        originalBasePath, originalImageFiles, type, originalVideoFile,
      } = meta;
      // VIAME's interactive services read only the tagged half of the frame.
      const side = forInteractiveService ? meta.stitchedSide : undefined;
      return (frameNum: number): string => {
        if (type === 'video') {
          return tagStitchedPath(joinPath(originalBasePath, originalVideoFile || ''), side);
        }
        if (originalImageFiles && originalImageFiles[frameNum]) {
          const imagePath = originalImageFiles[frameNum];
          if (isAbsolutePath(imagePath)) {
            return tagStitchedPath(imagePath, side);
          }
          return tagStitchedPath(joinPath(originalBasePath, imagePath), side);
        }
        return '';
      };
    }

    /**
     * Initialize segmentation recipe with platform-specific functions
     */
    async function initializeSegmentation() {
      await nextTick(); // Wait for Viewer to be mounted
      if (!viewerRef.value?.segmentationRecipe) {
        return;
      }

      try {
        // Load metadata to get image paths
        const meta = await loadConfig(props.id);

        let getImagePath: (frameNum: number) => string;
        let getFrameTime: ((frameNum: number) => number | undefined) | undefined;

        if (meta.multiCamMedia) {
          // Multicam: load per-camera metadata and build per-camera getters
          const { cameras } = meta.multiCamMedia;
          const cameraNames = Object.keys(cameras);
          let multiCamIsVideo = false;
          for (let i = 0; i < cameraNames.length; i += 1) {
            const cam = cameraNames[i];
            // eslint-disable-next-line no-await-in-loop
            const camMeta = await loadConfig(`${props.id}/${cam}`);
            stereoImagePathGetters.value[cam] = buildImagePathGetter(camMeta, true);
            if (camMeta.fps) stereoCameraFps.value[cam] = camMeta.fps;
            if (camMeta.type === 'video') multiCamIsVideo = true;
          }
          stereoDatasetFps = meta.fps || meta.originalFps || stereoDatasetFps;
          // Dynamic getter that reads selectedCamera at call time
          getImagePath = (frameNum: number): string => {
            const cam = viewerRef.value?.selectedCamera;
            if (cam && stereoImagePathGetters.value[cam]) {
              return stereoImagePathGetters.value[cam](frameNum);
            }
            return '';
          };
          // Video frame-time getter keyed on the selected camera's fps. Both
          // stereo cameras share one fps; fall back to dataset / any-camera fps.
          getFrameTime = multiCamIsVideo
            ? (frameNum: number): number | undefined => {
              const cam = viewerRef.value?.selectedCamera;
              const fps = (cam ? stereoCameraFps.value[cam] : undefined)
                || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
              return fps ? frameNum / fps : undefined;
            }
            : undefined;
        } else {
          // Single cam: use base metadata directly
          const singleGetter = buildImagePathGetter(meta, true);
          getImagePath = singleGetter;
          // Also cache for text query and video frame usage
          cachedMeta = {
            originalBasePath: meta.originalBasePath,
            originalImageFiles: meta.originalImageFiles,
            type: meta.type,
            originalVideoFile: meta.originalVideoFile,
            fps: meta.fps,
            originalFps: meta.originalFps,
          };
          getFrameTime = cachedMeta.type === 'video' && cachedMeta.fps
            ? (frameNum: number) => frameNum / (cachedMeta!.fps || 1)
            : undefined;
        }

        // Share the resolvers with text query (handles video + multicam).
        segmentationGetImagePath = getImagePath;
        segmentationGetFrameTime = getFrameTime;

        // Initialize the recipe
        // Desktop uses imagePath from the request, so we ignore the frameNum parameter
        viewerRef.value.segmentationRecipe.initialize({
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          predictFn: (request: SegmentationPredictRequest, _frameNum: number) => segmentationPredict(request),
          getImagePath,
          getFrameTime,
          // Initialize the segmentation service when the recipe is activated (user clicks Segment button)
          // Check if already ready to avoid showing loading indicator unnecessarily
          initializeServiceFn: async () => {
            const status = await segmentationIsReady();
            if (status.ready) {
              return;
            }
            const result = await segmentationInitialize();
            if (result.noSamInstalled) {
              await prompt({
                title: 'SAM Not Installed',
                text: [
                  'Neither the SAM2 nor SAM3 model pack appears to be installed.',
                  'Interactive segmentation will use the default GrabCut fallback, which may be less accurate.',
                  'See the VIAME Add-On wiki to download a SAM model pack.',
                ],
              });
            }
          },
        });
      } catch {
        // Segmentation initialization failed - recipe will not be available
      }
    }

    // Store metadata for text query image path resolution
    let cachedMeta: {
      originalBasePath: string;
      originalImageFiles: string[];
      type: string;
      originalVideoFile?: string;
      fps?: number;
      originalFps?: number;
    } | null = null;

    // Frame -> media-path / frame-time resolvers built by initializeSegmentation.
    // Shared with text query so it resolves video and multicam media the same way
    // segmentation does (selected-camera aware, video frame-time aware).
    let segmentationGetImagePath: ((frameNum: number) => string) | null = null;
    let segmentationGetFrameTime: ((frameNum: number) => number | undefined) | undefined;

    /**
     * Get image path for a given frame number
     */
    function getImagePathForFrame(frameNum: number): string {
      if (!cachedMeta) {
        return '';
      }
      const { originalBasePath, originalImageFiles, type } = cachedMeta;
      if (type === 'video') {
        // Video datasets require frame extraction - not yet supported
        return joinPath(originalBasePath, cachedMeta.originalVideoFile || '');
      }
      if (originalImageFiles && originalImageFiles[frameNum]) {
        const imagePath = originalImageFiles[frameNum];
        if (isAbsolutePath(imagePath)) {
          return imagePath;
        }
        return joinPath(originalBasePath, imagePath);
      }
      return '';
    }

    /**
     * Handle text query submission from Viewer
     */
    // Loading state for the single-frame (interactive) text query. The
    // all-frames path runs as a pipeline job with its own progress UI, so it
    // does not use this.
    const textQueryRunning = ref(false);

    async function handleTextQuerySubmit(params: {
      text: string;
      boxThreshold: number;
      frameNum: number;
      replaceExisting?: boolean;
      vlmModel?: string;
    }) {
      const {
        text, boxThreshold, frameNum, replaceExisting = false, vlmModel,
      } = params;

      const datasetId = props.id;
      const cameraStore = viewerRef.value?.cameraStore;
      const selectedCamera = viewerRef.value?.selectedCamera || 'singleCam';
      const trackStore = cameraStore?.camMap.value.get(selectedCamera)?.trackStore;
      if (!trackStore || !cameraStore) return;

      // Ensure metadata is loaded
      if (!cachedMeta) {
        try {
          const meta = await loadConfig(datasetId);
          if (props.id !== datasetId || viewerRef.value?.cameraStore !== cameraStore) return;
          cachedMeta = {
            originalBasePath: meta.originalBasePath,
            originalImageFiles: meta.originalImageFiles,
            type: meta.type,
            originalVideoFile: meta.originalVideoFile,
          };
        } catch {
          await prompt({
            title: 'Text Query Error',
            text: ['Failed to load dataset metadata for text query.'],
          });
          return;
        }
      }

      if ((viewerRef.value?.selectedCamera || 'singleCam') !== selectedCamera) return;
      // Prefer the segmentation resolvers (selected-camera + video aware); fall
      // back to the single-cam image-sequence getter if segmentation never
      // initialized.
      const imagePath = segmentationGetImagePath?.(frameNum) || getImagePathForFrame(frameNum);
      const frameTime = segmentationGetFrameTime?.(frameNum);
      if (!imagePath) {
        await prompt({
          title: 'Text Query Error',
          text: ['Could not determine image path for current frame.'],
        });
        return;
      }

      textQueryRunning.value = true;
      let resultDiscarded = false;
      try {
        const vlmInfo = vlm.state.models.find((m) => m.name === vlmModel);
        const response = vlmModel
          ? await vlmDetect({
            model: vlmModel,
            think: vlmInfo?.thinking ? false : undefined,
            imagePath,
            frameTime,
            text,
          })
          : await textQuery({
            imagePath,
            frameTime,
            text,
            boxThreshold,
            maxDetections: 10,
          });
        // Query finished; drop the loading bar before any result/error prompts.
        textQueryRunning.value = false;

        if (!response.success) {
          throw new Error(response.error || 'Text query failed');
        }

        const detections = response.detections || [];

        if (props.id !== datasetId || viewerRef.value?.cameraStore !== cameraStore
          || cameraStore.camMap.value.get(selectedCamera)?.trackStore !== trackStore) {
          resultDiscarded = true;
          return;
        }

        // When replacing, remove annotations already present on this frame
        // before adding the query results. Tracks that exist only on this
        // frame are removed entirely; tracks spanning other frames lose just
        // this frame's feature (and are removed if that empties them). Other
        // frames' annotations are left untouched.
        if (replaceExisting && cameraStore && trackStore) {
          const removeIds: number[] = [];
          trackStore.annotationMap.forEach((track: Track) => {
            if (frameNum < track.begin || frameNum > track.end) {
              return;
            }
            if (track.begin === frameNum && track.end === frameNum) {
              removeIds.push(track.id);
            } else {
              track.deleteFeature(frameNum);
              if (track.featureIndex.length === 0) {
                removeIds.push(track.id);
              }
            }
          });
          removeIds.forEach((id) => cameraStore.remove(id, selectedCamera));
        }

        if (detections.length === 0) {
          await prompt({
            title: 'Text Query Results',
            text: [`No objects matching "${text}" were found in the current frame.`],
          });
          return;
        }

        // Create tracks from detections
        if (cameraStore && trackStore) {
          detections.forEach((det) => {
            // Get a new unique track ID
            const newTrackId = cameraStore.getNewTrackId();

            // Create a new track with the detection label as its type
            const newTrack = trackStore.add(
              frameNum,
              det.label, // Use the detection label as the track type
              undefined, // No parent track
              newTrackId, // Use the new track ID
            );

            // add() seeds the confidence pair at 1.0; apply the detection's
            // actual confidence from the text-query model so it isn't shown
            // as 100%. (setType clamps >=1 to 1.0, which is the correct
            // behavior for a genuinely-1.0 score.)
            if (typeof det.score === 'number') {
              newTrack.setType(det.label, det.score);
            }

            // Calculate bounds from box [x1, y1, x2, y2]
            const [x1, y1, x2, y2] = det.box;
            const bounds = [x1, y1, x2, y2] as [number, number, number, number];

            // Create GeoJSON features array for polygon if available
            const geoJsonFeatures: GeoJSON.Feature[] = [];
            if (det.polygon && det.polygon.length >= 3) {
              // Ensure polygon is closed (first point = last point for GeoJSON)
              const closedPolygon = [...det.polygon];
              const first = closedPolygon[0];
              const last = closedPolygon[closedPolygon.length - 1];
              if (first[0] !== last[0] || first[1] !== last[1]) {
                closedPolygon.push([...first] as [number, number]);
              }

              const polygonFeature: GeoJSON.Feature = {
                type: 'Feature',
                geometry: {
                  type: 'Polygon',
                  coordinates: [closedPolygon],
                },
                properties: { key: '' },
              };
              geoJsonFeatures.push(polygonFeature);
            }

            // Set the feature with bounds and optional polygon
            newTrack.setFeature({
              frame: frameNum,
              flick: 0,
              keyframe: true,
              bounds,
              interpolate: false, // Single detection, no interpolation
            }, geoJsonFeatures.length > 0 ? geoJsonFeatures : undefined);
          });

          // Lower each returned type's threshold to its weakest result so every
          // track the query just created is visible.
          let lowered = false;
          const trackFilters = viewerRef.value?.trackFilters;
          if (trackFilters) {
            const filters = { ...trackFilters.confidenceFilters.value };
            detections.forEach((det) => {
              if (typeof det.score === 'number'
                && det.score < resolveConfidenceThreshold(filters, det.label)) {
                filters[det.label] = det.score;
                lowered = true;
              }
            });
            if (lowered) {
              trackFilters.setConfidenceFilters(filters);
              saveConfig(props.id, { confidenceFilters: filters });
            }
          }

          const resultText = [
            `Created ${detections.length} tracks for objects matching "${text}".`,
          ];
          if (lowered) {
            resultText.push(
              'Confidence thresholds for the matching types were lowered so these results are visible.',
            );
          }
          await prompt({
            title: 'Text Query Results',
            text: resultText,
          });
        }
      } catch (error) {
        textQueryRunning.value = false;
        await prompt({
          title: 'Text Query Error',
          text: [`Failed to execute text query: ${error}`],
        });
      } finally {
        textQueryRunning.value = false;
        // Exit edit/draw mode after text query completes (success or failure)
        if (!resultDiscarded && viewerRef.value?.handler) {
          viewerRef.value.handler.trackAbort();
        }
      }
    }

    /**
     * Video Search / IQR session (index-backed similarity queries).
     * Media info resolves lazily once metadata loads; multicam datasets are
     * not yet supported (media stays null and the panel reports unavailable).
     */
    const videoSearchMedia = ref<VideoSearchMediaInfo | null>(null);
    const videoSearch = createVideoSearch(props.id, () => videoSearchMedia.value);
    provideVideoSearch(videoSearch);

    // Initialize segmentation when component is mounted
    onMounted(async () => {
      initializeSegmentation();
      refreshTextQueryAvailability();
      try {
        const meta = await loadConfig(props.id);
        if (!meta.multiCamMedia) {
          videoSearchMedia.value = {
            type: meta.type,
            fps: meta.fps,
            getImagePath: buildImagePathGetter(meta),
          };
        }
      } catch {
        // Video search stays unavailable if metadata cannot load
      }
    });

    /**
     * Handle text query service initialization request
     * Called when user opens the text query dialog
     */
    async function handleTextQueryInit() {
      try {
        // Check if the service is already ready
        const modelOptions = await loadTextQueryModels();
        const status = await segmentationIsReady();
        if (status.ready) {
          viewerRef.value?.onTextQueryServiceReady(true, undefined, modelOptions);
          return;
        }

        // Start the service process only -- do NOT warm the point-segmentation
        // model. The text-query model loads lazily on the first query.
        await segmentationEnsureStarted();
        viewerRef.value?.onTextQueryServiceReady(true, undefined, modelOptions);
      } catch (error) {
        // Provide text-query specific error message instead of generic segmentation error
        const rawMessage = error instanceof Error ? error.message : '';
        const errorMessage = rawMessage.toLowerCase().includes('segmentation')
          ? 'Unable to load text query model. Please ensure the service is properly configured.'
          : (rawMessage || 'Text query model is not available. Please ensure the service is properly configured.');
        viewerRef.value?.onTextQueryServiceReady(false, errorMessage);
      }
    }

    /**
     * Handle text query on all frames - runs as a pipeline job
     */
    async function handleTextQueryAllFrames(params: {
      text: string;
      boxThreshold: number;
      replaceExisting?: boolean;
      vlmModel?: string;
      tracked?: boolean;
    }) {
      const {
        text, boxThreshold, replaceExisting = false, vlmModel, tracked,
      } = params;

      try {
        if (vlmModel) {
          await runVlmTextQueryPipeline(props.id, text, vlmModel, replaceExisting, tracked);
        } else {
          await runTextQueryPipeline(props.id, text, boxThreshold, replaceExisting, tracked);
        }
        await prompt({
          title: 'Text Query Pipeline Started',
          text: [
            `A pipeline job has been started to search for "${text}" in all frames.`,
            'You will be notified when the job completes.',
          ],
        });
      } catch (error) {
        await prompt({
          title: 'Text Query Pipeline Error',
          text: [`Failed to start text query pipeline: ${error}`],
        });
      }
    }

    provideTextQuery({
      sam3Installed,
      running: textQueryRunning,
      loadModels: loadTextQueryModels,
      runFrame: handleTextQuerySubmit,
      runAllFrames: handleTextQueryAllFrames,
    });

    /**
     * Interactive Stereo Service
     */
    const stereoLoadingDialog = ref(false);
    const stereoLoadingMessage = ref('Loading stereo model...');
    const stereoLoadingError = ref('');
    // Title shown while the loading dialog is in its error state. Lets the same
    // dialog surface both service-startup and per-transfer failures instead of
    // spawning a second popup.
    const stereoErrorTitle = ref('Stereo Service Error');
    // Alert severity for that error state. A per-transfer failure (no stereo
    // match found) is a common, recoverable event -- shown as a softer
    // 'warning' -- whereas a service-startup failure is a hard 'error' (red).
    const stereoErrorSeverity = ref<'error' | 'warning'>('error');
    const stereoEnabled = ref(false);
    // Transient notification reporting the latest computed stereo length
    const stereoLengthSnackbar = ref(false);
    /** Set while telling the user that a re-segmentation cleared a length. */
    const stereoLengthCleared = ref('');
    const stereoLengthWarning = ref('');
    const stereoLengthMessage = ref('');

    // Cache image path getters per camera for stereo frame setting
    const stereoImagePathGetters = ref({} as Record<string, (frameNum: number) => string>);
    // Per-camera FPS, used to convert a frame number to a frame time for video stereo.
    const stereoCameraFps = ref({} as Record<string, number>);

    function closeStereoLoadingDialog() {
      stereoLoadingDialog.value = false;
      stereoLoadingError.value = '';
    }

    // Calibration file path for stereo matching
    let stereoCalibrationFile: string | undefined;
    // Dataset-level FPS fallback for video frame-time computation, used when a
    // per-camera metadata entry has no fps (both stereo cameras share one fps).
    let stereoDatasetFps: number | undefined;

    /**
     * Populate stereoImagePathGetters (per-camera frame -> image path) from a
     * dataset's already-loaded multicam metadata. This part is not stereo
     * specific: both the stereo features and Auto Register resolve per-camera
     * image paths the same way. Callers gate on the dataset kind they support
     * (stereo requires a stereoscopic dataset; auto-register accepts any multicam)
     * before calling this. `meta.multiCamMedia` must already be truthy.
     */
    async function populateMultiCamImagePathGetters(
      meta: Awaited<ReturnType<typeof loadConfig>>,
    ): Promise<boolean> {
      // Extract calibration file path from multiCam metadata
      stereoCalibrationFile = meta.multiCam?.calibration || undefined;
      // Capture the dataset-level fps as a fallback for per-camera frame times.
      stereoDatasetFps = meta.fps || meta.originalFps || stereoDatasetFps;

      // Skip per-camera metadata loading if already populated (e.g. by initializeSegmentation)
      if (Object.keys(stereoImagePathGetters.value).length > 0) return true;

      if (!meta.multiCamMedia) return false;
      const { cameras } = meta.multiCamMedia;
      const cameraNames = Object.keys(cameras);

      for (let i = 0; i < cameraNames.length; i += 1) {
        const cam = cameraNames[i];
        const cameraId = `${props.id}/${cam}`;
        // eslint-disable-next-line no-await-in-loop
        const camMeta = await loadConfig(cameraId);
        stereoImagePathGetters.value[cam] = buildImagePathGetter(camMeta, true);
      }
      return true;
    }

    async function loadStereoMetadata(): Promise<boolean> {
      try {
        const meta = await loadConfig(props.id);
        // Plain multicam and single-camera datasets have no stereo pair: report
        // no stereo so the caller does not load the stereo service.
        if (!meta.multiCamMedia
          || !isStereoscopicDatasetConfig({ type: meta.type, subType: meta.subType ?? undefined })) return false;
        return await populateMultiCamImagePathGetters(meta);
      } catch (err) {
        console.error('[Stereo] Failed to load multicam metadata:', err);
        return false;
      }
    }

    // Track last stereo frame to avoid redundant set_frame calls
    let lastStereoFrame = -1;

    function getViewerFrame(): number | undefined {
      const viewer = viewerRef.value;
      if (!viewer?.progress?.loaded) return undefined;
      try {
        return viewer.aggregateController?.frame?.value;
      } catch {
        return undefined;
      }
    }

    // Push the stereo frame (left/right paths + frame time) to the backend and
    // wait for acceptance. Dense disparity may still be computing; the backend
    // defers correspondence and multi-point measurement requests until ready.
    // Updates lastStereoFrame on successful acceptance.
    async function ensureStereoFrame(frameNum: number | undefined): Promise<boolean> {
      if (frameNum === undefined || !stereoEnabled.value) return false;
      const cameras = Object.keys(stereoImagePathGetters.value);
      if (cameras.length < 2) return false;
      const leftPath = stereoImagePathGetters.value[cameras[0]]?.(frameNum) || '';
      const rightPath = stereoImagePathGetters.value[cameras[1]]?.(frameNum) || '';
      if (!leftPath || !rightPath) return false;
      const fps0 = stereoCameraFps.value[cameras[0]]
        || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
      const ft = fps0 ? frameNum / fps0 : undefined;
      try {
        const r = await stereoSetFrame({
          leftImagePath: leftPath, rightImagePath: rightPath, frameTime: ft,
        });
        if (r.success) lastStereoFrame = frameNum;
        return r.success;
      } catch (err) {
        console.warn('[Stereo] Failed to set frame:', err);
        return false;
      }
    }

    // The backend stereo service is needed whenever either stereo feature is on
    // (length-on-modify or cross-camera auto-compute). Track the combined state
    // so toggling one feature while the other is already on does not restart it.
    const stereoServiceWanted = () => isStereoscopicDataset.value && (
      clientSettings.stereoSettings.updateLengthsOnModify
      || clientSettings.stereoSettings.autoComputeOtherCamera
    );

    function disableStereoFeatureToggles() {
      clientSettings.stereoSettings.updateLengthsOnModify = false;
      clientSettings.stereoSettings.autoComputeOtherCamera = false;
    }

    // In-flight enable/disable promise. Stereo work requested while the
    // service is still starting (spawning the backend service on a fresh
    // launch can take a while) waits for it via stereoServiceReady instead of
    // being dropped -- e.g. a line drawn on both cameras right after launch
    // must still get its length computed once the service comes up.
    let stereoStatePromise: Promise<void> | null = null;
    // True once this dataset was determined to have no stereo pair, so the
    // per-annotation self-heal below doesn't re-load metadata on every draw
    // in single-camera datasets.
    let stereoDatasetUnavailable = false;
    // Set when auto-enable soft-falls back and writes matchMethod to match the
    // config that actually started, so the method watcher does not bounce it.
    let skipNextMatchMethodReload = false;

    // Enable or disable the backend stereo service to match the desired state.
    // Failures are always surfaced in the (persistent) dialog; userInitiated
    // additionally reverts the feature toggles, since the user just asked for
    // something that cannot work, whereas a load-time auto-enable failure
    // (e.g. an uncalibrated dataset) keeps the remembered toggles so a later
    // calibrated dataset still works.
    // allowFallback: when the preferred match method's add-on is missing,
    // soft-fall back to the next installed method (and update the setting) so
    // the default "Higher Quality" does not brick stereo on a stock VIAME.
    async function applyStereoServiceState(
      enabled: boolean,
      userInitiated: boolean,
      allowFallback = false,
    ) {
      if (enabled) {
        // Already running (e.g. a user toggle raced the load-time auto-enable):
        // nothing to do.
        if (stereoEnabled.value) return;
        stereoLoadingError.value = '';

        try {
          const hasStereo = await loadStereoMetadata();
          if (!hasStereo) {
            // Single-camera dataset: nothing to enable. Do NOT spin up the
            // stereo service. Leave the toggles untouched so the defaults still
            // apply when a stereo dataset is opened later. Remember the
            // determination so the per-annotation self-heal doesn't re-check.
            stereoDatasetUnavailable = true;
            stereoEnabled.value = false;
            stereoLoadingDialog.value = false;
            return;
          }
          // Show the (persistent, annotation-blocking) loading dialog while
          // the service starts -- including the load-time auto-enable, so
          // entering a sequence with a stereo feature on visibly blocks
          // annotation until measurements will actually work.
          stereoLoadingMessage.value = 'Loading stereo model...';
          stereoLoadingDialog.value = true;
          const result = await stereoEnable(
            undefined,
            stereoCalibrationFile,
            clientSettings.stereoSettings.matchMethod,
            allowFallback,
          );
          if (!result.success) {
            // launchFailed means the backend service couldn't even start (e.g.
            // missing python interpreter or a broken import). That is a real
            // error and must always be surfaced, even on the load-time
            // auto-enable, instead of degrading silently like a missing
            // calibration would.
            const err = new Error(result.error || 'Failed to enable stereo service');
            (err as Error & { launchFailed?: boolean }).launchFailed = result.launchFailed;
            throw err;
          }
          if (result.fellBack && result.matchMethod
            && result.matchMethod !== clientSettings.stereoSettings.matchMethod) {
            // Updating the setting must not re-enter the method watcher and
            // bounce the service we just started.
            skipNextMatchMethodReload = true;
            clientSettings.stereoSettings.matchMethod = result.matchMethod;
          }
          stereoEnabled.value = true;
          stereoLoadingDialog.value = false;

          // Kick off disparity computation for the current frame. A failure here
          // must NOT tear down the already-enabled service -- the line/point draw
          // handler re-sets the frame before transferring, so it self-recovers.
          await ensureStereoFrame(getViewerFrame());
        } catch (err) {
          stereoEnabled.value = false;
          console.error('[Stereo] Failed to enable interactive stereo:', err);
          const launchFailed = (err as Error & { launchFailed?: boolean }).launchFailed === true;
          if (userInitiated || launchFailed) {
            // The user explicitly enabled a feature, or the backend service
            // failed to launch (an infrastructure error): revert the toggles.
            disableStereoFeatureToggles();
          }
          // Always surface the failure -- a stereo feature is on, so lengths
          // and transfers will NOT work; silently degrading here made that
          // look like annotations simply weren't measuring. Load-time
          // failures (e.g. an uncalibrated dataset) keep the toggles so a
          // later calibrated dataset still works.
          stereoErrorTitle.value = 'Stereo Service Error';
          stereoErrorSeverity.value = 'error';
          stereoLoadingError.value = err instanceof Error ? err.message : String(err);
          stereoLoadingDialog.value = true;
        }
      } else {
        try {
          await stereoDisable();
        } catch {
          // Ignore errors on disable
        }
        stereoEnabled.value = false;
      }
    }

    function resetStereoStateForDatasetChange() {
      stereoDatasetUnavailable = false;
      stereoImagePathGetters.value = {};
      stereoCameraFps.value = {};
      lastStereoFrame = -1;
      stereoCalibrationFile = undefined;
      stereoDatasetFps = undefined;
      closeStereoLoadingDialog();
    }

    function requestStereoServiceState(
      enabled: boolean,
      userInitiated: boolean,
      allowFallback = false,
    ): Promise<void> {
      const p = applyStereoServiceState(enabled, userInitiated, allowFallback).finally(() => {
        if (stereoStatePromise === p) stereoStatePromise = null;
      });
      stereoStatePromise = p;
      return p;
    }

    watch(() => props.id, () => {
      resetStereoStateForDatasetChange();
      if (stereoEnabled.value) {
        requestStereoServiceState(false, false);
      }
    });

    watch(isStereoscopicDataset, (isStereo) => {
      if (!isStereo) {
        stereoDatasetUnavailable = true;
        if (stereoEnabled.value) {
          requestStereoServiceState(false, false);
        }
      } else {
        stereoDatasetUnavailable = false;
      }
    });

    // Wait out any in-flight enable/disable; returns whether the service is up.
    async function stereoServiceReady(): Promise<boolean> {
      // Self-heal: a stereo feature is wanted but no enable is running and
      // none succeeded (e.g. the load-time auto-enable never fired or failed
      // transiently) -- kick one off now, driven by the annotation that needs
      // it. This guarantees drawing a line always forces the stereo service
      // up rather than silently producing no measurement.
      if (!stereoEnabled.value && !stereoStatePromise
        && !stereoDatasetUnavailable && stereoServiceWanted()) {
        // Allow falling back off an unavailable default method so drawing a
        // line still measures when the Fast Foundation add-on is missing.
        requestStereoServiceState(true, false, true);
      }
      while (stereoStatePromise) {
        // eslint-disable-next-line no-await-in-loop
        await stereoStatePromise;
      }
      return stereoEnabled.value;
    }

    // Runtime toggle changes are always user-initiated. Soft-fall back when the
    // preferred method's add-on is missing: the user asked for lengths/transfer,
    // not specifically for Higher Quality. This watcher is NOT immediate: a
    // remembered setting must NOT auto-enable here, because this runs during
    // setup() -- before the dataset/viewer has loaded. Enabling then races the
    // not-yet-ready multicam metadata; on failure the load-time path degrades
    // silently with nothing to retry, so the service would stay off until the
    // toggle was flipped off and on again. The load-time auto-enable is
    // deferred to the viewer-ready watcher below instead.
    watch(stereoServiceWanted, (enabled) => requestStereoServiceState(enabled, true, true));

    // The method selects the backend's stereo config, so switching it reloads
    // the service. A failure (e.g. the add-on for the new method is not
    // installed) shows the persistent error dialog and leaves the setting as
    // chosen, so the message explains what to install or change.
    watch(() => clientSettings.stereoSettings.matchMethod, async () => {
      if (skipNextMatchMethodReload) {
        skipNextMatchMethodReload = false;
        return;
      }
      if (stereoDatasetUnavailable || !stereoServiceWanted()) return;
      await requestStereoServiceState(false, false);
      // Strict: the user picked this method; do not soft-fall back.
      await requestStereoServiceState(true, false, false);
    });

    watch(
      () => viewerRef.value?.progress?.loaded === true,
      (loaded) => {
        // Read-only scoring previews should not replace the last editing sequence.
        if (loaded && !scoringPreviewFile.value && revisionNum.value === undefined) {
          rememberAnnotation(props.id);
        }
      },
      { immediate: true },
    );

    // Load-time auto-enable of a remembered setting: run once the viewer has
    // actually finished loading the dataset (progress.loaded), so the metadata
    // and calibration the enable needs are available. One-shot -- stop after the
    // first load so later dataset reloads (which reset progress.loaded) do not
    // re-trigger it.
    const stopStereoAutoEnable = watch(
      () => viewerRef.value?.progress?.loaded === true,
      (loaded) => {
        if (!loaded) return;
        stopStereoAutoEnable();
        if (stereoServiceWanted() && !stereoEnabled.value) {
          requestStereoServiceState(true, false, true);
        }
      },
      { immediate: true },
    );

    // Watch frame changes to proactively compute disparity
    watch(() => getViewerFrame(), (frameNum) => {
      if (frameNum === undefined || frameNum === lastStereoFrame || !stereoEnabled.value) return;
      lastStereoFrame = frameNum;
      ensureStereoFrame(frameNum);
    });

    // Clean up stereo event listeners
    let cleanupDisparityReady: (() => void) | null = null;
    let cleanupDisparityError: (() => void) | null = null;
    let cleanupStereoStopped: (() => void) | null = null;

    onMounted(() => {
      cleanupDisparityReady = onStereoDisparityReady(() => {
        // Disparity is ready for current frame - no action needed, transfers will succeed
      });
      cleanupDisparityError = onStereoDisparityError((data) => {
        console.warn('[Stereo] Disparity error:', data);
      });
      // The service stopped underneath us (e.g. to load a new SAM add-on).
      // Clearing this lets stereoServiceReady bring it back for the next annotation.
      cleanupStereoStopped = onStereoStopped(() => {
        stereoEnabled.value = false;
        lastStereoFrame = -1;
      });
    });

    onBeforeUnmount(() => {
      if (cleanupDisparityReady) cleanupDisparityReady();
      if (cleanupDisparityError) cleanupDisparityError();
      if (cleanupStereoStopped) cleanupStereoStopped();
    });

    /**
     * Get or create a track on the target camera.
     * In multicam, a track drawn on one camera doesn't automatically exist on the other.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function getOrCreateStereoTrack(cameraStore: any, trackId: number, sourceCamera: string, targetCamera: string, frameNum: number) {
      return cameraStore.getPossibleTrack(trackId, targetCamera)
        ?? cameraStore.addLinkedTrack(trackId, targetCamera, frameNum, sourceCamera);
    }

    /**
     * Extract all vertices of a measurement LineString from a track's feature
     * at the given frame. Returns null if there is no such line.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function getStereoLineEndpoints(track: any, frameNum: number)
      : [number, number][] | null {
      if (!track) return null;
      const [feature] = track.getFeature(frameNum);
      if (!feature || !feature.geometry) return null;
      const lineFeat = feature.geometry.features.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (f: any) => f.geometry.type === 'LineString' && f.geometry.coordinates.length >= 2,
      );
      if (!lineFeat) return null;
      const c = lineFeat.geometry.coordinates as [number, number][];
      return c;
    }

    /**
     * Add a head/tail line (LineString + head/tail points) to a track's existing
     * feature at a frame. Preserves any existing geometry (e.g. a segmentation
     * polygon) and replaces any prior line/head/tail so re-running is idempotent.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function applyStereoLine(track: any, frameNum: number, line: [[number, number], [number, number]]) {
      if (!track) return;
      const [feature] = track.getFeature(frameNum);
      if (!feature || !feature.keyframe || !feature.geometry) return;
      // The service answers well after the click; a line the user has moved
      // in the meantime is theirs to keep.
      if (feature.attributes?.[STEREO_USER_LINE_ATTR] === true) return;
      const [p1, p2] = line;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const preserved = (feature.geometry.features || []).filter((f: any) => {
        if (f.geometry.type === 'LineString') return false;
        const key = f.properties?.key;
        return key !== HeadPointKey && key !== TailPointKey;
      });
      const lineGeometry: GeoJSON.Feature[] = [
        ...preserved,
        { type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: { key: HeadTailLineKey } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [p1[0], p1[1]] }, properties: { key: HeadPointKey } },
        { type: 'Feature', geometry: { type: 'Point', coordinates: [p2[0], p2[1]] }, properties: { key: TailPointKey } },
      ];
      track.setFeature({ frame: frameNum, keyframe: true }, lineGeometry);
    }

    const STEREO_MEASUREMENT_ATTRS = [
      'length', 'curved_length', 'straight_length', 'curvature_ratio', 'midpoint_x', 'midpoint_y', 'midpoint_z', 'midpoint_range', 'stereo_rms',
    ];

    // Per-feature marker: a human (not the stereo warp) authored this camera's
    // line at this frame. Once set, interactive stereo never overwrites that
    // side's geometry again — only the user can. Kept off the Attributes panel.
    const STEREO_USER_LINE_ATTR = 'stereo_user_line';
    const STEREO_LOADING_DIALOG_DELAY_MS = 300;
    // How the length was set: 'stereo' = auto-computed from the warped lines,
    // 'user_set' = locked by the user (auto-update leaves the length alone).
    const STEREO_LENGTH_METHOD_ATTR = 'length_method';

    interface SavedStereoCameraState {
      trackExisted: boolean;
      hadFeature: boolean;
      bounds?: RectBounds;
      interpolate?: boolean;
      geometryFeatures?: GeoJSON.Feature[];
      fishLength?: number;
      attributes?: Record<string, unknown>;
    }

    const preStereoSegmentationState = new Map<string, Record<string, SavedStereoCameraState>>();

    // In-flight auto-populate passes for freshly drawn shapes, so the stereo
    // transfer of the same shape can populate its mapped copy afterwards.
    /** Outcome of one auto-populate pass; the mask is reported even when only points were asked for. */
    type AutoPopulateOutcome = { status: 'applied' | 'changed' | 'failed' | 'skipped'; polygons: SegmentationPolygon[] };
    const pendingAutoPopulate = new Map<string, Promise<AutoPopulateOutcome>>();
    /** Head/tail lines auto-populate derived, so a later pass knows which ones are still its own. */
    const derivedLines = new Map<string, [number, number][]>();
    /** The other camera's masks as a transfer left them: still automatic while unchanged. */
    const carriedMasks = new Map<string, string>();
    /** Pairs where a re-segmentation moved one camera's existing line only. */
    const resegmented = resegmentedLines();
    const autoPopulateKey = (camera: string, trackId: number, frameNum: number) => `${camera}:${trackId}:${frameNum}`;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function captureStereoCameraState(track: any, frameNum: number): SavedStereoCameraState {
      if (!track) {
        return { trackExisted: false, hadFeature: false };
      }
      const [feature] = track.getFeature(frameNum);
      if (!feature || !feature.keyframe) {
        return { trackExisted: true, hadFeature: false };
      }
      return {
        trackExisted: true,
        hadFeature: true,
        bounds: feature.bounds ? [...feature.bounds] as RectBounds : undefined,
        interpolate: feature.interpolate,
        geometryFeatures: feature.geometry?.features
          ? JSON.parse(JSON.stringify(feature.geometry.features))
          : undefined,
        fishLength: feature.fishLength,
        attributes: feature.attributes
          ? JSON.parse(JSON.stringify(feature.attributes))
          : undefined,
      };
    }

    function savePreStereoSegmentationState(
      trackId: number,
      frameNum: number,
      sourceCamera: string,
      otherCamera: string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      cameraStore: any,
    ) {
      const key = `${trackId}:${frameNum}`;
      if (preStereoSegmentationState.has(key)) return;
      preStereoSegmentationState.set(key, {
        [sourceCamera]: captureStereoCameraState(
          cameraStore.getPossibleTrack(trackId, sourceCamera),
          frameNum,
        ),
        [otherCamera]: captureStereoCameraState(
          cameraStore.getPossibleTrack(trackId, otherCamera),
          frameNum,
        ),
      });
    }

    function restoreStereoCameraState(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      cameraStore: any,
      trackId: number,
      camera: string,
      frameNum: number,
      saved: SavedStereoCameraState,
    ) {
      if (!saved.trackExisted) {
        const track = cameraStore.getPossibleTrack(trackId, camera);
        if (track) {
          cameraStore.removeTracks(trackId, camera);
        }
        return;
      }
      const track = cameraStore.getPossibleTrack(trackId, camera);
      if (!track) return;
      if (!saved.hadFeature) {
        track.deleteFeature(frameNum);
        return;
      }
      track.deleteFeature(frameNum);
      track.setFeature({
        frame: frameNum,
        flick: 0,
        bounds: saved.bounds,
        keyframe: true,
        interpolate: saved.interpolate ?? false,
        fishLength: saved.fishLength,
        attributes: saved.attributes
          ? JSON.parse(JSON.stringify(saved.attributes))
          : undefined,
      }, saved.geometryFeatures || []);
    }

    function clearPreStereoSegmentationState() {
      preStereoSegmentationState.clear();
    }

    /**
     * Ensure the standard stereo measurement attributes are defined as numeric
     * detection attributes so they're visible in the Attributes panel.
     */
    function ensureMeasurementAttributes() {
      const viewer = viewerRef.value;
      if (!viewer || !viewer.handler || !viewer.handler.setAttribute) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const existing = (viewer.attributes || []) as any[];
      STEREO_MEASUREMENT_ATTRS.forEach((name) => {
        const existingAttr = existing.find((a) => a.name === name && a.belongs === 'detection');
        if (!existingAttr) {
          viewer.handler.setAttribute({
            data: {
              belongs: 'detection',
              datatype: 'number',
              name,
              key: `detection_${name}`,
              ...(name === STEREO_LENGTH_ATTRIBUTE_NAME
                ? { render: createStereoLengthRendering(name) }
                : {}),
            },
          });
        } else if (name === STEREO_LENGTH_ATTRIBUTE_NAME && !existingAttr.render) {
          viewer.handler.setAttribute({
            data: {
              ...existingAttr,
              render: createStereoLengthRendering(existingAttr.name),
            },
          });
        }
      });
      // How the length was set: lets the user lock a length to 'user_set' so the
      // stereo auto-update stops overwriting it.
      if (!existing.find((a) => a.name === STEREO_LENGTH_METHOD_ATTR && a.belongs === 'detection')) {
        viewer.handler.setAttribute({
          data: {
            belongs: 'detection',
            datatype: 'text',
            name: STEREO_LENGTH_METHOD_ATTR,
            key: `detection_${STEREO_LENGTH_METHOD_ATTR}`,
            values: ['stereo', 'user_set'],
          },
        });
      }
      // Track-level average length (mean of the per-frame lengths along the track).
      if (!existing.find((a) => a.name === 'avg_length' && a.belongs === 'track')) {
        viewer.handler.setAttribute({
          data: {
            belongs: 'track',
            datatype: 'number',
            name: 'avg_length',
            key: 'track_avg_length',
          },
        });
      }
    }

    /**
     * Recompute the average stereo length along a whole track and store it as
     * the track-level 'avg_length' attribute. The per-frame lengths are gathered
     * from the track (needs nothing but the track); the aggregation itself is
     * done in VIAME by viame::core::aggregate_lengths (the same helper the
     * pair_stereo_tracks pipeline uses), reached via the stereo service.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async function updateTrackAverageLength(track: any) {
      if (!track) return;
      const frames = track.featureIndex || [];
      const lengths: number[] = [];
      for (let i = 0; i < frames.length; i += 1) {
        const feature = track.features[frames[i]];
        const lengthAttr = feature?.attributes?.length;
        const fromAttr = lengthAttr !== undefined && lengthAttr !== null
          ? Number(lengthAttr)
          : NaN;
        const length = Number.isFinite(fromAttr) ? fromAttr : feature?.fishLength;
        if (feature && Number.isFinite(length)) {
          lengths.push(length);
        }
      }
      if (lengths.length === 0) return;

      const response = await stereoAggregateLengths({ lengths });
      if (response.success && Number.isFinite(response.avgLength)) {
        track.setAttribute('avg_length', Math.round((response.avgLength as number) * 100) / 100);
      }
    }

    /**
     * Recompute the track-level average length for both camera tracks of a
     * linked pair. Called once per measurement event (after per-frame lengths
     * have been written).
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async function updateStereoTrackAverages(cameraStore: any, trackId: number) {
      const cameras = Object.keys(stereoImagePathGetters.value);
      if (cameras.length < 2) return;
      const [leftCamera, rightCamera] = cameras;
      await updateTrackAverageLength(cameraStore.getPossibleTrack(trackId, leftCamera));
      await updateTrackAverageLength(cameraStore.getPossibleTrack(trackId, rightCamera));
    }

    /**
     * Store a full stereo measurement on a track feature. length is written to
     * the canonical fishLength (VIAME CSV length column) and to a 'length'
     * attribute; the remaining standard measurements (midpoint x/y/z, range,
     * RMS) are stored as detection attributes.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function applyStereoMeasurement(track: any, frameNum: number, measurement: any) {
      if (!track || !measurement) return;
      const round2 = (v: number) => Math.round(v * 100) / 100;
      const [feature] = track.getFeature(frameNum);
      // A length the user locked (length_method === 'user_set') is never
      // overwritten; the other measurements still track the shifting geometry.
      const lengthLocked = feature?.attributes?.[STEREO_LENGTH_METHOD_ATTR] === 'user_set';
      track.setFeatureAttribute(frameNum, 'measurement_stale', false);
      const { length } = measurement;
      if (!lengthLocked && length !== undefined && Number.isFinite(length)) {
        if (feature && feature.keyframe) {
          // Merge fishLength without disturbing existing geometry/bounds
          track.setFeature({ frame: frameNum, fishLength: round2(length) });
          track.setFeatureAttribute(frameNum, STEREO_LENGTH_METHOD_ATTR, 'stereo');
        }
      }
      STEREO_MEASUREMENT_ATTRS.forEach((name) => {
        if (name === 'length' && lengthLocked) return;
        const v = measurement[name];
        if (v !== undefined && Number.isFinite(v)) {
          track.setFeatureAttribute(frameNum, name, round2(v));
        }
      });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    function reportStereoMeasurement(measurement: any) {
      if (!measurement || !Number.isFinite(measurement.length)) return;
      const round2 = (v: number) => Math.round(v * 100) / 100;
      const parts = [`Stereo length: ${round2(measurement.length)}`];
      if (Number.isFinite(measurement.midpoint_range)) {
        parts.push(`range: ${round2(measurement.midpoint_range)}`);
      }
      stereoLengthMessage.value = parts.join('  •  ');
      stereoLengthWarning.value = typeof measurement.warning === 'string' ? measurement.warning : '';
      stereoLengthSnackbar.value = true;
      stereoLengthCleared.value = '';
    }

    /**
     * Triangulate and store the stereo measurement for one frame of a track that
     * has a line on both cameras. Returns null if either side lacks a line or
     * the geometry changed while waiting; service failures are reported.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async function measureStereoLineAtFrame(cameraStore: any, trackId: number, frameNum: number) {
      const cameras = Object.keys(stereoImagePathGetters.value);
      if (cameras.length < 2) return null;
      const [leftCamera, rightCamera] = cameras;
      const leftTrack = cameraStore.getPossibleTrack(trackId, leftCamera);
      const rightTrack = cameraStore.getPossibleTrack(trackId, rightCamera);
      const leftLine = getStereoLineEndpoints(leftTrack, frameNum);
      const rightLine = getStereoLineEndpoints(rightTrack, frameNum);
      if (!leftLine || !rightLine) return null;

      const fps = stereoCameraFps.value[leftCamera]
        || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
      const request = {
        leftLine,
        rightLine,
        leftImagePath: stereoImagePathGetters.value[leftCamera](frameNum),
        rightImagePath: stereoImagePathGetters.value[rightCamera](frameNum),
        frameTime: fps ? frameNum / fps : undefined,
      };
      // Multi-point lines refine on this frame's disparity when it is there
      // and measure from the drawn lines alone when it is not.
      if (leftLine.length > 2 || rightLine.length > 2) await ensureStereoFrame(frameNum);
      const response = await stereoMeasureLine(request);
      if (JSON.stringify(getStereoLineEndpoints(leftTrack, frameNum)) !== JSON.stringify(leftLine)
          || JSON.stringify(getStereoLineEndpoints(rightTrack, frameNum)) !== JSON.stringify(rightLine)) return null;
      if (response.success && response.measurement) {
        ensureMeasurementAttributes();
        applyStereoMeasurement(leftTrack, frameNum, response.measurement);
        applyStereoMeasurement(rightTrack, frameNum, response.measurement);
        return { ...response.measurement, warning: response.warning };
      }
      // A rejection for a frame the user has already left is expected, not an error.
      if (getViewerFrame() !== frameNum) return null;
      throw new Error(response.error || 'The stereo service could not measure these lines.');
    }

    /**
     * Recompute the stereo measurement for a line annotation that exists on both
     * cameras (e.g. after the user edited or drew one side) and update both tracks.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async function autoUpdateStereoLength(cameraStore: any, trackId: number, frameNum: number) {
      const measurement = await measureStereoLineAtFrame(cameraStore, trackId, frameNum);
      if (measurement) {
        reportStereoMeasurement(measurement);
        await updateStereoTrackAverages(cameraStore, trackId);
      }
    }

    /**
     * Refresh the stereo length after a human edit, reporting service failures
     * in the stereo dialog unless the caller owns it.
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async function refreshStereoLength(cameraStore: any, trackId: number, frameNum: number, quiet: boolean) {
      try {
        await autoUpdateStereoLength(cameraStore, trackId, frameNum);
      } catch (err) {
        console.warn('[Stereo] Measurement update failed:', err);
        if (quiet) return;
        stereoErrorTitle.value = 'Stereo Measurement Error';
        stereoErrorSeverity.value = 'warning';
        stereoLoadingError.value = `Could not update the stereo length. ${err instanceof Error ? err.message : String(err)}`;
        stereoLoadingDialog.value = true;
      }
    }

    /**
     * Handle two detections being linked across cameras (multicam link tool).
     * Recompute the stereo measurement for every frame where both the left and
     * right tracks now have a measurement line.
     */
    async function handleStereoTrackLinked(trackId: number) {
      const operation = () => measureLinkedStereoTrack(trackId);
      return viewerRef.value?.runAnnotationOperation(operation) ?? operation();
    }

    async function measureLinkedStereoTrack(trackId: number) {
      // Wait out a still-starting service rather than dropping the recompute.
      if (!stereoEnabled.value && !(await stereoServiceReady())) return;
      // Linking a pair across cameras only (re)computes their stereo lengths.
      if (!clientSettings.stereoSettings.updateLengthsOnModify) return;
      const viewer = viewerRef.value;
      if (!viewer) return;
      const { cameraStore, multiCamList } = viewer;
      if (multiCamList.length < 2) return;
      const cameras = Object.keys(stereoImagePathGetters.value);
      if (cameras.length < 2) return;

      const [leftCamera, rightCamera] = cameras;
      const leftTrack = cameraStore.getPossibleTrack(trackId, leftCamera);
      const rightTrack = cameraStore.getPossibleTrack(trackId, rightCamera);
      if (!leftTrack || !rightTrack) return;

      // Frames present in either track (each frame's line presence is re-checked
      // inside measureStereoLineAtFrame).
      const frames = Array.from(new Set<number>([
        ...(leftTrack.featureIndex || []),
        ...(rightTrack.featureIndex || []),
      ]));

      let lastMeasurement = null;
      for (let i = 0; i < frames.length; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const measurement = await measureStereoLineAtFrame(cameraStore, trackId, frames[i]);
          if (measurement) lastMeasurement = measurement;
        } catch (err) {
          console.warn('[Stereo] Link measurement failed:', err);
        }
      }
      if (lastMeasurement) {
        reportStereoMeasurement(lastMeasurement);
        await updateStereoTrackAverages(cameraStore, trackId);
      }
    }

    function paddedLineBounds(points: [number, number][]): RectBounds {
      const minX = Math.min(...points.map((p) => p[0]));
      const minY = Math.min(...points.map((p) => p[1]));
      const maxX = Math.max(...points.map((p) => p[0]));
      const maxY = Math.max(...points.map((p) => p[1]));
      const width = maxX - minX;
      const height = maxY - minY;
      const padX = width * 0.10 || height * 0.10;
      const padY = height * 0.10 || width * 0.10;
      let bx0 = minX - padX;
      let bx1 = maxX + padX;
      let by0 = minY - padY;
      let by1 = maxY + padY;
      // Cap the aspect ratio so a near-axis-aligned warped line doesn't make
      // a razor-thin box (matches headtail.ts MAX_BOX_ASPECT_RATIO).
      const MAX_BOX_ASPECT_RATIO = 6;
      const bw = bx1 - bx0;
      const bh = by1 - by0;
      if (bw > 0 && bh > 0) {
        if (bw / bh > MAX_BOX_ASPECT_RATIO) {
          const grow = (bw / MAX_BOX_ASPECT_RATIO - bh) / 2;
          by0 -= grow;
          by1 += grow;
        } else if (bh / bw > MAX_BOX_ASPECT_RATIO) {
          const grow = (bh / MAX_BOX_ASPECT_RATIO - bw) / 2;
          bx0 -= grow;
          bx1 += grow;
        }
      }
      return [bx0, by0, bx1, by1] as RectBounds;
    }

    /**
     * Handle stereo annotation complete event from Viewer
     * Warps annotation from source camera to the other camera
     */
    /**
     * @param quiet When true, skip per-transfer dialog updates and return a
     *   result status instead — used by bulk import "Warp to All" so failures
     *   can be aggregated rather than cleared by the next job.
     */
    /**
     * Where `point` on `camera` lands on the other stereo camera, for linked
     * panning. Uses whatever matcher the stereo service loaded; null when the
     * service is off or the match is rejected.
     */
    async function stereoViewLink(params: StereoViewLinkParams): Promise<[number, number] | null> {
      if (!stereoEnabled.value) return null;
      const cameras = Object.keys(stereoImagePathGetters.value);
      if (cameras.length !== 2 || !cameras.includes(params.camera)) return null;
      if (!(await ensureStereoFrame(params.frameNum))) return null;
      const fps = stereoCameraFps.value[cameras[0]] || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
      try {
        const response = await stereoTransferPoints({
          points: [params.point],
          strict: true,
          sourceCamera: params.camera === cameras[0] ? 'left' : 'right',
          leftImagePath: stereoImagePathGetters.value[cameras[0]](params.frameNum),
          rightImagePath: stereoImagePathGetters.value[cameras[1]](params.frameNum),
          frameTime: fps ? params.frameNum / fps : undefined,
        });
        const point = response.transferredPoints?.[0];
        if (!response.success || response.validMatches?.[0] !== true || !point?.every(Number.isFinite)) {
          return null;
        }
        return [point[0], point[1]];
      } catch {
        return null;
      }
    }

    async function handleStereoAnnotationComplete(
      params: StereoAnnotationCompleteParams,
      forceAutoCompute = false,
      quiet = false,
    ): Promise<'transferred' | 'skipped' | 'failed'> {
      const operation = () => performStereoAnnotationComplete(params, forceAutoCompute, quiet);
      return viewerRef.value?.runAnnotationOperation(operation) ?? operation();
    }

    async function performStereoAnnotationComplete(
      params: StereoAnnotationCompleteParams,
      forceAutoCompute = false,
      quiet = false,
    ): Promise<'transferred' | 'skipped' | 'failed'> {
      // Read before the first await: the entry is dropped once the pass settles.
      const sourceAutoPopulate = pendingAutoPopulate.get(
        autoPopulateKey(params.camera, params.trackId, params.frameNum),
      );
      if (params.type === 'point' && isHeadTailPoint(params.key)) {
        viewerRef.value?.multiCamList.forEach((camera: string) => viewerRef.value?.cameraStore
          ?.getPossibleTrack(params.trackId, camera)?.invalidateMeasurement(params.frameNum));
      }
      // This handler only fires on human edits — the stereo warp writes
      // geometry directly, bypassing the annotation-complete event — so the
      // camera the user just drew/edited is now human-authored. Mark it
      // BEFORE any waiting below (no service is needed for this): the wait
      // can be long on a fresh launch, and a line drawn on the other camera
      // in the meantime must see this one as human-authored, not
      // machine-generated, so the warp can never overwrite it.
      if (params.type === 'line' || (params.type === 'point' && isHeadTailPoint(params.key))) {
        resegmented.forget(params.trackId, params.frameNum);
        viewerRef.value?.multiCamList.forEach((camera: string) => viewerRef.value?.cameraStore
          ?.getPossibleTrack(params.trackId, camera)?.invalidateMeasurement(params.frameNum));
        const sourceTrack = viewerRef.value?.cameraStore
          ?.getPossibleTrack(params.trackId, params.camera);
        sourceTrack?.setFeatureAttribute(params.frameNum, STEREO_USER_LINE_ATTR, true);
      }

      // Read before any waiting below, so that a reset or another click during
      // it is noticed: that click brings its own transfer.
      const currentSourceMask = () => trackMaskPolygons(
        viewerRef.value?.cameraStore?.getPossibleTrack(params.trackId, params.camera),
        params.frameNum,
      );
      const sourceMask = params.type === 'segmentation' ? currentSourceMask() : [];
      const superseded = () => params.type === 'segmentation'
        && JSON.stringify(currentSourceMask()) !== JSON.stringify(sourceMask);
      if (params.type === 'segmentation') {
        const other = viewerRef.value?.multiCamList.find((c: string) => c !== params.camera);
        resegmented.begin(params.trackId, params.frameNum, viewerRef.value?.cameraStore.getPossibleTrack(params.trackId, other));
      }

      // The service may still be starting (the load-time auto-enable spawns
      // the backend service, which can take a while on a fresh launch). Wait
      // for it rather than dropping the annotation's stereo work -- the
      // other-camera state below is re-read after the wait, so lines drawn on
      // both cameras in the meantime still get their length computed.
      if (!stereoEnabled.value && !(await stereoServiceReady())) {
        return quiet ? 'failed' : 'skipped';
      }

      const viewer = viewerRef.value;
      if (!viewer) return quiet ? 'failed' : 'skipped';

      const { cameraStore, multiCamList } = viewer;
      if (multiCamList.length < 2) return quiet ? 'failed' : 'skipped';

      // Determine the other camera
      const otherCamera = multiCamList.find((c: string) => c !== params.camera);
      if (!otherCamera) return quiet ? 'failed' : 'skipped';

      const otherTrack = cameraStore.getPossibleTrack(params.trackId, otherCamera);
      const [otherFeature] = otherTrack ? otherTrack.getFeature(params.frameNum) : [null];
      const otherHasFeature = otherFeature !== null;
      const otherBefore = stereoTargetState(otherTrack, params.frameNum);

      // Two independent stereo behaviors gate this handler:
      //  - updateLengths: recompute the stereo measurement when both cameras
      //    already have the detection and a line is modified.
      //  - autoCompute: warp the annotation to the other camera when it has no
      //    detection for it yet (or its line is still machine-generated).
      const updateLengths = clientSettings.stereoSettings.updateLengthsOnModify;
      // forceAutoCompute bypasses the auto-compute preference for explicit
      // requests (the Import menu's "Warp to All").
      const autoCompute = forceAutoCompute
        || clientSettings.stereoSettings.autoComputeOtherCamera;

      // The automatic mask a pre-existing counterpart had, when it is to follow
      // the source camera's re-segmentation.
      let followedMask: SegmentationPolygon[] | undefined;
      // Whether the source's line no longer matches the counterpart's.
      let sourceMoved = false;

      if (params.type === 'line') {
        const otherIsHuman = otherHasFeature
          && otherFeature?.attributes?.[STEREO_USER_LINE_ATTR] === true;
        if (otherIsHuman || !autoCompute) {
          // Keep the other side's geometry as-is — either it was authored by the
          // user (never overwrite it) or cross-camera auto-compute is disabled.
          // If both cameras now have a line, just refresh the measurement.
          if (updateLengths && otherHasFeature) {
            await refreshStereoLength(cameraStore, params.trackId, params.frameNum, quiet);
          }
          return 'skipped';
        }
        // Otherwise (auto-compute on, other side absent or still machine-generated)
        // fall through and (re)warp source -> other so the auto-generated line
        // keeps tracking edits.
      } else if (params.type === 'point') {
        if (!autoCompute || (!params.insert && !canMapPoint(otherTrack, params.frameNum, params.key, params.camera))) {
          if (isHeadTailPoint(params.key) && updateLengths && otherHasFeature) {
            await refreshStereoLength(cameraStore, params.trackId, params.frameNum, quiet);
          }
          return 'skipped';
        }
        if (!otherHasFeature) {
          // One keypoint alone would make a detection of just that point on
          // the other camera; map the detection it belongs to instead.
          const sourceTrack = cameraStore.getPossibleTrack(params.trackId, params.camera);
          const job = detectionTransferJob(sourceTrack, params.frameNum, params.camera);
          if (!job) return 'skipped';
          const result = await handleStereoAnnotationComplete(job, forceAutoCompute, quiet);
          if (result !== 'transferred') return result;
          const mapped = cameraStore.getPossibleTrack(params.trackId, otherCamera);
          const remaining = unmappedPoints(sourceTrack, mapped, params.frameNum);
          for (let i = 0; i < remaining.length; i += 1) {
            // eslint-disable-next-line no-await-in-loop
            await handleStereoAnnotationComplete({
              type: 'point', camera: params.camera, trackId: params.trackId, frameNum: params.frameNum, ...remaining[i],
            }, forceAutoCompute, true);
          }
          return 'transferred';
        }
      } else if (params.type === 'segmentation') {
        const saved = preStereoSegmentationState.get(`${params.trackId}:${params.frameNum}`);
        if (!shouldTransferStereoSegmentation({
          autoCompute,
          otherHasFeature,
          otherHadFeatureBeforeSegmentation: saved?.[otherCamera]?.hadFeature,
          otherHasUserLine: otherFeature?.attributes?.[STEREO_USER_LINE_ATTR] === true,
        })) {
          // A pre-existing counterpart stays intact unless it is as automatic
          // as the source line that just moved, but source auto-populate can
          // move its head/tail and invalidate the previous measurement.
          if (!otherHasFeature) return 'skipped';
          await sourceAutoPopulate;
          if (superseded()) return 'skipped';
          sourceMoved = !resegmented.measurable(
            params.trackId,
            params.frameNum,
            params.camera,
            otherCamera,
            otherTrack,
          );
          const otherKey = autoPopulateKey(otherCamera, params.trackId, params.frameNum);
          // Whether or not the source's line moved, its mask did.
          const follows = autoCompute
            && otherTrack?.getFeature(params.frameNum)[0]?.attributes?.[STEREO_USER_LINE_ATTR] !== true
            && (carriedMasks.get(otherKey) === stereoTargetState(otherTrack, params.frameNum)
              || (!resegmented.hasMoved(params.trackId, params.frameNum, otherCamera)
                && await hasAutomaticLine(otherTrack, params.frameNum, derivedLines.get(otherKey), segmentationPolygonKeypoints)));
          if (superseded()) return 'skipped';
          if (!follows && !sourceMoved) {
            if (updateLengths) {
              try {
                await autoUpdateStereoLength(cameraStore, params.trackId, params.frameNum);
              } catch (err) {
                console.warn('[Stereo] Measurement update failed:', err);
              }
            }
            return 'skipped';
          }
          if (!follows) {
            // Only this camera's line follows the new mask: measuring it
            // against the other's old one would store a wrong length.
            const storedLength = () => {
              const [feature] = otherTrack?.getFeature(params.frameNum) ?? [null];
              return feature?.attributes?.length ?? feature?.fishLength;
            };
            const lengthBefore = storedLength();
            otherTrack?.invalidateMeasurement(params.frameNum);
            if (updateLengths && storedLength() !== lengthBefore) {
              stereoLengthCleared.value = `Stereo length cleared for track ${params.trackId}: segment it on ${otherCamera} too, or edit a head/tail line, to measure it again.`;
            }
            return 'skipped';
          }
          followedMask = trackMaskPolygons(otherTrack, params.frameNum);
        }
      } else if (otherHasFeature) {
        // Box / polygon: warp only once; leave existing untouched.
        return 'skipped';
      } else if (!autoCompute) {
        // Creating geometry on the other camera is gated by auto-compute.
        return 'skipped';
      }

      // Show loading indicator while waiting for stereo transfer (interactive
      // single-transfer path only; bulk import owns the dialog itself).
      // Only once the wait is noticeable, so a fast transfer doesn't flash it,
      // and never for a single point.
      let loadingTimer: number | undefined;
      if (!quiet && params.type !== 'point') {
        loadingTimer = window.setTimeout(() => {
          stereoLoadingMessage.value = 'Computing stereo correspondence...';
          stereoLoadingError.value = '';
          stereoLoadingDialog.value = true;
        }, STEREO_LOADING_DIALOG_DELAY_MS);
      }

      let boxThroughMask: 'mapped' | 'refused' | 'unavailable' = 'unavailable';
      const pointTargetBefore = params.type === 'point'
        ? pointTargetState(otherTrack, params.frameNum, params.key, params.insert, params.camera) : undefined;
      try {
        // Guarantee the backend has this frame's images before transferring. The
        // proactive watcher only fires on frame-number changes, so a draw on the
        // frame where stereo was enabled would otherwise stall in the backend's
        // deferred disparity wait.
        await ensureStereoFrame(params.frameNum);

        if (params.type === 'point') {
          const cameras = Object.keys(stereoImagePathGetters.value);
          if (cameras.length !== 2 || !cameras.includes(params.camera)) throw new Error('Stereo camera mapping is unavailable');
          const source = cameraStore.getPossibleTrack(params.trackId, params.camera);
          const fps = stereoCameraFps.value[cameras[0]] || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
          const response = await stereoTransferPoints({
            points: [params.point],
            strict: true,
            sourceCamera: params.camera === cameras[0] ? 'left' : 'right',
            leftImagePath: stereoImagePathGetters.value[cameras[0]](params.frameNum),
            rightImagePath: stereoImagePathGetters.value[cameras[1]](params.frameNum),
            frameTime: fps ? params.frameNum / fps : undefined,
          });
          const point = response.transferredPoints?.[0];
          if (!response.success || response.validMatches?.[0] !== true || !point?.every(Number.isFinite)) {
            throw new Error(response.error || 'No valid stereo match for this keypoint');
          }
          const currentTarget = cameraStore.getPossibleTrack(params.trackId, otherCamera);
          if (!pointUnchanged(source, params.frameNum, params.key, params.point)
              || pointTargetState(currentTarget, params.frameNum, params.key, params.insert, params.camera) !== pointTargetBefore) return 'skipped';
          const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
          if (track) {
            applyMappedPoint(track, params.frameNum, params.key, point, params.camera, params.insert);
            // Point is across by now: a measurement failure is its own error.
            if (isHeadTailPoint(params.key) && updateLengths) {
              await refreshStereoLength(cameraStore, params.trackId, params.frameNum, quiet);
            }
          }
        } else if (params.type === 'line') {
          const cameras = Object.keys(stereoImagePathGetters.value);
          const fromRight = params.camera === cameras[1];
          const fps = stereoCameraFps.value[cameras[0]] || stereoDatasetFps || Object.values(stereoCameraFps.value)[0];
          const response = params.line.length === 2 && !fromRight
            ? await stereoTransferLine({ line: [params.line[0], params.line[1]] })
            : await stereoTransferPoints({
              points: params.line,
              strict: true,
              sourceCamera: fromRight ? 'right' : 'left',
              leftImagePath: stereoImagePathGetters.value[cameras[0]](params.frameNum),
              rightImagePath: stereoImagePathGetters.value[cameras[1]](params.frameNum),
              frameTime: fps ? params.frameNum / fps : undefined,
            }).then((r) => ({
              ...r,
              transferredLine: r.transferredPoints,
              measurement: undefined,
              success: r.success && r.validMatches?.length === params.line.length && r.validMatches.every(Boolean),
            }));
          if (!response.success || !response.transferredLine) {
            throw new Error(response.error || 'Line transfer returned no result');
          }

          const currentSource = cameraStore.getPossibleTrack(params.trackId, params.camera);
          if (JSON.stringify(getStereoLineEndpoints(currentSource, params.frameNum)) !== JSON.stringify(params.line)) return 'skipped';
          // Get or create the track on the other camera and set the warped line
          const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
          if (track) {
            const points = response.transferredLine;
            const lineGeometry = headTailFeatures(points).map((g) => ({
              ...g,
              properties: g.geometry.type === 'Point'
                ? { ...g.properties, stereoSource: params.camera, stereoKey: g.properties?.key } : g.properties,
            }));
            // A box already fitted to this camera's mask only grows to keep the
            // moved line inside, as the source camera's box does on an edit.
            const [existing] = track.getFeature(params.frameNum);
            const bounds = existing?.bounds && track.getPolygonFeatures(params.frameNum).length
              ? boundsEnclosing(existing.bounds, points)
              : paddedLineBounds(points);

            track.setFeature({
              frame: params.frameNum,
              flick: 0,
              bounds,
              keyframe: true,
              interpolate: false,
            }, lineGeometry);

            // The line is across by now: a measurement failure is its own error.
            if ((params.line.length > 2 || fromRight) && updateLengths) {
              await refreshStereoLength(cameraStore, params.trackId, params.frameNum, quiet);
            }
            // Report and store the full stereo measurement on both cameras
            // (length attributes are gated by the length-update feature).
            if (response.measurement && updateLengths) {
              ensureMeasurementAttributes();
              const sourceTrack = cameraStore.getPossibleTrack(params.trackId, params.camera);
              applyStereoMeasurement(sourceTrack, params.frameNum, response.measurement);
              applyStereoMeasurement(track, params.frameNum, response.measurement);
              reportStereoMeasurement(response.measurement);
              await updateStereoTrackAverages(cameraStore, params.trackId);
            }
            if (sourceAutoPopulate) {
              await autoPopulateOtherCamera(sourceAutoPopulate, params.camera, {
                camera: otherCamera,
                trackId: params.trackId,
                frameNum: params.frameNum,
                source: 'line',
                line: points,
              });
            }
          }
        } else if (params.type === 'box' && sourceAutoPopulate
          // eslint-disable-next-line no-cond-assign
          && (boxThroughMask = await mapBoxThroughSourceMask(sourceAutoPopulate, params, otherCamera)) === 'mapped') {
          // The other camera's box came from its mask.
        } else if (params.type === 'box') {
          // Convert box bounds to 4 corner points
          const [x1, y1, x2, y2] = params.bounds;
          const corners: [number, number][] = [
            [x1, y1], [x2, y1], [x2, y2], [x1, y2],
          ];

          const response = await stereoTransferPoints({ points: corners });
          if (!response.success || !response.transferredPoints) {
            throw new Error(response.error || 'Box transfer returned no result');
          }

          // Compute new bounds from warped corners
          const txs = response.transferredPoints.map((p) => p[0]);
          const tys = response.transferredPoints.map((p) => p[1]);
          const newBounds = [
            Math.min(...txs), Math.min(...tys),
            Math.max(...txs), Math.max(...tys),
          ] as [number, number, number, number];

          const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
          if (track) {
            track.setFeature({
              frame: params.frameNum,
              flick: 0,
              bounds: newBounds,
              keyframe: true,
              interpolate: false,
            });
            // A mask the service already refused is not asked for again.
            if (sourceAutoPopulate && boxThroughMask !== 'refused') {
              await autoPopulateOtherCamera(sourceAutoPopulate, params.camera, {
                camera: otherCamera,
                trackId: params.trackId,
                frameNum: params.frameNum,
                source: 'box',
                bounds: newBounds,
              });
            }
          }
        } else if (params.type === 'polygon') {
          const response = await stereoTransferPoints({ points: params.polygon });
          if (!response.success || !response.transferredPoints) {
            throw new Error(response.error || 'Polygon transfer returned no result');
          }

          // Close the warped polygon
          const warpedPolygon = [...response.transferredPoints];
          if (warpedPolygon.length > 0) {
            const first = warpedPolygon[0];
            const last = warpedPolygon[warpedPolygon.length - 1];
            if (first[0] !== last[0] || first[1] !== last[1]) {
              warpedPolygon.push([...first] as [number, number]);
            }
          }

          const polyGeometry: GeoJSON.Feature[] = [{
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [warpedPolygon],
            },
            properties: { key: params.key },
          }];

          // Compute bounds from warped polygon
          const pxs = response.transferredPoints.map((p) => p[0]);
          const pys = response.transferredPoints.map((p) => p[1]);
          const polyBounds = [
            Math.min(...pxs), Math.min(...pys),
            Math.max(...pxs), Math.max(...pys),
          ] as [number, number, number, number];

          const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
          if (track) {
            track.setFeature({
              frame: params.frameNum,
              flick: 0,
              bounds: polyBounds,
              keyframe: true,
              interpolate: false,
            }, polyGeometry);
          }
        } else if (params.type === 'segmentation') {
          if (superseded()) return 'skipped';
          // Once committed there is nothing left for a reset to undo.
          if (resegmented.pending(params.trackId, params.frameNum)) {
            savePreStereoSegmentationState(
              params.trackId,
              params.frameNum,
              params.camera,
              otherCamera,
              cameraStore,
            );
          }
          // Single round-trip to the segmentation service: it warps seeds to
          // the other camera, segments there, and optionally derives head/tail
          // lines on both cameras plus the measurement.
          const sourceTrack = cameraStore.getPossibleTrack(params.trackId, params.camera);
          const response = await stereoSegmentMask(
            params.camera,
            otherCamera,
            params.frameNum,
            sourceMask,
            { points: params.points, labels: params.labels },
          );
          if (superseded()) return 'skipped';
          const currentOther = cameraStore.getPossibleTrack(params.trackId, otherCamera);
          if (stereoTargetState(currentOther, params.frameNum) !== otherBefore) {
            // The user annotated the other camera meanwhile. That is theirs to
            // keep, also from a later reset.
            preStereoSegmentationState.delete(`${params.trackId}:${params.frameNum}`);
            if (!resegmented.measurable(
              params.trackId,
              params.frameNum,
              params.camera,
              otherCamera,
              currentOther,
            )) currentOther?.invalidateMeasurement(params.frameNum);
            return 'skipped';
          }

          // Draw the segmented mask on the other camera.
          const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
          const components = segmentationComponents(response);
          if (track && components.length) {
            // Same keys as the source polygons, so polygon editing reaches both.
            const [sourceFeature] = sourceTrack?.getFeature(params.frameNum) ?? [null];
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const sourceKey = sourceFeature?.geometry?.features.find((f: any) => f.geometry.type === 'Polygon')?.properties?.key ?? '';
            const segGeometry = segmentationPolygonFeatures(components, sourceKey);
            const kept = new Set(segGeometry.map((g) => g.properties?.key));
            track.getPolygonFeatures(params.frameNum).forEach((polygon: { key: string }) => {
              if ((followedMask || isSegmentationPolygonKey(polygon.key, sourceKey)) && !kept.has(polygon.key)) {
                track.removeFeatureGeometry(params.frameNum, { type: 'Polygon', key: polygon.key });
              }
            });
            track.setFeature({
              frame: params.frameNum,
              flick: 0,
              bounds: response.bounds || componentsBounds(components),
              keyframe: true,
              interpolate: false,
            }, segGeometry);
            carriedMasks.set(
              autoPopulateKey(otherCamera, params.trackId, params.frameNum),
              stereoTargetState(track, params.frameNum),
            );
          }

          // Optionally add a head/tail line to each camera and store the
          // length/measurement attributes (as the line-transfer flow does).
          // Finish the source's point extraction before storing the measurement;
          // a late head/tail write would otherwise clear the new length again.
          await sourceAutoPopulate;
          if (response.generateLine) {
            if (response.lineSource) applyStereoLine(sourceTrack, params.frameNum, response.lineSource);
            if (track && response.lineOther) applyStereoLine(track, params.frameNum, response.lineOther);
            if (response.measurement && updateLengths) {
              ensureMeasurementAttributes();
              applyStereoMeasurement(sourceTrack, params.frameNum, response.measurement);
              applyStereoMeasurement(track, params.frameNum, response.measurement);
              reportStereoMeasurement(response.measurement);
              await updateStereoTrackAverages(cameraStore, params.trackId);
            }
          }
          await autoPopulateStereoMask(params.camera, otherCamera, params.trackId, params.frameNum, followedMask);
          resegmented.forget(params.trackId, params.frameNum);
        }
        return 'transferred';
      } catch (err) {
        if (superseded()) return 'skipped';
        const message = err instanceof Error ? err.message : String(err);
        // The counterpart could not follow; its length no longer holds.
        if (sourceMoved) otherTrack?.invalidateMeasurement(params.frameNum);
        if (quiet) {
          console.warn('[Stereo] Transfer failed:', err);
          return 'failed';
        }
        // Surface the failure in the SAME dialog that was showing the
        // "Computing stereo correspondence..." spinner: switch it to its error
        // state (title + message + Close button) rather than hiding it and
        // popping a separate prompt, which flashed two windows in sequence.
        stereoErrorTitle.value = 'Stereo Transfer Error';
        stereoErrorSeverity.value = 'warning';
        stereoLoadingError.value = `Failed to transfer annotation to the other camera. ${message}`;
        stereoLoadingDialog.value = true;
        return 'failed';
      } finally {
        window.clearTimeout(loadingTimer);
        if (!quiet && !stereoLoadingError.value) stereoLoadingDialog.value = false;
      }
    }

    /**
     * Import menu "Warp to All" on a stereo dataset: warp every detection
     * loaded on the source camera to the other camera through the
     * interactive stereo service. Reuses the per-annotation transfer
     * (service-ready wait, frame preparation) with the auto-compute
     * preference bypassed — the user asked for the warp explicitly. Frames
     * the other camera already has are left untouched. Head/tail lines
     * transfer as lines (which also computes the stereo measurement),
     * polygons as polygons, and plain boxes as boxes.
     *
     * resolve completes the Promise ImportAnnotations awaits so its
     * processing spinner stays up through warp + save.
     */
    async function handleStereoWarpImported(
      sourceCamera: string,
      resolve?: () => void,
    ) {
      try {
        const viewer = viewerRef.value;
        if (!viewer) {
          resolve?.();
          return;
        }
        const { cameraStore, multiCamList } = viewer;
        if (multiCamList.length < 2) {
          resolve?.();
          return;
        }
        const otherCamera = multiCamList.find((c: string) => c !== sourceCamera);
        const store = cameraStore.camMap.value.get(sourceCamera)?.trackStore;
        if (!store || !otherCamera) {
          resolve?.();
          return;
        }
        const jobs: StereoAnnotationCompleteParams[] = [];
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        store.annotationMap.forEach((track: any) => {
          if (typeof track.getFeature !== 'function') return;
          (track.featureIndex || []).forEach((frameNum: number) => {
            const [feature] = track.getFeature(frameNum);
            if (!feature || !feature.keyframe || !feature.bounds) return;
            // Only fill in missing counterparts; never touch geometry the
            // other camera already has for this frame.
            const otherTrack = cameraStore.getPossibleTrack(track.id, otherCamera);
            const [otherFeature] = otherTrack ? otherTrack.getFeature(frameNum) : [null];
            if (otherFeature) return;
            const job = detectionTransferJob(track, frameNum, sourceCamera);
            if (job) jobs.push(job);
          });
        });

        if (!jobs.length) {
          resolve?.();
          return;
        }

        let transferred = 0;
        let failed = 0;
        stereoLoadingError.value = '';
        stereoLoadingMessage.value = `Warping detections to other camera (0/${jobs.length})...`;
        stereoLoadingDialog.value = true;

        for (let i = 0; i < jobs.length; i += 1) {
          stereoLoadingMessage.value = `Warping detections to other camera (${i + 1}/${jobs.length})...`;
          // eslint-disable-next-line no-await-in-loop
          const result = await handleStereoAnnotationComplete(jobs[i], true, true);
          if (result === 'transferred') {
            transferred += 1;
          } else if (result === 'failed') {
            failed += 1;
          }
        }

        if (transferred) {
          await viewer.save();
        }

        if (failed) {
          stereoErrorTitle.value = 'Stereo Transfer Error';
          stereoErrorSeverity.value = 'warning';
          stereoLoadingError.value = failed === jobs.length
            ? `Failed to warp all ${jobs.length} detections to the other camera.`
            : `Warped ${transferred} of ${jobs.length} detections; ${failed} failed.`;
          stereoLoadingDialog.value = true;
        } else {
          stereoLoadingDialog.value = false;
        }
        resolve?.();
      } catch (err) {
        console.warn('[Stereo] Import warp failed:', err);
        stereoErrorTitle.value = 'Stereo Transfer Error';
        stereoErrorSeverity.value = 'warning';
        stereoLoadingError.value = `Failed to warp imported detections. ${
          err instanceof Error ? err.message : String(err)
        }`;
        stereoLoadingDialog.value = true;
        // Resolve (don't reject) so Import doesn't treat a post-import warp
        // failure as an import failure; the stereo dialog reports it.
        resolve?.();
      }
    }

    /**
     * Auto-populate: segment a box or line with whatever interactive model is
     * loaded and, per the settings, store the polygon, derive head/tail from
     * it (box) or tighten the box to it (line). For a copy mapped from the other
     * stereo camera, orientLike is that camera's line, which a derived head/tail
     * is ordered to match, and a box the mask disagrees with is refit to the mask.
     */
    const autoPopulateActive = ref(0);
    const autoPopulateMessage = ref('');
    const autoPopulateMedia = new Map<string, Promise<Awaited<ReturnType<typeof loadConfig>>>>();
    let autoPopulateInitialization: Promise<void> | null = null;

    async function ensureAutoPopulateReady() {
      if (!autoPopulateInitialization) {
        autoPopulateInitialization = (async () => {
          const status = await segmentationIsReady();
          if (!status.ready) {
            const result = await segmentationInitialize();
            if (!result.success) throw new Error('Could not initialize segmentation.');
          }
        })().finally(() => { autoPopulateInitialization = null; });
      }
      await autoPopulateInitialization;
    }

    /** Where a camera's frame can be read from, whichever frame is displayed. */
    async function autoPopulateFrame(camera: string, frameNum: number) {
      const datasetId = camera === 'singleCam' ? props.id : `${props.id}/${camera}`;
      let loading = autoPopulateMedia.get(datasetId);
      if (!loading) {
        loading = loadConfig(datasetId).catch((err) => {
          autoPopulateMedia.delete(datasetId);
          throw err;
        });
        autoPopulateMedia.set(datasetId, loading);
      }
      const meta = await loading;
      return {
        imagePath: buildImagePathGetter(meta)(frameNum),
        frameTime: meta.type === 'video' ? frameNum / meta.fps : undefined,
      };
    }

    /** One frame of a "Segment gap" run, which reports progress and errors itself. */
    const segmentInterpolatedFrame: SegmentFrameFunc = (params, options) => {
      const cameraStore = viewerRef.value?.cameraStore;
      return populateAnnotation(params, {
        mask: options.mask,
        points: options.points,
        onLine: (line) => derivedLines.set(autoPopulateKey(params.camera, params.trackId, params.frameNum), line),
      }, {
        getTrack: () => (options.cancelled() ? undefined : cameraStore?.getPossibleTrack(params.trackId, params.camera)),
        getMedia: () => autoPopulateFrame(params.camera, params.frameNum),
        ensureReady: ensureAutoPopulateReady,
        predict: segmentationPredict,
        keypoints: segmentationPolygonKeypoints,
        write: options.write,
      });
    };

    async function autoPopulateGeometry(
      params: NewAnnotationGeometryParams,
      stereo?: { orientLike: [number, number][] | null; fitBoxToMask: boolean; knownMask?: SegmentationPolygon[] },
    ): Promise<AutoPopulateOutcome> {
      const { autoPopulateMask, autoPopulatePoints } = clientSettings.trackSettings.newTrackSettings;
      const cameraStore = viewerRef.value?.cameraStore;
      if ((!autoPopulateMask && !autoPopulatePoints) || !cameraStore) return { status: 'skipped', polygons: [] };
      let polygons: SegmentationPolygon[] = [];
      const key = autoPopulateKey(params.camera, params.trackId, params.frameNum);
      autoPopulateActive.value += 1;
      try {
        const result = await populateAnnotation(params, {
          mask: autoPopulateMask,
          points: autoPopulatePoints,
          onMask: (mask) => { polygons = mask; },
          ownLine: derivedLines.get(key) ?? null,
          onLine: (line) => derivedLines.set(key, line),
          onLineReplaced: () => resegmented.mark(params.trackId, params.frameNum, params.camera),
          ...stereo,
        }, {
          getTrack: () => cameraStore.getPossibleTrack(params.trackId, params.camera),
          getMedia: () => autoPopulateFrame(params.camera, params.frameNum),
          ensureReady: ensureAutoPopulateReady,
          predict: segmentationPredict,
          keypoints: segmentationPolygonKeypoints,
        });
        // A mask reshaped by the next click is expected; its own pass follows.
        if (result === 'changed' && params.source !== 'mask'
          && cameraStore.getPossibleTrack(params.trackId, params.camera)) {
          autoPopulateMessage.value = `Auto-populate skipped for track ${params.trackId}: the annotation changed while the request was running.`;
        }
        return { status: result, polygons };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        autoPopulateMessage.value = `Auto-populate — track ${params.trackId}, ${params.camera}, frame ${params.frameNum}: ${message}`;
        console.warn('[AutoPopulate] Could not populate the new annotation:', err);
        return { status: 'failed', polygons };
      } finally {
        autoPopulateActive.value -= 1;
      }
    }

    function trackMaskPolygons(track: Track | undefined, frameNum: number): SegmentationPolygon[] {
      const [feature] = track?.getFeature(frameNum) ?? [null];
      return (feature?.geometry?.features ?? [])
        .filter((f): f is GeoJSON.Feature<GeoJSON.Polygon> => f.geometry.type === 'Polygon')
        .map((f) => ({
          exterior: f.geometry.coordinates[0] as [number, number][],
          holes: f.geometry.coordinates.slice(1) as [number, number][][],
        }));
    }

    /**
     * The source camera's mask carried to the other camera by the
     * segmentation service, which warps seeds from inside it, segments there
     * and refuses a result out of scale with the source. Throws on failure.
     */
    async function stereoSegmentMask(
      sourceCamera: string,
      otherCamera: string,
      frameNum: number,
      polygons: SegmentationPolygon[],
      click?: { points: [number, number][]; labels: number[] },
    ) {
      const sourceImagePath = stereoImagePathGetters.value[sourceCamera]?.(frameNum);
      const otherImagePath = stereoImagePathGetters.value[otherCamera]?.(frameNum);
      if (!sourceImagePath || !otherImagePath) {
        throw new Error('No image path for one of the stereo cameras');
      }
      // Both stereo cameras share one fps: per-camera -> dataset -> any camera.
      const fps = stereoCameraFps.value[sourceCamera]
        || stereoDatasetFps
        || Object.values(stereoCameraFps.value)[0];
      const response = await segmentationStereoSegment({
        polygon: polygons[0]?.exterior,
        polygons: polygons.length ? polygons : undefined,
        sourceCamera: sourceCamera === Object.keys(stereoImagePathGetters.value)[0] ? 'left' : 'right',
        points: click?.points ?? [],
        pointLabels: click?.labels ?? [],
        sourceImagePath,
        otherImagePath,
        calibrationFile: stereoCalibrationFile,
        frameTime: fps ? frameNum / fps : undefined,
      });
      if (!response.success) {
        throw new Error(response.error || 'Stereo segmentation returned no result');
      }
      return response;
    }

    /**
     * Stereo: a freshly drawn box or line was just mapped to the other camera.
     * Populate the mapped copy too, once the source camera's own pass settles
     * so a derived head/tail can follow the source's direction.
     */
    async function autoPopulateOtherCamera(
      sourceJob: Promise<AutoPopulateOutcome | void>,
      sourceCamera: string,
      mapped: NewAnnotationGeometryParams,
      knownMask?: SegmentationPolygon[],
    ): Promise<AutoPopulateOutcome> {
      const source = await sourceJob;
      const cameraStore = viewerRef.value?.cameraStore;
      if (!cameraStore) return { status: 'skipped', polygons: [] };
      let mask = knownMask;
      if (!mask && mapped.source !== 'mask' && source?.polygons.length) {
        // The mapped copy's mask comes from the source camera's, through the
        // service, rather than from a fresh prompt on the mapped geometry.
        try {
          mask = segmentationComponents(await stereoSegmentMask(sourceCamera, mapped.camera, mapped.frameNum, source.polygons));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          autoPopulateMessage.value = `Auto-populate — track ${mapped.trackId}, ${mapped.camera}, frame ${mapped.frameNum}: ${message}`;
          return { status: 'failed', polygons: [] };
        }
      }
      const sourceTrack = cameraStore.getPossibleTrack(mapped.trackId, sourceCamera);
      const outcome = await autoPopulateGeometry(mapped, {
        orientLike: getStereoLineEndpoints(sourceTrack, mapped.frameNum),
        fitBoxToMask: true,
        knownMask: mask?.length ? mask : undefined,
      });
      if (mapped.source !== 'line' && clientSettings.stereoSettings.updateLengthsOnModify) {
        try {
          await autoUpdateStereoLength(cameraStore, mapped.trackId, mapped.frameNum);
        } catch (err) {
          console.warn('[Stereo] Measurement update failed:', err);
        }
      }
      return outcome;
    }

    /**
     * With auto-segmentation on, a new box reaches the other camera through
     * its mask rather than its corners (which sit on the background and warp
     * poorly): the service carries the source mask across and the other
     * camera's box is that mask's bounds. 'refused' means the service found no
     * acceptable mask there; 'unavailable' that there was no source mask.
     */
    async function mapBoxThroughSourceMask(
      sourceJob: Promise<AutoPopulateOutcome>,
      params: { camera: string; trackId: number; frameNum: number },
      otherCamera: string,
    ): Promise<'mapped' | 'refused' | 'unavailable'> {
      const source = await sourceJob;
      const cameraStore = viewerRef.value?.cameraStore;
      if (!source.polygons.length || !cameraStore) return 'unavailable';
      let components: SegmentationPolygon[];
      let seeds: [number, number][];
      try {
        const response = await stereoSegmentMask(params.camera, otherCamera, params.frameNum, source.polygons);
        components = segmentationComponents(response);
        seeds = response.seedPoints ?? [];
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        autoPopulateMessage.value = `Auto-populate — track ${params.trackId}, ${otherCamera}, frame ${params.frameNum}: ${message}`;
        return 'refused';
      }
      if (!components.length) return 'refused';
      const track = getOrCreateStereoTrack(cameraStore, params.trackId, params.camera, otherCamera, params.frameNum);
      if (!track) return 'unavailable';
      // A placeholder for the mask to replace; it needs a feature to target.
      track.setFeature({
        frame: params.frameNum,
        flick: 0,
        bounds: componentsBounds(components),
        keyframe: true,
        interpolate: false,
      });
      const outcome = await autoPopulateOtherCamera(Promise.resolve(), params.camera, {
        camera: otherCamera, trackId: params.trackId, frameNum: params.frameNum, source: 'points', points: seeds,
      }, components);
      if (outcome.status === 'applied') {
        carriedMasks.set(
          autoPopulateKey(otherCamera, params.trackId, params.frameNum),
          stereoTargetState(track, params.frameNum),
        );
      }
      if (outcome.status === 'applied' || outcome.status === 'changed') return 'mapped';
      track.deleteFeature(params.frameNum);
      return 'refused';
    }

    /** A brand-new box or line just got drawn, or a brand-new mask point-segmented. */
    function handleNewAnnotationGeometry(params: NewAnnotationGeometryParams) {
      const { autoPopulateMask, autoPopulatePoints } = clientSettings.trackSettings.newTrackSettings;
      if (!autoPopulateMask && !autoPopulatePoints) return;
      if (params.source === 'mask' && !autoPopulatePoints) return;
      const key = autoPopulateKey(params.camera, params.trackId, params.frameNum);
      const job: Promise<AutoPopulateOutcome> = autoPopulateGeometry(params).finally(() => {
        if (pendingAutoPopulate.get(key) === job) pendingAutoPopulate.delete(key);
      });
      pendingAutoPopulate.set(key, job);
    }

    /**
     * Undo stereo side effects from interactive segmentation on reset.
     * Restores the other camera and clears saved undo state for the frame.
     */

    async function handleStereoAnnotationReset(params: StereoAnnotationResetParams) {
      const key = `${params.trackId}:${params.frameNum}`;
      const saved = preStereoSegmentationState.get(key);
      const viewer = viewerRef.value;
      if (!viewer) return;
      const { cameraStore, multiCamList } = viewer;
      if (multiCamList.length < 2) return;

      stereoLengthCleared.value = '';
      const otherCamera = multiCamList.find((c: string) => c !== params.sourceCamera);
      if (otherCamera && saved?.[otherCamera]) {
        restoreStereoCameraState(
          cameraStore,
          params.trackId,
          otherCamera,
          params.frameNum,
          saved[otherCamera],
        );
        // It was only replaced because it was automatic, and it still is.
        carriedMasks.set(
          autoPopulateKey(otherCamera, params.trackId, params.frameNum),
          stereoTargetState(cameraStore.getPossibleTrack(params.trackId, otherCamera), params.frameNum),
        );
      }

      preStereoSegmentationState.delete(key);

      // Once both lines are back, so that they are measured as they were.
      const otherTrack = cameraStore.getPossibleTrack(params.trackId, otherCamera);
      const remeasure = resegmented.reset(params.trackId, params.frameNum, otherTrack);
      if (!clientSettings.stereoSettings.updateLengthsOnModify) return;
      if (remeasure) await refreshStereoLength(cameraStore, params.trackId, params.frameNum, true);
      if (saved) {
        try {
          await updateStereoTrackAverages(cameraStore, params.trackId);
        } catch (err) {
          console.warn('[Stereo] Failed to update track averages after reset:', err);
        }
      }
    }

    function handleStereoSegmentationFinalize(params?: StereoSegmentationFinalizeParams) {
      resegmented.settle();
      if (!params) {
        clearPreStereoSegmentationState();
        return;
      }
      params.frameNums.forEach((frameNum) => {
        preStereoSegmentationState.delete(`${params.trackId}:${frameNum}`);
      });
    }

    /**
     * The other camera's point-segmented mask gets the same head/tail pass as
     * the source camera's, once that one settles so the line runs the same way.
     * Runs after each click's stereo segmentation, like the source camera's.
     */
    async function autoPopulateStereoMask(
      sourceCamera: string,
      otherCamera: string,
      trackId: number,
      frameNum: number,
      replaces?: SegmentationPolygon[],
    ) {
      if (!clientSettings.trackSettings.newTrackSettings.autoPopulatePoints) return;
      const polygons = trackMaskPolygons(viewerRef.value?.cameraStore?.getPossibleTrack(trackId, otherCamera), frameNum);
      if (!polygons.length) return;
      const sourceJob = pendingAutoPopulate.get(autoPopulateKey(sourceCamera, trackId, frameNum))
        ?? Promise.resolve();
      await autoPopulateOtherCamera(sourceJob, sourceCamera, {
        camera: otherCamera, trackId, frameNum, source: 'mask', polygons, replaces,
      });
    }

    async function applyCalibrationAfterImport() {
      try {
        const hasStereo = await loadStereoMetadata();
        if (!hasStereo) return;
        // Same args as load-time auto-enable: honor the chosen method, but soft-
        // fall back when its add-on is missing so import does not leave stereo
        // offline on a stock VIAME.
        const result = await stereoEnable(
          undefined,
          stereoCalibrationFile,
          clientSettings.stereoSettings.matchMethod,
          true,
        );
        if (!result.success) return;
        if (result.fellBack && result.matchMethod
          && result.matchMethod !== clientSettings.stereoSettings.matchMethod) {
          skipNextMatchMethodReload = true;
          clientSettings.stereoSettings.matchMethod = result.matchMethod;
        }
        stereoEnabled.value = true;
        await ensureStereoFrame(getViewerFrame());
      } catch (err) {
        console.warn('[Stereo] Failed to apply calibration after import:', err);
      }
    }

    function onCalibrationImported(calibrationPath: string) {
      const dataset = datasets.value[props.id];
      if (dataset) {
        dataset.calibration = calibrationPath;
      }
      stereoCalibrationFile = calibrationPath;
      if (!stereoServiceWanted()) return;
      applyCalibrationAfterImport();
    }

    function onCalibrationDeleted() {
      const dataset = datasets.value[props.id];
      if (dataset) {
        dataset.calibration = undefined;
      }
      stereoCalibrationFile = undefined;
    }

    // Desktop window-close guard: on unsaved changes, offer a native three-way
    // choice (save / discard / cancel) rather than the two-button navigate-away
    // prompt. Resolves true to allow the close, false to keep the app open.
    async function desktopCloseGuard(): Promise<boolean> {
      // Pending annotation saves OR unsaved Camera Registration panel edits.
      const unsaved = viewerRef.value?.hasUnsavedChanges ?? false;
      if (!unsaved) return true;
      const choice = await ipcInvoke('desktop:confirm-close-unsaved');
      if (choice === 'cancel') return false;
      if (choice === 'save') {
        try {
          if (viewerRef.value.pendingSaveCount > 0) {
            await viewerRef.value.save();
          }
          await viewerRef.value.saveRegistration();
        } catch {
          // Save failed; the Viewer surfaces its own error, so keep the app open.
          return false;
        }
      }
      return true;
    }

    onMounted(() => {
      setCloseGuard(desktopCloseGuard);
      ipcSend('desktop:close-guard-active', true);
    });

    onBeforeUnmount(() => {
      setCloseGuard(null);
      ipcSend('desktop:close-guard-active', false);
    });

    return {
      datasets,
      viewerRef,
      buttonOptions,
      menuOptions,
      subTypeList,
      camNumbers,
      readonlyMode,
      modifiedId,
      pipelineDatasetIds,
      changeCamera,
      readOnlyMode,
      runningPipelines,
      readOnlyReason,
      largeImageWarning,
      handleLoadError,
      timeFilter,
      handleTextQuerySubmit,
      handleTextQueryInit,
      handleTextQueryAllFrames,
      textQueryAvailable,
      refreshTextQueryAvailability,
      loadTextQueryModels,
      openLink,
      /* Stereo */
      stereoLoadingDialog,
      stereoLoadingMessage,
      textQueryRunning,
      stereoLoadingError,
      stereoErrorTitle,
      stereoErrorSeverity,
      stereoLengthSnackbar,
      stereoLengthCleared,
      stereoLengthWarning,
      stereoLengthMessage,
      closeStereoLoadingDialog,
      handleStereoAnnotationComplete,
      stereoViewLink,
      handleStereoWarpImported,
      handleStereoAnnotationReset,
      handleNewAnnotationGeometry,
      segmentInterpolatedFrame,
      autoPopulateActive,
      autoPopulateMessage,
      handleStereoSegmentationFinalize,
      handleStereoTrackLinked,
      onCalibrationImported,
      onCalibrationDeleted,
      annotationSourceLabel,
      annotationSourceReturnable,
      viewerFocus,
      returnToCurrentAnnotations,
      revisionNum,
      routeRevision,
    };
  },
});
</script>

<template>
  <div class="viewer-loader-wrapper">
    <Viewer
      :id="id"
      ref="viewerRef"
      :read-only-mode="readOnlyMode || runningPipelines.length > 0"
      :read-only-reason="readOnlyReason"
      :revision="revisionNum"
      :annotation-source-label="annotationSourceLabel"
      :annotation-source-returnable="annotationSourceReturnable"
      :initial-frame="viewerFocus.frame"
      :initial-track-id="viewerFocus.trackId"
      :text-query-enabled="true"
      :text-query-available="textQueryAvailable"
      :load-text-query-models="loadTextQueryModels"
      :stereo-view-link="stereoViewLink"
      :segment-frame="segmentInterpolatedFrame"
      @return-to-current-annotations="returnToCurrentAnnotations"
      @change-camera="changeCamera"
      @large-image-warning="largeImageWarning()"
      @load-error="handleLoadError"
      @text-query-submit="handleTextQuerySubmit"
      @text-query-init="handleTextQueryInit"
      @text-query-all-frames="handleTextQueryAllFrames"
      @open-external-link="openLink"
      @stereo-annotation-complete="handleStereoAnnotationComplete"
      @stereo-annotation-reset="handleStereoAnnotationReset"
      @new-annotation-geometry="handleNewAnnotationGeometry"
      @stereo-segmentation-finalize="handleStereoSegmentationFinalize"
      @stereo-track-linked="handleStereoTrackLinked"
    >
      <template #dataset-name-prefix>
        <dataset-source-info :dataset-id="id" />
      </template>
      <template #title>
        <v-tabs
          stacked
          hide-slider
          class="desktop-nav-tabs"
          style="flex: 0 0 auto;"
          data-testid="topbar-nav-tabs"
        >
          <v-tab
            :to="{ name: 'recent' }"
            data-testid="topbar-recent-tab"
          >
            Library<v-icon>mdi-folder-open</v-icon>
          </v-tab>
          <job-tab />
          <v-tab
            :to="{ name: 'review', query: { fromDataset: id } }"
            data-testid="topbar-review-tab"
          >
            Review<v-icon>mdi-view-grid-outline</v-icon>
          </v-tab>
          <annotation-other-menu />
        </v-tabs>
      </template>
      <template #title-right>
        <RunPipelineMenu
          :before-run="() => viewerRef.save()"
          :selected-dataset-ids="pipelineDatasetIds"
          :sub-type-list="subTypeList"
          :camera-numbers="camNumbers"
          :running-pipelines="runningPipelines"
          :read-only-mode="readOnlyMode"
          :time-filter="timeFilter"
          v-bind="{ buttonOptions, menuOptions }"
        />
        <ImportAnnotations
          :dataset-id="modifiedId"
          :sub-type="subTypeList[0]"
          :calibration-file="datasets[id] && datasets[id].calibration"
          v-bind="{ buttonOptions, menuOptions, readOnlyMode }"
          block-on-unsaved
          @calibration-imported="onCalibrationImported"
          @stereo-warp-imported="handleStereoWarpImported"
        />
        <Export
          v-if="datasets[id]"
          :id="modifiedId"
          v-bind="{ buttonOptions, menuOptions }"
        />
      </template>
      <template #extension-right>
        <CalibrationMenu
          v-if="subTypeList[0] === 'stereo'"
          :dataset-id="modifiedId"
          :calibration-file="datasets[id] && datasets[id].calibration"
          @calibration-deleted="onCalibrationDeleted"
        />
      </template>
      <template #right-sidebar="{ sidebarMode }">
        <SidebarContext :sidebar-mode="sidebarMode">
          <template #default="{ name, subCategory }">
            <component
              :is="name"
              :sub-category="subCategory"
              @update:revision="routeRevision"
            />
          </template>
        </SidebarContext>
      </template>
    </Viewer>
    <v-dialog
      :model-value="textQueryRunning"
      persistent
      max-width="420"
    >
      <v-card data-testid="dialog-desktop-text-query">
        <v-card-title class="text-title-large">
          Text Query
        </v-card-title>
        <v-card-text>
          <div class="mb-2">
            Searching the current frame&hellip;
          </div>
          <v-progress-linear
            indeterminate
            color="primary"
          />
        </v-card-text>
      </v-card>
    </v-dialog>
    <v-dialog
      :model-value="stereoLoadingDialog"
      persistent
      max-width="560"
    >
      <v-card data-testid="dialog-desktop-stereo-loading">
        <v-card-title>{{ stereoLoadingError ? stereoErrorTitle : 'Stereo Service' }}</v-card-title>
        <v-card-text>
          <div
            v-if="!stereoLoadingError"
            class="d-flex align-center"
          >
            <v-progress-circular
              indeterminate
              color="primary"
              class="mr-3"
            />
            {{ stereoLoadingMessage }}
          </div>
          <v-alert
            v-else
            :type="stereoErrorSeverity"
            density="compact"
            class="stereo-loading-error"
          >
            {{ stereoLoadingError }}
          </v-alert>
        </v-card-text>
        <v-card-actions v-if="stereoLoadingError">
          <v-spacer />
          <v-btn
            variant="text"
            @click="closeStereoLoadingDialog"
          >
            Close
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <v-snackbar
      :model-value="autoPopulateActive > 0"
      :timeout="-1"
      location="bottom left"
    >
      <v-progress-circular indeterminate size="18" width="2" class="mr-2" />
      Auto-populating {{ autoPopulateActive }} annotation(s)…
    </v-snackbar>
    <v-snackbar
      :model-value="!!autoPopulateMessage"
      :timeout="-1"
      location="top right"
      @update:model-value="!$event && (autoPopulateMessage = '')"
    >
      {{ autoPopulateMessage }}
      <template #actions>
        <v-btn variant="text" @click="autoPopulateMessage = ''">
          Close
        </v-btn>
      </template>
    </v-snackbar>
    <v-snackbar
      :model-value="!!stereoLengthCleared"
      :timeout="10000"
      location="bottom right"
      @update:model-value="!$event && (stereoLengthCleared = '')"
    >
      {{ stereoLengthCleared }}
    </v-snackbar>
    <v-snackbar
      v-model="stereoLengthSnackbar"
      :timeout="stereoLengthWarning ? 10000 : 4000"
      :color="stereoLengthWarning ? 'warning' : undefined"
      location="bottom right"
    >
      {{ stereoLengthMessage }}
      <div v-if="stereoLengthWarning">
        {{ stereoLengthWarning }}
      </div>
    </v-snackbar>
  </div>
</template>

<style lang="scss">
@import './navTabs.scss';
</style>

<style scoped>
.viewer-loader-wrapper {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
}

.stereo-loading-error {
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 320px;
  overflow-y: auto;
}
</style>
