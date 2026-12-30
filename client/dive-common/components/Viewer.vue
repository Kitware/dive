<script lang="ts">
import {
  defineComponent, defineAsyncComponent, ref, toRef, computed, Ref,
  reactive, watch, provide, nextTick, onBeforeUnmount, PropType,
  ComponentPublicInstance,
} from 'vue';
import { useTheme } from 'vuetify';
import { cloneDeep, debounce } from 'lodash';

/* VUE MEDIA ANNOTATOR */
import {
  useAttributes,
  useImageEnhancements,
  useLineChart,
  useTimeObserver,
  useEventChart,
} from 'vue-media-annotator/use';
import {
  Track, Group,
  CameraStore,
  formatDivergentClassificationWarning,
  CameraRegistrationStore,
  AlignedViewStore,
  StyleManager, TrackFilterControls, GroupFilterControls,
} from 'vue-media-annotator/index';
import type { CustomStyle } from 'vue-media-annotator/StyleManager';
import { createTimeSlicer } from 'vue-media-annotator/timeSlice';
import { AnnotationHistory, annotationUndoShortcut } from 'dive-common/use/annotationUndo';
import seedSharedStyles from 'dive-common/seedSharedStyles';
import { countMeasuredDetections } from 'dive-common/utils/measurementResult';
import { resolveToReferenceTransforms, unresolvedCameras } from 'vue-media-annotator/alignedView/alignedView';
import { provideAnnotator, LassoModeSymbol } from 'vue-media-annotator/provides';
import type { StitchedSide } from 'vue-media-annotator/stitchedStereo';

import {
  ImageAnnotator,
  VideoAnnotator,
  LargeImageAnnotator,
  LayerManager,
  useMediaController,
  useRegistrationNavigation,
  useAlignedNavigation,
  TrackList,
  FilterList,
} from 'vue-media-annotator/components';
import type { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import type { SetTimeFunc } from 'vue-media-annotator/use/useTimeObserver';
import { getResponseError, featureHasSegmentationPolygon } from 'vue-media-annotator/utils';

/* DIVE COMMON */
import PolygonBase from 'dive-common/recipes/polygonbase';
import HeadTail from 'dive-common/recipes/headtail';
import SegmentationPointClick from 'dive-common/recipes/segmentationpointclick';
import EditorMenu from 'dive-common/components/EditorMenu.vue';
import ConfidenceFilter from 'dive-common/components/ConfidenceFilter.vue';
import UserGuideButton from 'dive-common/components/UserGuideButton.vue';
import TypeSettingsPanel from 'dive-common/components/Types/TypeSettingsPanel.vue';
import TrackSettingsPanel from 'dive-common/components/TrackSettingsPanel.vue';
import TrackListColumnSettings from 'dive-common/components/TrackListColumnSettings.vue';
import TrackDetailsPanel from 'dive-common/components/TrackDetailsPanel.vue';
import ConfidenceSubsection from 'dive-common/components/ConfidenceSubsection.vue';
import AttributeSubsection from 'dive-common/components/Attributes/AttributesSubsection.vue';
import AttributeEditor from 'dive-common/components/Attributes/AttributeEditor.vue';
import DeleteControls from 'dive-common/components/DeleteControls.vue';
import type { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import ControlsContainer from 'dive-common/components/ControlsContainer.vue';
import Sidebar from 'dive-common/components/Sidebar.vue';
import BottomPanel from 'dive-common/components/BottomPanel.vue';
import { useModeManager, useSave, useLassoMode } from 'dive-common/use';
import useSegmentInterpolated, {
  framesBetween, interpolatedRange, SegmentFrameFunc,
} from 'dive-common/use/segmentation/useSegmentInterpolated';
import useFollowFrames from 'dive-common/use/segmentation/useFollowFrames';
import { recordSegmentationTime } from 'dive-common/use/segmentation/segmentationTiming';
import useSegmentAhead, { SegmentAheadSettings } from 'dive-common/use/segmentation/useSegmentAhead';
import { createAutoRegisterJobService, provideAutoRegisterJob } from 'dive-common/use/useAutoRegisterJob';
import type {
  StereoAnnotationCompleteParams,
  StereoAnnotationResetParams,
  StereoSegmentationFinalizeParams,
  NewAnnotationGeometryParams,
} from 'dive-common/use/useModeManager';
import clientSettingsSetup, { clientSettings, isStereoInteractiveModeEnabled } from 'dive-common/store/settings';
import {
  useApi, FrameImage, DatasetType, GlobalStyleSettings, DatasetStereoCalibration,
} from 'dive-common/apispec';
import { parentDatasetId } from 'dive-common/compositeDatasetId';
import { orderedMultiCamCameraNames } from 'dive-common/multicamDisplay';
import {
  buildAlignedTimeline, buildInverseAlignedIndex, computeGapSlots, TimelineResult,
} from 'dive-common/alignedTimeline';
import {
  computeOutputs,
  computeIsDefault,
  defaultImageEnhancements,
  effectiveImageEnhancements,
  ImageEnhancements,
  resolvePercentileStretchSupported,
  parseGirderHistogramResponse,
  girderHistogramToPercentileHistogram,
  PercentileHistogram,
  PercentileStretch,
} from 'vue-media-annotator/use/useImageEnhancements';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import context from 'dive-common/store/context';
import { MarkChangesPendingFilter } from 'vue-media-annotator/BaseFilterControls';
import TrackViewer from 'vue-media-annotator/components/track_3d_viewer/TrackViewer.vue';
import TrackViewerSettings from 'vue-media-annotator/components/track_3d_viewer/TrackViewerSettings.vue';
import TrackViewerSettingsStore from 'vue-media-annotator/components/track_3d_viewer/TrackViewerSettingsStore';
import { isStereo3dReady, hasStereo3dValues } from 'vue-media-annotator/components/track_3d_viewer/misc';
import GroupSidebarVue from './GroupSidebar.vue';
import MultiCamToolsVue from './MultiCamTools.vue';
import RegistrationToolsVue from './CameraRegistration/RegistrationTools.vue';
import MultiCamToolbar from './MultiCamToolbar.vue';
import AlignedViewToggle from './AlignedViewToggle.vue';
import Track3dViewerToggle from './Track3dViewerToggle.vue';
import PrimaryAttributeTrackFilter from './PrimaryAttributeTrackFilter.vue';
import SegmentInterpolated from './SegmentInterpolated.vue';
import SegmentAhead, { FramePreview } from './SegmentAhead.vue';
import UserSettingsDialog from './UserSettingsDialog.vue';
import UnsavedChangesDialog from './UnsavedChangesDialog.vue';

/** Longest stretch of annotation inserts before the load yields to the browser. */
const LOAD_SLICE_MS = 50;

// NativeVideoAnnotator talks to the desktop backend, so it is lazy-loaded and
// only fetched when a dataset has a nativeVideoPath (desktop only).
const NativeVideoAnnotator = defineAsyncComponent(
  () => import('vue-media-annotator/components/annotators/NativeVideoAnnotator.vue'),
);

export interface StereoViewLinkParams {
  camera: string;
  frameNum: number;
  point: [number, number];
}
export type StereoViewLinkFunc = (params: StereoViewLinkParams) => Promise<[number, number] | null>;

export interface ImageDataItem {
  url: string;
  filename: string;
}

const SIDEBAR_MODE_STORAGE_KEY = 'dive.viewer.sidebarMode';

export default defineComponent({
  components: {
    SegmentInterpolated,
    SegmentAhead,
    ControlsContainer,
    BottomPanel,
    DeleteControls,
    Sidebar,
    LayerManager,
    VideoAnnotator,
    NativeVideoAnnotator,
    ImageAnnotator,
    LargeImageAnnotator,
    ConfidenceFilter,
    UserGuideButton,
    UserSettingsDialog,
    UnsavedChangesDialog,
    EditorMenu,
    MultiCamToolbar,
    AlignedViewToggle,
    Track3dViewerToggle,
    TrackViewer,
    PrimaryAttributeTrackFilter,
    TrackList,
    FilterList,
    TypeSettingsPanel,
    TrackSettingsPanel,
    TrackListColumnSettings,
    TrackDetailsPanel,
    ConfidenceSubsection,
    AttributeSubsection,
    AttributeEditor,
  },
  props: {
    id: {
      type: String,
      required: true,
    },
    revision: {
      type: Number,
      default: undefined,
    },
    readOnlyMode: {
      type: Boolean,
      default: false,
    },
    /** Why the host forced read-only (e.g. a running pipeline, view-only access). */
    readOnlyReason: {
      type: String,
      default: '',
    },
    currentSet: {
      type: String,
      default: '',
    },
    comparisonSets: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    /** Label for annotations loaded from a scoring result or other preview. */
    annotationSourceLabel: {
      type: String,
      default: '',
    },
    /** Offer a control to return to the dataset's current annotations. */
    annotationSourceReturnable: {
      type: Boolean,
      default: false,
    },
    textQueryEnabled: {
      type: Boolean,
      default: false,
    },
    textQueryAvailable: {
      type: Boolean,
      default: false,
    },
    checkTextQueryAvailable: {
      type: Function as PropType<() => Promise<boolean>>,
      default: undefined,
    },
    /** Deep link: frame to seek to once the media is ready (e.g. from the review grid). */
    initialFrame: {
      type: Number as PropType<number | undefined>,
      default: undefined,
    },
    /** Deep link: track to select once annotations are loaded. */
    initialTrackId: {
      type: Number as PropType<number | undefined>,
      default: undefined,
    },
    /**
     * Where a point on one stereo camera lands on the other, using the loaded
     * stereo matcher; null when it cannot be found. Lets synchronised panning
     * follow the same object on both cameras.
     */
    stereoViewLink: {
      type: Function as PropType<StereoViewLinkFunc | undefined>,
      default: undefined,
    },
    /** Segments one interpolated frame; without it, gaps cannot be segmented. */
    segmentFrame: {
      type: Function as PropType<SegmentFrameFunc | undefined>,
      default: undefined,
    },
    /** Whether segmentFrame can read video frames that are not displayed. */
    segmentOffScreenVideo: {
      type: Boolean,
      default: true,
    },
    /** True while browser auto-populate (mask/points) is embedding or predicting. */
    autoPopulateBusy: {
      type: Boolean,
      default: false,
    },
    /** Live SAM status text during auto-populate. */
    autoPopulateStatus: {
      type: String as PropType<string | null>,
      default: null,
    },
  },

  emits: ['cancel-auto-populate', 'change-camera', 'large-image-warning', 'load-error', 'new-annotation-geometry', 'open-external-link', 'return-to-current-annotations', 'stereo-annotation-complete', 'stereo-annotation-reset', 'stereo-segmentation-finalize', 'stereo-track-linked', 'text-query-all-frames', 'text-query-init', 'text-query-submit', 'update:set'],
  setup(props, { emit }) {
    const { prompt, visible } = usePrompt();
    const loadError = ref('');
    const baseMulticamDatasetId = ref(null as string | null);
    const datasetId = toRef(props, 'id');
    const multiCamList: Ref<string[]> = ref(['singleCam']);
    const defaultCamera = ref('singleCam');
    const playbackComponent = ref(undefined as ComponentPublicInstance | undefined);
    const readonlyState = computed(() => props.readOnlyMode
    || props.revision !== undefined || !!(props.comparisonSets && props.comparisonSets.length));
    const readonlyReason = computed(() => {
      if (props.revision !== undefined) return 'Viewing a previous revision';
      if (props.comparisonSets && props.comparisonSets.length) return 'Comparing annotation sets';
      return props.readOnlyReason;
    });
    const sets: Ref<string[]> = ref([]);
    const displayComparisons = ref(props.comparisonSets.length
      ? props.comparisonSets.slice(0, 1) : props.comparisonSets);
    const selectedSet = ref('');
    // Created before useMediaController / provideAnnotator so both share one flag.
    const segmentationCursorLoading = ref(false);
    const {
      aggregateController,
      onResize,
      preserveViews,
      clear: mediaControllerClear,
      setAlignedFrameResolver,
      setResetZoomOverride,
    } = useMediaController({ segmentationCursorLoading });
    const { time, updateTime, initialize: initTime } = useTimeObserver();
    const imageData = ref({ singleCam: [] } as Record<string, FrameImage[]>);
    const rawImageData = ref({ singleCam: [] } as Record<string, FrameImage[]>);
    const datasetType: Ref<DatasetType> = ref('image-sequence');
    const cameraTypesByCamera: Ref<Record<string, DatasetType>> = ref({});
    const datasetName = ref('');
    const subType = ref(null as string | null);
    const saveInProgress = ref(false);
    const videoUrl: Ref<Record<string, string>> = ref({});
    const nativeVideoPath: Ref<Record<string, string>> = ref({});
    // Desktop datasets imported with native playback decode frames on demand.
    const usesNativePlayback = computed(() => Object.keys(nativeVideoPath.value).length > 0);
    const stitchedSideByCamera: Ref<Record<string, StitchedSide>> = ref({});
    const {
      loadDetections, loadConfig, saveConfig, getTiles, getTileURL, getTileHistogram,
      loadGlobalStyleSettings, saveGlobalStyleSettings,
      getPipelineList, runPipeline, watchPipelineJob, getDatasetCalibration,
    } = useApi();
    const progress = reactive({
      // Loaded flag prevents annotator window from populating
      // with stale data from props, for example if a persistent store
      // like vuex is used to drive them.
      loaded: false,
      // Tracks loaded
      progress: 0,
      // Total tracks
      total: 0,
    });
    /**
     * Global aligned-timeline resolution (SEAL feature 5, Phase II): only
     * engages when every camera in a multicam dataset has a timestamp on
     * every frame (see alignedTimeline.ts's canAlign). Otherwise -- including
     * always for singleCam datasets -- playback falls back to today's exact
     * positional (broadcast-same-index) behavior via useMediaController.ts.
     */
    const alignedTimeline = computed<TimelineResult>(() => {
      if (!progress.loaded || multiCamList.value.length < 2) {
        return { aligned: false };
      }
      // Only consider cameras that are actually part of this dataset:
      // imageData could retain keys from before the load (e.g. the initial
      // 'singleCam' entry), and a single leftover empty camera would make
      // canAlign() disqualify the whole dataset.
      const camerasFrames: Record<string, FrameImage[]> = {};
      multiCamList.value.forEach((camera) => {
        camerasFrames[camera] = imageData.value[camera] ?? [];
      });
      return buildAlignedTimeline(camerasFrames);
    });
    // Serialized shape of the currently installed timeline. The computed
    // re-evaluates whenever any camera's imageData array identity changes --
    // including pure display-URL swaps (e.g. the percentile-stretch remap)
    // that don't alter timestamps at all. Installing a new resolver re-seeks
    // every camera (a visible reload/blank flash), so skip the reinstall
    // when the slot structure is unchanged.
    let installedTimelineKey: string | null = null;
    watch(alignedTimeline, (result) => {
      const timelineKey = result.aligned ? JSON.stringify(result.slots) : null;
      if (timelineKey === installedTimelineKey) {
        return;
      }
      installedTimelineKey = timelineKey;
      if (result.aligned) {
        const inverseIndex = buildInverseAlignedIndex(result.slots);
        setAlignedFrameResolver({
          slotCount: computed(() => result.slots.length),
          frameRate: time.frameRate,
          resolveSlot: (f) => result.slots[f] ?? {},
          resolveGlobalSlot: (camera, localFrame) => inverseIndex[camera]?.get(localFrame),
          gapSlots: computed(() => computeGapSlots(result.slots)),
        });
      } else {
        setAlignedFrameResolver(null);
      }
    }, { immediate: true });
    const controlsRef = ref();
    const controlsHeight = ref(0);
    const controlsCollapsed = ref(false);
    const editorMenuRef = ref();

    /**
     * Forward text query service ready status to EditorMenu
     * Called by ViewerLoader when text query service initialization completes
     */
    function onTextQueryServiceReady(success: boolean, error?: string) {
      if (editorMenuRef.value?.onTextQueryServiceReady) {
        editorMenuRef.value.onTextQueryServiceReady(success, error);
      }
    }

    /**
     * Forward a single-frame text query submission to the platform handler,
     * injecting the current frame number the query should run against.
     */
    function onTextQuerySubmit(
      payload: { text: string; boxThreshold: number; replaceExisting?: boolean },
    ) {
      emit('text-query-submit', {
        ...payload,
        frameNum: aggregateController.value.frame.value,
      });
    }

    const sideBarCollapsed = ref(false);
    // Sidebar mode: 'left', 'bottom', or 'collapsed'
    const getInitialSidebarMode = (): 'left' | 'bottom' | 'collapsed' => {
      const defaultMode = clientSettings.layoutSettings.sidebarPosition as 'left' | 'bottom' | 'collapsed';
      if (typeof window === 'undefined') {
        return defaultMode;
      }
      try {
        const saved = window.localStorage.getItem(SIDEBAR_MODE_STORAGE_KEY);
        if (saved === 'left' || saved === 'bottom' || saved === 'collapsed') {
          return saved;
        }
      } catch {
        // Ignore localStorage read failures and use default.
      }
      return defaultMode;
    };
    const sidebarMode = ref<'left' | 'bottom' | 'collapsed'>(getInitialSidebarMode());
    // Right panel view in bottom mode: 'filters' or 'details'
    const bottomRightPanelView = ref<'filters' | 'details'>('filters');
    const toggleBottomRightPanel = () => {
      bottomRightPanelView.value = bottomRightPanelView.value === 'filters' ? 'details' : 'filters';
    };
    const cycleSidebarMode = () => {
      if (sidebarMode.value === 'left') {
        sidebarMode.value = 'bottom';
        clientSettings.layoutSettings.sidebarPosition = 'bottom';
      } else if (sidebarMode.value === 'bottom') {
        sidebarMode.value = 'collapsed';
        // Keep setting as 'bottom' when collapsed (collapsed is a temporary state)
      } else {
        sidebarMode.value = 'left';
        clientSettings.layoutSettings.sidebarPosition = 'left';
      }
    };
    const sidebarModeIcon = computed(() => {
      if (sidebarMode.value === 'left') return 'mdi-page-layout-sidebar-left';
      if (sidebarMode.value === 'bottom') return 'mdi-page-layout-footer';
      return 'mdi-checkbox-blank-outline';
    });
    const sidebarModeTooltip = computed(() => {
      if (sidebarMode.value === 'left') return 'Sidebar: Left (click to cycle)';
      if (sidebarMode.value === 'bottom') return 'Sidebar: Bottom (click to cycle)';
      return 'Sidebar: Hidden (click to cycle)';
    });
    const showUserSettingsDialog = ref(false);

    // When the Camera Registration panel opens, minimize the workspace chrome
    // to give the picking view more room: hide the type-filter sidebar,
    // whichever side it is on. Bottom especially -- it competes for the same
    // vertical room the two picking panes want. The bottom controls
    // deliberately stay as they are -- the timeline hosts the
    // registration-frame marker row, which is most useful exactly while this
    // panel is open. This is a soft default -- the normal sidebar toggle
    // still works while registering -- and whatever layout the user had
    // before is restored on close.
    const registrationActive = computed(() => context.state.active === RegistrationToolsVue.name);
    let preRegistrationSidebarMode: 'left' | 'bottom' | 'collapsed' | null = null;
    watch(registrationActive, (active) => {
      if (active) {
        preRegistrationSidebarMode = sidebarMode.value;
        sidebarMode.value = 'collapsed';
      } else if (preRegistrationSidebarMode !== null) {
        sidebarMode.value = preRegistrationSidebarMode;
        preRegistrationSidebarMode = null;
      }
    });

    // 'bottom' renders the camera panes in a different template branch than
    // 'left'/'collapsed', so switching between them remounts every annotator
    // on a fresh, fit-to-image map. Snapshot the views first (pre-flush, while
    // the old maps still exist) so the remounted panes reopen where they were.
    watch(sidebarMode, (mode, previous) => {
      if ((mode === 'bottom') !== (previous === 'bottom')) {
        preserveViews();
      }
    }, { flush: 'pre' });

    watch(sidebarMode, (mode) => {
      if (mode === 'left' || mode === 'bottom') {
        clientSettings.layoutSettings.sidebarPosition = mode;
      }
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem(SIDEBAR_MODE_STORAGE_KEY, mode);
        } catch {
          // Ignore localStorage write failures.
        }
      }
    }, { immediate: true });

    const progressValue = computed(() => {
      if (progress.total > 0 && (progress.progress !== progress.total)) {
        return Math.round((progress.progress / progress.total) * 100);
      }
      return 0;
    });

    /**
     * Annotation window style source based on value of timeline visualization
     */
    const colorBy = computed(() => {
      if (controlsRef.value?.currentView === 'Groups') {
        return 'group';
      }
      return 'track';
    });

    const {
      save: saveToServer,
      markChangesPending: markSaveChangesPending,
      discardChanges,
      pendingSaveCount,
      addCamera: addSaveCamera,
      removeCamera: removeSaveCamera,
    } = useSave(datasetId, readonlyState);

    let annotationHistory: AnnotationHistory | undefined;
    /** Bumped on every annotation edit; tracks themselves are not reactive. */
    const annotationRevision = ref(0);
    /**
     * Whether any detection carries a 3D position the Track 3D Viewer can plot.
     * Scanned in full once per load, then only the edited track is checked, so
     * a stereo measurement made in the annotator offers the viewer at once.
     */
    const tracksHaveStereo3dValues = ref(false);
    const markChangesPending: typeof markSaveChangesPending = (change) => {
      markSaveChangesPending(change);
      annotationRevision.value += 1;
      if (!tracksHaveStereo3dValues.value && change?.track
        && hasStereo3dValues([change.track])) {
        tracksHaveStereo3dValues.value = true;
      }
      if (change && change.action !== 'meta' && (change.track || change.group)) {
        annotationHistory?.record({
          ...change, action: change.action, cameraName: change.cameraName ?? 'singleCam',
        });
      }
    };

    const {
      imageEnhancements,
      imageEnhancementsByCamera,
      percentileStretchSupported,
      percentileHistogram,
      percentileHistogramLoading,
      setImageEnhancements,
      setSVGFilters,
      setPercentileStretchSupported,
      setPercentileHistogram,
      setPercentileHistogramLoading,
    } = useImageEnhancements();

    const isDesktopApp = typeof window !== 'undefined' && 'diveDesktop' in window;
    const supportsLargeImageTileStretch = !!getTileHistogram;
    const percentileStretchSupportedByCamera: Ref<Record<string, boolean>> = ref({});

    function cameraSupportsPercentileStretch(camera: string): boolean {
      return percentileStretchSupportedByCamera.value[camera] ?? false;
    }

    function syncPercentileStretchSupported(camera: string) {
      setPercentileStretchSupported(cameraSupportsPercentileStretch(camera));
    }

    const segmentationRecipe = new SegmentationPointClick();
    // Spinner while loading or predicting; CPU work runs in ORT's wasm proxy
    // worker so the main thread can keep painting and handling Esc/Cancel.
    watch(
      () => segmentationRecipe.loading.value || segmentationRecipe.predicting.value,
      (busy) => { segmentationCursorLoading.value = busy; },
      { immediate: true },
    );
    const recipes = [
      new PolygonBase(),
      new HeadTail(),
      segmentationRecipe,
    ];

    // Vuetify 4 has no injectable instance on desktop; StyleManager only reads the theme.
    const vuetify = { theme: useTheme() };
    const trackStyleManager = new StyleManager({ markChangesPending, vuetify });
    const groupStyleManager = new StyleManager({ markChangesPending, vuetify });

    /**
     * Shared (cross-dataset) color/style overrides. When the "shared" color
     * scope is enabled, these are loaded for every dataset and overlaid on top
     * of the dataset's own styling, and any style the user edits is mirrored
     * back so the same colors follow them to every sequence.
     */
    const globalTypeStyles: Ref<Record<string, CustomStyle>> = ref({});
    const globalGroupStyles: Ref<Record<string, CustomStyle>> = ref({});
    /** Dataset-only styles from the last load, used to re-merge after shared-style edits. */
    const datasetTypeStyles: Ref<Record<string, CustomStyle>> = ref({});
    const datasetGroupStyles: Ref<Record<string, CustomStyle>> = ref({});
    const sharedColorsEnabled = () => (
      clientSettings.typeSettings.colorScope !== 'dataset' && !!saveGlobalStyleSettings
    );
    /**
     * Mirror the managers' current overrides into the in-memory shared store
     * immediately. Must run at edit time (not inside the debounced write): if
     * we waited until persist fired, a dataset switch could replace
     * customStyles via populateTypeStyles and drop the user's edit.
     * Optionally retag a single edited key with the current dataset as source.
     */
    function mirrorCurrentStylesToGlobal(change?: {
      type: string;
      action: 'update' | 'delete' | 'rename';
      newType?: string;
      kind?: 'type' | 'group';
    }) {
      if (!sharedColorsEnabled()) {
        return;
      }
      globalTypeStyles.value = {
        ...globalTypeStyles.value, ...trackStyleManager.customStyles.value,
      };
      globalGroupStyles.value = {
        ...globalGroupStyles.value, ...groupStyleManager.customStyles.value,
      };
      if (!change || change.action === 'delete') {
        return;
      }
      const key = change.action === 'rename' ? change.newType : change.type;
      if (!key) {
        return;
      }
      const store = change.kind === 'group' ? globalGroupStyles : globalTypeStyles;
      const existing = store.value[key];
      if (!existing) {
        return;
      }
      store.value = {
        ...store.value,
        [key]: {
          ...existing,
          sourceDatasetId: datasetId.value,
          sourceDatasetName: datasetName.value || existing.sourceDatasetName,
        },
      };
    }
    /** Debounced I/O only — reads the already-mirrored global* refs. */
    function persistGlobalStyles() {
      if (!sharedColorsEnabled() || !saveGlobalStyleSettings) {
        return;
      }
      saveGlobalStyleSettings({
        customTypeStyling: globalTypeStyles.value,
        customGroupStyling: globalGroupStyles.value,
      });
    }
    const scheduleGlobalStylePersist = debounce(persistGlobalStyles, 500);
    function onStyleEdit(change?: {
      type: string;
      action: 'update' | 'delete' | 'rename';
      newType?: string;
    }, kind: 'type' | 'group' = 'type') {
      mirrorCurrentStylesToGlobal(change ? { ...change, kind } : undefined);
      scheduleGlobalStylePersist();
    }
    /**
     * Apply edits from the Saved Styles manager so the open dataset picks them
     * up without a reload. Shared scope re-merges dataset + shared; otherwise
     * only the in-memory shared store is updated for the next shared-scope use.
     */
    function onGlobalStylesChange(settings: GlobalStyleSettings) {
      globalTypeStyles.value = settings.customTypeStyling ?? {};
      globalGroupStyles.value = settings.customGroupStyling ?? {};
      if (!sharedColorsEnabled()) {
        return;
      }
      trackStyleManager.populateTypeStyles({
        ...datasetTypeStyles.value,
        ...globalTypeStyles.value,
      });
      groupStyleManager.populateTypeStyles({
        ...datasetGroupStyles.value,
        ...globalGroupStyles.value,
      });
    }
    trackStyleManager.onStyleEdit = (change) => onStyleEdit(change, 'type');
    groupStyleManager.onStyleEdit = (change) => onStyleEdit(change, 'group');

    const cameraStore = new CameraStore({ markChangesPending });
    const trackViewerSettingsStore = new TrackViewerSettingsStore();
    const annotationUndo = new AnnotationHistory(cameraStore);
    annotationHistory = annotationUndo;
    function runAnnotationOperation<T>(operation: () => Promise<T>) {
      return annotationUndo.run(operation);
    }
    const isMultiCameraDataset = computed(() => multiCamList.value.length > 1);

    /**
     * Aligned view (SEAL-TK features 2 + 3): when every non-reference camera
     * has a usable transform into the reference camera's space, the user may
     * warp displays and link pan/zoom across all cameras during normal
     * review. Reference camera = the Reference Camera chosen at import
     * (stored as defaultDisplay), falling back to the first camera in
     * display order. Transforms come from the registration store's pair
     * homographies (picked in-app via the Camera Registration panel, or loaded
     * from a registration file or the dataset's saved meta), composed
     * through the pair graph -- the single registration the panel edits and
     * saves is exactly what the Align button applies.
     *
     * Store instances are always created (provideAnnotator runs before
     * loadData resolves), but watches, aligned navigation, and metadata
     * hydration only run for multicamera datasets.
     */
    const cameraRegistration = new CameraRegistrationStore();
    const alignedView = new AlignedViewStore();
    const referenceCamera = computed(() => {
      const cams = multiCamList.value;
      if (cams.length < 2) {
        return null;
      }
      return cams.includes(defaultCamera.value) ? defaultCamera.value : cams[0];
    });
    function resetMulticamAlignment() {
      alignedView.setEnabled(false);
      alignedView.setTransforms(null, null);
      alignedView.setRegistrationProgress(null);
      cameraRegistration.hydrate();
    }
    // Keep the registration store's current frame in sync so newly picked
    // points are stamped with the image pair they were picked on.
    watch(() => aggregateController.value.frame.value, (frameNum) => {
      cameraRegistration.currentFrame.value = frameNum;
    }, { immediate: true });
    /**
     * Publish the frame/image bridge the registration store resolves
     * observation identities with: image-sequence cameras resolve to real
     * file names; video cameras resolve to stable frame://N pseudo-names so
     * the persisted schema stays uniform across media types. Frames resolve
     * in each camera's own local frame space.
     */
    function publishRegistrationFrameResolver() {
      cameraRegistration.setFrameResolver({
        currentImageName: (camera: string) => {
          let cameraFrame: number;
          try {
            cameraFrame = aggregateController.value.getController(camera).frame.value;
          } catch {
            cameraFrame = aggregateController.value.frame.value;
          }
          return imageData.value[camera]?.[cameraFrame]?.filename
            ?? `frame://${cameraFrame}`;
        },
        frameForImage: (camera: string, imageName: string) => {
          const pseudo = /^frame:\/\/(\d+)$/.exec(imageName);
          if (pseudo) {
            return Number(pseudo[1]);
          }
          const images = imageData.value[camera];
          if (!images || !images.length) {
            return null;
          }
          const index = images.findIndex((image) => image.filename === imageName);
          return index >= 0 ? index : null;
        },
      });
    }

    const alignedResolution = computed(() => {
      if (!isMultiCameraDataset.value) {
        return null;
      }
      const reference = referenceCamera.value;
      if (reference === null) {
        return null;
      }
      const toReference = resolveToReferenceTransforms(
        multiCamList.value,
        reference,
        cameraRegistration.homographies.value,
      );
      return toReference ? { reference, toReference } : null;
    });
    // Publish how much of the rig resolves so UI outside the viewer core
    // (e.g. the import menu's "Import to all cameras" checkbox) shows the
    // same "N/M cameras ready" status as the Align View toggle.
    const registrationProgress = computed(() => {
      if (!isMultiCameraDataset.value) {
        return null;
      }
      const cams = multiCamList.value;
      const reference = referenceCamera.value;
      if (reference === null) {
        return null;
      }
      const unresolved = unresolvedCameras(cams, reference, cameraRegistration.homographies.value);
      return { registered: cams.length - unresolved.length, total: cams.length };
    });
    watch([alignedResolution, referenceCamera], ([resolution, reference]) => {
      if (!isMultiCameraDataset.value) {
        return;
      }
      alignedView.setTransforms(
        reference,
        resolution?.toReference ?? null,
      );
    }, { immediate: true });
    watch(registrationProgress, (progressVal) => {
      if (!isMultiCameraDataset.value) {
        return;
      }
      alignedView.setRegistrationProgress(progressVal);
    }, { immediate: true });
    /**
     * Camera panes currently displayed. While the Camera Registration panel is
     * open with an active pair on a 3+ camera dataset, only the pair's two
     * panes show, so the left/right alignment flow reads without unrelated
     * panes in between (regardless of whether Edit points is toggled on).
     * Panes are hidden (v-show), not unmounted, so their viewers keep state.
     */
    const displayedCameras = computed(() => {
      const pair = cameraRegistration.activePair.value;
      if (registrationActive.value && pair) {
        const pairCameras = multiCamList.value.filter(
          (camera) => camera === pair.camA || camera === pair.camB,
        );
        if (pairCameras.length === 2) {
          return pairCameras;
        }
      }
      return multiCamList.value;
    });
    watch(displayedCameras, async () => {
      // Hidden/shown siblings change the remaining panes' sizes; resize the
      // geojs maps once the DOM has settled.
      await nextTick();
      handleResize();
    });
    // This context for removal
    const removeGroups = (id: AnnotationId) => {
      cameraStore.removeGroups(id);
    };
    const removeTypes = (id: AnnotationId, types: string[]) => cameraStore.removeTypes(id, types);
    const setGroupType = (
      id: AnnotationId,
      newType: string,
      confidenceVal?: number,
      currentType?: string,
    ) => {
      cameraStore.setGroupType(id, newType, confidenceVal, currentType);
    };
    const removeGroupTypes = (id: AnnotationId, types: string[]) => (
      cameraStore.removeGroupTypes(id, types)
    );
    const getTrackProjection = (id: AnnotationId) => cameraStore.getTrackProjection(id);
    const groupFilters = new GroupFilterControls({
      sorted: cameraStore.sortedGroups,
      markChangesPending: (markChangesPending as MarkChangesPendingFilter),
      remove: removeGroups,
      setGroupType,
      removeTypes: removeGroupTypes,
    });

    // This context for removal
    const removeTracks = (id: AnnotationId) => {
      cameraStore.removeTracks(id);
    };
    const trackFilters = new TrackFilterControls({
      sorted: cameraStore.sortedTracks,
      remove: removeTracks,
      removeMany: (ids) => cameraStore.removeMany(ids),
      markChangesPending: (markChangesPending as MarkChangesPendingFilter),
      lookupGroups: cameraStore.lookupGroups.bind(cameraStore),
      getTracks: (track: AnnotationId) => cameraStore.getTrackAll(track),
      renameTrackPair: (id, currentType, newType) => (
        cameraStore.renameTrackPair(id, currentType, newType)
      ),
      groupFilterControls: groupFilters,
      removeTypes,
    });

    clientSettingsSetup(trackFilters.allTypes);

    const lassoMode = useLassoMode();
    provide(LassoModeSymbol, lassoMode);

    // Auto-register job bridge for the Camera Registration panel: picks an
    // even spread of frames, launches the utility_align_cameras pipe
    // over exactly those frames, and refreshes the registration store when
    // the merged result lands in the dataset meta. Availability is "is the
    // align pipe in the pipeline list" -- truthful on both platforms because
    // the add-on pack installs the pipes together with the matcher weights.
    const autoRegisterJob = createAutoRegisterJobService({
      datasetId,
      cameras: multiCamList,
      frameCount: (camera: string) => {
        const images = imageData.value[camera];
        if (images && images.length) {
          return images.length;
        }
        try {
          return aggregateController.value.getController(camera).maxFrame.value + 1;
        } catch {
          return 0;
        }
      },
      timestampsFor: (camera: string) => {
        const images = imageData.value[camera];
        if (!images || !images.length
          || !images.some((image) => image.timestamp !== undefined)) {
          return null;
        }
        return images.map((image) => image.timestamp);
      },
      // Register through the same timeline playback uses, so a candidate
      // "frame" is one capture across the rig rather than one index reused on
      // cameras that may have dropped different frames.
      alignedSlots: () => {
        const result = alignedTimeline.value;
        return result.aligned ? result.slots : null;
      },
      resolveImagePaths: async (camera: string, frames: number[]) => {
        const images = imageData.value[camera];
        return frames.map((frameNum) => images?.[frameNum]?.filename ?? `frame://${frameNum}`);
      },
      getPipelineList,
      runPipeline,
      // Only platforms that can report job state supply this; without it the
      // service falls back to watching the dataset for the job's output.
      watchJob: watchPipelineJob,
      loadMetadata: loadConfig,
      registration: cameraRegistration,
      saveRegistration,
      confirmReload: () => prompt({
        title: 'Auto Register Finished',
        text: 'The auto-register job finished, but this registration has '
          + 'unsaved edits. Load the job results (replacing the unsaved '
          + 'edits)?',
        positiveButton: 'Load results',
        negativeButton: 'Keep my edits',
        confirm: true,
      }),
    });
    provideAutoRegisterJob(autoRegisterJob);
    onBeforeUnmount(() => autoRegisterJob.dispose());

    // Linked panning: with camera controls synchronised and auto-compute on,
    // the other pane recentres on where this pane's centre is on its camera.
    const stereoViewLinkResolver = async (camera: string, point: [number, number]) => {
      if (!props.stereoViewLink) return null;
      let frameNum: number;
      try {
        frameNum = aggregateController.value.getController(camera).frame.value;
      } catch {
        return null;
      }
      return props.stereoViewLink({ camera, frameNum, point });
    };
    watch(
      [
        () => clientSettings.stereoSettings.autoComputeOtherCamera,
        () => props.stereoViewLink,
        () => multiCamList.value.length,
      ],
      ([autoCompute, link, cameras]) => {
        aggregateController.value.setViewLinkResolver(
          autoCompute && link && cameras === 2 ? stereoViewLinkResolver : null,
        );
      },
      { immediate: true },
    );

    // Provides wrappers for actions to integrate with settings
    const {
      linkingState,
      linkingTrack,
      linkingCamera,
      multiSelectList,
      multiSelectActive,
      selectedFeatureHandle,
      selectedFeatureHandles,
      selectedTrackId,
      editingMultiTrack,
      editingGroupId,
      handler,
      editingMode,
      editingDetails,
      visibleModes,
      selectedKey,
      placingLinePoint,
      loneLinePoint,
      selectedCamera,
      editingTrack,
      segmentationPoints,
    } = useModeManager({
      recipes,
      trackFilterControls: trackFilters,
      groupFilterControls: groupFilters,
      cameraStore,
      aggregateController,
      readonlyState,
      alignedView,
      isStereoscopicDataset: computed(() => subType.value === 'stereo'),
      lassoModeActive: lassoMode.lassoModeActive,
      lassoDrawing: lassoMode.lassoDrawing,
      onStereoAnnotationComplete: (params: StereoAnnotationCompleteParams) => {
        emit('stereo-annotation-complete', params);
      },
      onStereoAnnotationReset: (params: StereoAnnotationResetParams) => {
        emit('stereo-annotation-reset', params);
      },
      onNewAnnotationGeometry: (params: NewAnnotationGeometryParams) => {
        emit('new-annotation-geometry', params);
      },
      onStereoSegmentationFinalize: (params?: StereoSegmentationFinalizeParams) => {
        emit('stereo-segmentation-finalize', params);
      },
    });

    // Segmenting the frames interpolated between two keyframes: only ever on
    // request, since it can take long and turns those frames into keyframes.
    const segmentInterpolated = useSegmentInterpolated();
    function dependOnAnnotations() {
      return annotationRevision.value;
    }
    /** A camera's own frame; it can differ from the global one on an aligned timeline. */
    function cameraFrame(camera: string) {
      try {
        return aggregateController.value.getController(camera).frame.value;
      } catch {
        return time.frame.value; // that camera has not mounted yet
      }
    }
    const segmentGapCamera = ref('');
    const followSegmentGap = useFollowFrames(
      () => cameraFrame(segmentGapCamera.value || selectedCamera.value),
      (frame) => aggregateController.value.seekCameraFrame(segmentGapCamera.value, frame),
    );
    // Working on another track means the view is needed elsewhere.
    watch(selectedTrackId, followSegmentGap.stop);
    const segmentGapCameraType = computed(() => (
      cameraTypesByCamera.value[selectedCamera.value] ?? datasetType.value));
    const segmentGap = computed((previous?: [number, number] | null): [number, number] | null => {
      dependOnAnnotations();
      if (!props.segmentFrame || !progress.loaded || readonlyState.value || linkingState.value
        || multiSelectActive.value || editingGroupId.value !== null || selectedTrackId.value === null
        || segmentGapCameraType.value === 'large-image') return null;
      const range = interpolatedRange(
        cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value),
        cameraFrame(selectedCamera.value),
      );
      // The same array while the gap is the same, so scrubbing through it renders nothing.
      return range && previous && range.join() === previous.join() ? previous : range;
    });
    const offScreenVideoUnavailable = computed(() => (!props.segmentOffScreenVideo && segmentGapCameraType.value === 'video'
      ? 'Video frames that are not displayed cannot be segmented in the browser. Use DIVE Desktop, or an image sequence.' : ''));
    // Assigned once "Segment ahead" is set up below; the two runs never overlap.
    const segmentAheadRunning = ref(false);
    const segmentGapUnavailable = computed(() => offScreenVideoUnavailable.value
      || (segmentAheadRunning.value ? 'Wait for "Segment ahead" to finish, or cancel it.' : ''));
    /** What a run stores follows the auto-populate settings; with both off, a mask. */
    const segmentGapStores = computed(() => {
      const { autoPopulateMask, autoPopulatePoints } = clientSettings.trackSettings.newTrackSettings;
      return { mask: autoPopulateMask || !autoPopulatePoints, points: autoPopulatePoints };
    });
    async function startSegmentGap({ range, step }: { range: [number, number]; step: number }) {
      if (!props.segmentFrame || selectedTrackId.value === null) return;
      const camera = selectedCamera.value;
      const trackId = selectedTrackId.value;
      const undoGroup = {};
      segmentGapCamera.value = camera;
      followSegmentGap.start();
      const result = await segmentInterpolated.run(
        { camera, trackId, frames: framesBetween(range, step) },
        () => cameraStore.getPossibleTrack(trackId, camera),
        props.segmentFrame,
        { ...segmentGapStores.value, write: (apply) => annotationUndo.grouped(undoGroup, apply) },
        followSegmentGap.show,
      );
      if (!segmentInterpolated.progress.value) {
        followSegmentGap.stop();
        segmentGapCamera.value = '';
      }
      if (!result?.failed) return;
      await prompt({
        title: 'Segment interpolated frames',
        text: [
          `Segmented ${result.segmented} of ${result.total} frames on track ${trackId}; ${result.failed} failed.`,
          ...(result.gaveUp ? ['Stopped because several frames in a row failed.'] : []),
          `Last error: ${result.lastError}`,
        ],
        positiveButton: 'OK',
      });
    }
    // Nothing may be written to annotations being replaced, or made read-only.
    watch([() => progress.loaded, readonlyState], () => segmentInterpolated.cancel());
    onBeforeUnmount(segmentInterpolated.cancel);

    // Following a track's annotation forward, each frame prompted from the
    // centroid of the annotation on the frame before.
    const segmentAheadRun = useSegmentAhead();
    watch(() => !!segmentAheadRun.progress.value, (running) => { segmentAheadRunning.value = running; });
    const segmentAheadCamera = ref('');
    const followSegmentAhead = useFollowFrames(
      () => cameraFrame(segmentAheadCamera.value || selectedCamera.value),
      (frame) => aggregateController.value.seekCameraFrame(segmentAheadCamera.value, frame),
    );
    watch(selectedTrackId, followSegmentAhead.stop);
    /** Whether the tool shows at all: a track is selected and segmentation is possible. */
    const segmentAheadShown = computed(() => !!props.segmentFrame && progress.loaded && !readonlyState.value
      && !linkingState.value && !multiSelectActive.value && editingGroupId.value === null
      && selectedTrackId.value !== null && segmentGapCameraType.value !== 'large-image');
    /** The frame to start from, when the selected track has an annotation on it. */
    const segmentAheadStart = computed((): number | null => {
      dependOnAnnotations();
      if (!segmentAheadShown.value || selectedTrackId.value === null) return null;
      const frame = cameraFrame(selectedCamera.value);
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      return track?.getFeature(frame)[0] ? frame : null;
    });
    const segmentAheadLastFrame = computed(() => {
      const camera = selectedCamera.value;
      const images = imageData.value[camera];
      if (images?.length) return images.length - 1;
      try {
        return aggregateController.value.getController(camera).maxFrame.value;
      } catch {
        return aggregateController.value.maxFrame.value;
      }
    });
    // Unlike "Segment gap", a run ahead goes one frame at a time with the view
    // following, so a video frame the browser cannot read off screen is shown first.
    const segmentAheadUnavailable = computed(() => {
      if (segmentInterpolated.progress.value) return 'Wait for "Segment gap" to finish, or cancel it.';
      if (segmentAheadStart.value !== null && segmentAheadStart.value >= segmentAheadLastFrame.value) {
        return 'This is the last frame: there are no frames ahead to segment.';
      }
      return '';
    });
    const segmentAheadShowsFrames = computed(() => !props.segmentOffScreenVideo && segmentGapCameraType.value === 'video');
    const pauseFor = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });
    /** How long to wait for the player to land on a frame before segmenting it anyway. */
    const SHOW_FRAME_TIMEOUT_MS = 5000;
    /** Puts the frame on screen, where the browser can read it, and waits for it to load. */
    const segmentDisplayedFrame = (segmentFrame: SegmentFrameFunc): SegmentFrameFunc => async (params, options) => {
      if (!followSegmentAhead.following.value) followSegmentAhead.start();
      followSegmentAhead.show(params.frameNum);
      const waitUntil = Date.now() + SHOW_FRAME_TIMEOUT_MS;
      while (cameraFrame(params.camera) !== params.frameNum && Date.now() < waitUntil && !options.cancelled()) {
        // eslint-disable-next-line no-await-in-loop
        await pauseFor(50);
      }
      for (let attempt = 0; ; attempt += 1) {
        // Cancelled while the frame was being shown: segmenting it would be wasted.
        if (options.cancelled()) return 'changed';
        try {
          // Only the segmentation counts towards the estimates, not showing the frame.
          const started = performance.now();
          // eslint-disable-next-line no-await-in-loop
          const status = await segmentFrame(params, options);
          if (status === 'applied') recordSegmentationTime(performance.now() - started);
          return status;
        } catch (err) {
          // The video is still decoding the frame it was moved to.
          const loading = /not ready/i.test(err instanceof Error ? err.message : String(err));
          if (!loading || options.cancelled() || attempt >= 20) throw err;
          // eslint-disable-next-line no-await-in-loop
          await pauseFor(150);
        }
      }
    };
    function segmentAheadPreview(frame: number): FramePreview | null {
      const camera = selectedCamera.value;
      const image = imageData.value[camera]?.[frame];
      if (image?.url) return { kind: 'image', url: image.url };
      const url = videoUrl.value[camera];
      const fps = time.frameRate.value;
      if (url && Number.isFinite(fps) && fps > 0) return { kind: 'video', url, time: (frame + 0.5) / fps };
      return null;
    }
    /** What the wand's hover menu offers: nothing while running or without an annotation here. */
    const segmentAheadMenu = computed(() => (segmentAheadStart.value === null || segmentAheadRun.progress.value
      ? null : { ready: !segmentAheadUnavailable.value, reason: segmentAheadUnavailable.value }));
    /** "Segment gap" on the wand's hover menu, while the current frame is in a gap. */
    const segmentGapMenu = computed(() => {
      if (!segmentGap.value || segmentInterpolated.progress.value) return null;
      const [start, end] = segmentGap.value;
      return {
        ready: !segmentGapUnavailable.value,
        reason: segmentGapUnavailable.value,
        description: `Segment the ${framesBetween(segmentGap.value).length} interpolated frame(s) between keyframes ${start} and ${end}`,
      };
    });
    const segmentGapControls = ref<InstanceType<typeof SegmentInterpolated> | null>(null);
    function openSegmentGap() {
      segmentGapControls.value?.show();
    }
    const segmentAheadControls = ref<InstanceType<typeof SegmentAhead> | null>(null);
    function openSegmentAhead() {
      segmentAheadControls.value?.show();
    }
    function seekSegmentAhead(frame: number) {
      aggregateController.value.seekCameraFrame(selectedCamera.value, frame);
    }
    async function startSegmentAhead(settings: SegmentAheadSettings) {
      if (!props.segmentFrame || selectedTrackId.value === null || segmentInterpolated.progress.value) return;
      const camera = selectedCamera.value;
      const trackId = selectedTrackId.value;
      const undoGroup = {};
      segmentAheadCamera.value = camera;
      followSegmentAhead.start();
      const result = await segmentAheadRun.run(
        { camera, trackId, ...settings },
        () => cameraStore.getPossibleTrack(trackId, camera),
        segmentAheadShowsFrames.value ? segmentDisplayedFrame(props.segmentFrame) : props.segmentFrame,
        {
          ...segmentGapStores.value,
          write: (apply) => annotationUndo.grouped(undoGroup, apply),
          timesRecorded: segmentAheadShowsFrames.value,
        },
        followSegmentAhead.show,
      );
      if (!segmentAheadRun.progress.value) {
        followSegmentAhead.stop();
        segmentAheadCamera.value = '';
      }
      if (!result?.failed) return;
      await prompt({
        title: 'Segment ahead',
        text: [
          `Segmented ${result.segmented} of ${result.total} frames on track ${trackId}`
            + `${result.kept ? `, kept ${result.kept} already annotated` : ''}; ${result.failed} failed.`,
          ...(result.stoppedEarly ? [`Stopped early: ${result.stoppedEarly}`] : []),
          `Last error: ${result.lastError}`,
        ],
        positiveButton: 'OK',
      });
    }
    watch([() => progress.loaded, readonlyState], () => segmentAheadRun.cancel());
    onBeforeUnmount(segmentAheadRun.cancel);

    const canUndoAnnotation = computed(() => annotationUndo.canUndo.value
      && progress.loaded && !readonlyState.value && !saveInProgress.value
      && !segmentationRecipe.predicting.value && !segmentationRecipe.loading.value
      && !registrationActive.value);
    function undoAnnotation() {
      if (!canUndoAnnotation.value) return;
      // A run still going would put back what is being undone.
      segmentInterpolated.cancel();
      segmentAheadRun.cancel();
      annotationUndo.undo(handler.prepareAnnotationUndo);
    }
    const onUndoKeydown = (event: KeyboardEvent) => annotationUndoShortcut(event, undoAnnotation, canUndoAnnotation.value);
    window.addEventListener('keydown', onUndoKeydown);
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', onUndoKeydown);
      annotationUndo.reset();
    });

    // Register linked-viewer composables during setup (after selectedCamera exists)
    // so their onBeforeUnmount hooks attach to Viewer. Calling them from async
    // loadData() left pan/zoom listeners without teardown and triggered Vue's
    // "no active component instance" warning.
    useAlignedNavigation(aggregateController, alignedView, multiCamList, {
      selectedCamera,
      setResetZoomOverride,
    });
    useRegistrationNavigation(aggregateController, cameraRegistration, alignedView);
    watch(cameraRegistration.pickingEnabled, (picking) => {
      alignedView.setSuspended(picking);
    }, { immediate: true });

    /**
     * Every camera pane calls updateTime() from its own seek/play/pause, but
     * useTime()'s frame/flick is a single shared value consumed app-wide as
     * "the current frame" (track split, keyframe toggling, attribute editing,
     * etc.). Under an aligned timeline (SEAL feature 5) cameras can sit on
     * different local frames for the same instant, so only the selected
     * camera's updates may reach it -- otherwise whichever camera's annotator
     * happened to seek last would silently win, regardless of which camera
     * the user is actually looking at/editing.
     */
    function selectedCameraUpdateTime(camera: string): SetTimeFunc {
      return (data) => {
        if (selectedCamera.value === camera) {
          updateTime(data);
        }
      };
    }

    const {
      attributesList: attributes,
      loadAttributes,
      setAttribute,
      deleteAttribute,
      attributeFilters,
      deleteAttributeFilter,
      addAttributeFilter,
      modifyAttributeFilter,
      sortAndFilterAttributes,
      setTimelineEnabled,
      setTimelineFilter,
      attributeTimelineData,
      timelineFilter,
      timelineEnabled,

    } = useAttributes({
      markChangesPending,
      trackStyleManager,
      selectedTrackId,
      cameraStore,
    });

    const allSelectedIds = computed(() => {
      const selected = selectedTrackId.value;
      if (selected !== null) {
        return multiSelectList.value.concat(selected);
      }
      return multiSelectList.value;
    });

    const { lineChartData } = useLineChart({
      enabledTracks: trackFilters.enabledAnnotations,
      typeStyling: trackStyleManager.typeStyling,
      allTypes: trackFilters.allTypes,
      getTrackProjection,
    });

    const { eventChartData } = useEventChart({
      enabledTracks: trackFilters.enabledAnnotations,
      selectedTrackIds: allSelectedIds,
      typeStyling: trackStyleManager.typeStyling,
      getTrackProjection,
    });

    const { eventChartData: groupChartData } = useEventChart({
      enabledTracks: groupFilters.enabledAnnotations,
      typeStyling: groupStyleManager.typeStyling,
      selectedTrackIds: computed(() => {
        if (editingGroupId.value !== null) {
          return [editingGroupId.value];
        }
        return [];
      }),
      getTrackProjection,
    });

    async function trackSplit(trackId: AnnotationId | null, frame: number) {
      if (typeof trackId === 'number') {
        const track = cameraStore.getTrack(trackId, selectedCamera.value);
        const groups = cameraStore.lookupGroups(trackId);
        let newtracks: [Track, Track];
        try {
          newtracks = track.split(frame, cameraStore.getNewTrackId(), cameraStore.getNewTrackId() + 1);
        } catch (err) {
          await prompt({
            title: 'Error while splitting track',
            text: err as string,
            positiveButton: 'OK',
          });
          return;
        }
        const result = await prompt({
          title: 'Confirm',
          text: 'Do you want to split the selected track?',
          confirm: true,
        });
        if (!result) {
          return;
        }
        const wasEditing = editingTrack.value;
        handler.trackSelect(null);
        const trackStore = cameraStore.camMap.value.get(selectedCamera.value)?.trackStore;
        if (trackStore) {
          trackStore.remove(trackId);
          trackStore.insert(newtracks[0]);
          trackStore.insert(newtracks[1]);
        }
        // If the track belonged to groups, add the new tracks
        // to the same groups the old tracks belonged to.
        groups.forEach((group) => {
          group.replaceMember(trackId, {
            [newtracks[0].id]: { ranges: [[newtracks[0].begin, newtracks[0].end]] },
            [newtracks[1].id]: { ranges: [[newtracks[1].begin, newtracks[1].end]] },
          });
        });
        handler.trackSelect(newtracks[1].id, wasEditing);
      }
    }

    // Remove a track from within a camera multi-track into it's own track
    function unlinkCameraTrack(trackId: AnnotationId, camera: string) {
      const track = cameraStore.getTrack(trackId, camera);
      handler.trackSelect(null, false);
      const newTrack = Track.fromJSON({
        id: cameraStore.getNewTrackId(),
        meta: track.meta,
        begin: track.begin,
        end: track.end,
        features: track.features,
        confidencePairs: track.confidencePairs,
        attributes: track.attributes,
      });
      handler.removeTrack([trackId], true, camera);
      const trackStore = cameraStore.camMap.value.get(camera)?.trackStore;
      if (trackStore) {
        trackStore.insert(newTrack, { imported: false });
      }
      handler.trackSelect(newTrack.trackId);
    }
    /**
     * Takes a BaseTrack and a merge Track and will attempt to merge the existing track
     * into the camera and baseTrack.
     * Requires that baseTrack doesn't have a track for the camera already
     * Also requires that the mergeTrack isn't a track across multiple cameras.
     */
    function linkCameraTrack(baseTrack: AnnotationId, linkTrack: AnnotationId, camera: string) {
      cameraStore.camMap.value.forEach((subCamera, key) => {
        const { trackStore } = subCamera;
        if (trackStore && trackStore.getPossible(linkTrack) && key !== camera) {
          throw Error(`Attempting to link Track: ${linkTrack} to camera: ${camera} where there the track exists in another camera: ${key}`);
        }
      });
      const track = cameraStore.getTrack(linkTrack, camera);
      const selectedTrack = cameraStore.getAnyTrack(baseTrack);
      handler.removeTrack([linkTrack], true, camera);
      const newTrack = Track.fromJSON({
        id: baseTrack,
        meta: track.meta,
        begin: track.begin,
        end: track.end,
        features: track.features,
        confidencePairs: selectedTrack.confidencePairs,
        attributes: track.attributes,
      });
      const trackStore = cameraStore.camMap.value.get(camera)?.trackStore;
      if (trackStore) {
        trackStore.insert(newTrack, { imported: false });
      }
      handler.trackSelect(newTrack.id);

      // In interactive stereo mode, a freshly linked pair should get its stereo
      // measurement (length, midpoint, range, RMS) computed for every frame
      // where both cameras now have a line. The desktop loader owns the stereo
      // service, so delegate via an event.
      if (isStereoInteractiveModeEnabled() && subType.value === 'stereo') {
        emit('stereo-track-linked', baseTrack);
      }
    }
    watch(linkingTrack, () => {
      if (linkingTrack.value !== null && selectedTrackId.value !== null) {
        linkCameraTrack(selectedTrackId.value, linkingTrack.value, linkingCamera.value);
        handler.stopLinking();
      }
    });
    async function save(setVal?: string, exitEditingMode = true) {
      // Manual save exits editing by default; auto-save opts out.
      saveInProgress.value = true;
      if (exitEditingMode && editingTrack.value) {
        handler.trackSelect(selectedTrackId.value, false);
      }
      const saveSet = setVal === 'default' ? undefined : setVal;
      // Need to mark all items as updated for any non-default sets
      if (saveSet && setVal !== props.currentSet) {
        const singleCam = cameraStore.camMap.value.get('singleCam');
        if (singleCam) {
          singleCam.trackStore.annotationMap.forEach((track) => {
            markChangesPending({ action: 'upsert', track });
          });
        }
      }
      const typeHierarchyPatch = trackFilters.typeHierarchySavePatch();
      const taxonomyPatch = trackFilters.taxonomySavePatch();
      try {
        const { canonicalConfigPersisted } = await saveToServer({
          customTypeStyling: trackStyleManager.getTypeStyles(
            trackFilters.usedPlusConfiguredTypes,
          ),
          customGroupStyling: groupStyleManager.getTypeStyles(groupFilters.allTypes),
          confidenceFilters: trackFilters.confidenceFilters.value,
          timeFilters: trackFilters.timeFilters.value,
          imageEnhancements: imageEnhancements.value,
          ...typeHierarchyPatch,
          ...taxonomyPatch,
          // TODO Group confidence filters are not yet supported.
        }, saveSet);
        if (canonicalConfigPersisted) {
          trackFilters.markTypeHierarchyPersisted(typeHierarchyPatch);
          trackFilters.markTaxonomyPersisted(taxonomyPatch);
        }
      } catch (err) {
        const saveResult = err as { canonicalConfigPersisted?: boolean };
        if (saveResult.canonicalConfigPersisted) {
          trackFilters.markTypeHierarchyPersisted(typeHierarchyPatch);
          trackFilters.markTaxonomyPersisted(taxonomyPatch);
        }
        let text = 'Unable to Save Data';
        const saveErr = err as { response?: { status?: number } };
        if (saveErr.response && saveErr.response.status === 403) {
          text = 'You do not have permission to Save Data to this Folder.';
        }
        await prompt({
          title: 'Error while Saving Data',
          text,
          positiveButton: 'OK',
        });
        saveInProgress.value = false;
        throw err;
      }
      saveInProgress.value = false;
    }

    function saveThreshold() {
      saveConfig(datasetId.value, {
        confidenceFilters: trackFilters.confidenceFilters.value,
      });
    }

    function saveTimeFilter() {
      saveConfig(datasetId.value, {
        timeFilters: trackFilters.timeFilters.value,
      });
    }

    const debouncedSaves: Record<string, ReturnType<typeof debounce>> = {};

    function getCameraId(camera: string): string {
      return multiCamList.value.length > 1
        ? `${baseMulticamDatasetId.value}/${camera}`
        : datasetId.value;
    }

    function getDebouncedSave(camera: string) {
      if (!debouncedSaves[camera]) {
        debouncedSaves[camera] = debounce(
          () => saveConfig(
            getCameraId(camera),
            { imageEnhancements: imageEnhancementsByCamera.value[camera] },
          ),
          1000,
          { trailing: true },
        );
      }
      return debouncedSaves[camera];
    }

    function toDisplayUrl(
      rawUrl: string,
      camera: string,
      frame: number,
      low: number,
      high: number,
    ): string {
      // The backend resolves the ORIGINAL source image from (dataset id, frame index)
      // rather than the transcoded path in rawUrl, so it can stretch the original 16-bit
      // TIFF instead of the 8-bit PNG that import-time transcoding produced.
      // For desktop the raw URL is absolute (http://127.0.0.1:PORT/api/media?path=...).
      // Reuse its origin so requests go directly to the Express backend, not through the
      // Vite proxy which doesn't know the randomly-assigned backend port.
      let apiBase = '/api';
      try {
        const parsed = new URL(rawUrl);
        apiBase = `${parsed.origin}/api`;
      } catch { /* rawUrl is relative (web platform) — keep /api */ }
      const id = encodeURIComponent(getCameraId(camera));
      return `${apiBase}/media/display?id=${id}&frame=${frame}&low=${low}&high=${high}`;
    }

    function toHistogramUrl(
      rawUrl: string,
      camera: string,
      frame: number,
      low: number,
      high: number,
    ): string {
      let apiBase = '/api';
      try {
        const parsed = new URL(rawUrl);
        apiBase = `${parsed.origin}/api`;
      } catch { /* rawUrl is relative (web platform) — keep /api */ }
      const id = encodeURIComponent(getCameraId(camera));
      return `${apiBase}/media/histogram?id=${id}&frame=${frame}&low=${low}&high=${high}`;
    }

    const previousStretchByCam: Record<string, string> = {};

    function stretchKey(camera: string): string {
      const enh = imageEnhancementsByCamera.value[camera];
      const effective = effectiveImageEnhancements(
        enh ?? defaultImageEnhancements,
        cameraSupportsPercentileStretch(camera),
      );
      const s = effective.percentileStretch;
      return s ? `${s.lowPercentile}:${s.highPercentile}` : 'none';
    }

    function applyDisplayUrls(camera: string) {
      const raw = rawImageData.value[camera] ?? [];
      const enh = imageEnhancementsByCamera.value[camera];
      const effective = effectiveImageEnhancements(
        enh ?? defaultImageEnhancements,
        cameraSupportsPercentileStretch(camera),
      );
      let frames: FrameImage[];
      if (effective.percentileStretch) {
        const { lowPercentile, highPercentile } = effective.percentileStretch;
        frames = raw.map((item, index) => ({
          ...item,
          url: toDisplayUrl(item.url, camera, index, lowPercentile, highPercentile),
        }));
      } else {
        frames = raw;
      }
      if (imageData.value[camera] !== frames) {
        imageData.value[camera] = frames;
      }
      previousStretchByCam[camera] = stretchKey(camera);
    }

    let histogramRequestToken = 0;

    async function fetchSelectedCameraHistogram() {
      const camera = selectedCamera.value;
      const frame = time.frame.value;
      const rawFrames = rawImageData.value[camera] ?? [];
      if (!progress.loaded || !cameraSupportsPercentileStretch(camera) || frame < 0 || frame >= rawFrames.length) {
        histogramRequestToken += 1;
        setPercentileHistogram(null);
        setPercentileHistogramLoading(false);
        return;
      }
      const rawFrame = rawFrames[frame];
      if (!rawFrame?.url) {
        histogramRequestToken += 1;
        setPercentileHistogram(null);
        setPercentileHistogramLoading(false);
        return;
      }
      const requestToken = histogramRequestToken + 1;
      histogramRequestToken = requestToken;
      setPercentileHistogramLoading(true);
      try {
        const cameraType = cameraTypesByCamera.value[camera] ?? datasetType.value;
        if (cameraType === 'large-image' && rawFrame.id && getTileHistogram) {
          const response = await getTileHistogram(rawFrame.id, { bins: 256 });
          if (histogramRequestToken !== requestToken) return;
          setPercentileHistogram(
            girderHistogramToPercentileHistogram(parseGirderHistogramResponse(response)),
          );
          return;
        }
        // Bins depend only on the source frame; percentile markers are derived client-side.
        const response = await fetch(toHistogramUrl(rawFrame.url, camera, frame, 1, 99));
        if (!response.ok) {
          throw new Error(`Histogram request failed with status ${response.status}`);
        }
        const payload = await response.json() as PercentileHistogram;
        if (histogramRequestToken !== requestToken) return;
        setPercentileHistogram(payload);
      } catch {
        if (histogramRequestToken !== requestToken) return;
        setPercentileHistogram(null);
      } finally {
        if (histogramRequestToken === requestToken) {
          setPercentileHistogramLoading(false);
        }
      }
    }

    const debouncedApplyUrlsByCam: Record<string, ReturnType<typeof debounce>> = {};
    const debouncedFetchHistogram = debounce(fetchSelectedCameraHistogram, 200, { trailing: true });

    function getDebouncedApplyDisplayUrls(camera: string) {
      if (!debouncedApplyUrlsByCam[camera]) {
        debouncedApplyUrlsByCam[camera] = debounce(applyDisplayUrls, 500, { trailing: true });
      }
      return debouncedApplyUrlsByCam[camera];
    }

    watch(imageEnhancements, () => {
      const camera = selectedCamera.value;
      imageEnhancementsByCamera.value[camera] = imageEnhancements.value;
      getDebouncedSave(camera)();

      const current = stretchKey(camera);
      const previous = previousStretchByCam[camera] ?? 'none';
      if (current !== previous) {
        const isToggle = (current === 'none') !== (previous === 'none');
        if (isToggle) {
          getDebouncedApplyDisplayUrls(camera).cancel();
          applyDisplayUrls(camera);
        } else {
          getDebouncedApplyDisplayUrls(camera)(camera);
        }
      }
    }, { deep: true });

    watch(selectedCamera, (newCam, oldCam) => {
      debouncedSaves[oldCam]?.flush();
      debouncedFetchHistogram.cancel();
      setImageEnhancements(
        imageEnhancementsByCamera.value[newCam] ?? { ...defaultImageEnhancements },
      );
      syncPercentileStretchSupported(newCam);
      fetchSelectedCameraHistogram().catch(() => {});
      // cancel the save that watch(imageEnhancements) schedules when setImageEnhancements
      // replaces the ref — loading a camera's stored state is not a user-initiated change
      nextTick(() => { debouncedSaves[newCam]?.cancel(); });
    });

    watch(
      [() => time.frame.value, percentileStretchSupported],
      () => { debouncedFetchHistogram(); },
    );

    // Auto-save annotations when enabled, but never while editing a track.
    // Delay is configurable in settings and applied dynamically.
    const getAutoSaveDelayMs = () => (
      Math.max(10, Number(clientSettings.autoSaveSettings.delaySeconds) || 60) * 1000
    );
    let debouncedAutoSave = debounce(
      async () => {
        if (readonlyState.value) return;
        if (editingTrack.value) return;
        if (pendingSaveCount.value === 0) return;
        if (saveInProgress.value) return;
        await save(props.currentSet, false);
      },
      getAutoSaveDelayMs(),
      { trailing: true, leading: false },
    );

    watch(
      pendingSaveCount,
      (newCount, oldCount) => {
        if (
          clientSettings.autoSaveSettings.enabled
          && newCount > oldCount
          && newCount > 0
          && !readonlyState.value
          && !editingTrack.value
        ) {
          debouncedAutoSave();
        }
      },
    );

    // Flush pending edits once an in-flight save settles.
    watch(saveInProgress, (nowSaving, wasSaving) => {
      if (
        wasSaving
        && !nowSaving
        && clientSettings.autoSaveSettings.enabled
        && pendingSaveCount.value > 0
        && !readonlyState.value
        && !editingTrack.value
      ) {
        debouncedAutoSave();
      }
    });

    watch(editingTrack, (isEditing) => {
      if (isEditing) {
        debouncedAutoSave.cancel();
        return;
      }
      if (
        clientSettings.autoSaveSettings.enabled
        && pendingSaveCount.value > 0
        && !readonlyState.value
      ) {
        debouncedAutoSave();
      }
    });

    watch(() => clientSettings.autoSaveSettings.delaySeconds, () => {
      debouncedAutoSave.cancel();
      debouncedAutoSave = debounce(
        async () => {
          if (readonlyState.value) return;
          if (editingTrack.value) return;
          if (pendingSaveCount.value === 0) return;
          if (saveInProgress.value) return;
          await save(props.currentSet, false);
        },
        getAutoSaveDelayMs(),
        { trailing: true, leading: false },
      );
      if (
        clientSettings.autoSaveSettings.enabled
        && pendingSaveCount.value > 0
        && !readonlyState.value
        && !editingTrack.value
      ) {
        debouncedAutoSave();
      }
    });

    // Navigation Guards used by parent component
    /**
     * Unsaved work the exit/navigation guards protect: pending annotation
     * saves, plus Camera Registration panel edits, which track their own
     * dirty state (they persist through dataset meta, outside the
     * annotation save path that pendingSaveCount counts).
     */
    const hasUnsavedChanges = computed(
      () => pendingSaveCount.value > 0 || cameraRegistration.dirty.value,
    );
    /**
     * Persist unsaved Camera Registration panel edits -- the same write as
     * the panel's own Save button -- so the desktop close guard's "Save"
     * choice covers them too. No-op while the registration is clean.
     */
    async function saveRegistration() {
      if (!cameraRegistration.dirty.value) {
        return;
      }
      cameraRegistration.maybeFitActivePair();
      await saveConfig(datasetId.value, {
        cameraHomographies: cameraRegistration.homographies.value,
        cameraCorrespondences: cameraRegistration.observations.value,
        cameraTransformTypes: cameraRegistration.transformTypes.value,
        cameraRegistrationSource: cameraRegistration.source.value,
      });
      cameraRegistration.markSaved();
    }
    async function warnBrowserExit(event: BeforeUnloadEvent) {
      if (!hasUnsavedChanges.value) return;
      event.preventDefault();
      // eslint-disable-next-line no-param-reassign
      event.returnValue = '';
    }
    const unsavedChangesDialog = ref<InstanceType<typeof UnsavedChangesDialog>>();

    async function saveBeforeLeave() {
      if (pendingSaveCount.value > 0) await save(props.currentSet);
      await saveRegistration();
      if (hasUnsavedChanges.value) throw new Error('There are still unsaved changes.');
    }

    async function navigateAwayGuard(): Promise<boolean> {
      if (!hasUnsavedChanges.value) return true;
      return unsavedChangesDialog.value?.confirm() ?? false;
    }

    async function handleSetChange(set: string) {
      const guard = await navigateAwayGuard();
      if (guard) {
        emit('update:set', set);
      }
    }

    const selectCamera = async (camera: string, editMode = false, preserveSelection = false) => {
      if (linkingCamera.value !== '' && linkingCamera.value !== camera) {
        await prompt({
          title: 'In Linking Mode',
          text: ['Currently in Linking Mode, please hit OK and Escape to exit',
            'Linking mode or choose another Track in the highlighted Camera to Link'],
          positiveButton: 'OK',
        });
        return;
      }
      // Segmentation prompt points belong to the current camera's image: lock
      // in any pending mask (committed to the still-selected camera) and clear
      // the points before switching, so they cannot leak into a prediction on
      // the new camera. No-op when nothing is pending.
      if (selectedCamera.value !== camera) {
        handler.segmentationFinalizePending();
        // Likewise finish a half-drawn polygon on the camera it was drawn on.
        // Mid-draw continuations (preserveSelection) must not be interrupted.
        if (editMode && !preserveSelection) handler.finalizeDrawing();
      }
      // EditTrack is set false by the LayerMap before executing this.
      // Skip during cross-camera continuation (preserveSelection): the source
      // camera's track is legitimately empty because the geometry is being
      // drawn on the target camera under the same track id. Aborting here would
      // remove that track and null selectedTrackId, so the in-progress draw
      // would then commit with no selected track and throw.
      if (!preserveSelection && selectedTrackId.value !== null) {
        // If we had a track selected and it still exists with
        // a feature length of 0 we need to remove it
        const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
        if (track && track.features.length === 0) {
          handler.trackAbort();
        }
      }
      selectedCamera.value = camera;
      // Immediately resync the shared time observer to the newly selected
      // camera's own local frame (see selectedCameraUpdateTime) -- otherwise
      // it would keep reporting the previously selected camera's local frame
      // until the next seek/play/pause happens to land on this camera.
      // During load (loadData calls changeCamera before progress.loaded, so
      // no annotator has mounted yet) there is no controller for the camera:
      // skip the resync gracefully -- the annotator syncs time on mount.
      try {
        const newCameraController = aggregateController.value.getController(camera);
        updateTime({ frame: newCameraController.frame.value, flick: newCameraController.flick.value });
      } catch {
        // No controller registered for this camera (yet); nothing to resync.
      }
      /**
       * Enters edit mode if no track exists for the camera and forcing edit mode
       * or if a track exists and are alrady in edit mode we don't set it again
       * Remember trackEdit(number) is a toggle for editing mode
       */
      if (selectedTrackId.value !== null && (editMode || editingTrack.value)) {
        const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
        if (track === undefined || !editingTrack.value) {
        //Stay in edit mode for the current track
          handler.trackEdit(selectedTrackId.value);
        }
      }
      emit('change-camera', camera);
    };
    // While drawing a brand-new detection (selected track has no geometry yet on
    // this frame), the user may start the draw on any camera. Detect that so the
    // camera-view mousedown doesn't steal the draw — preventDefault would kill a
    // rectangle's mousedown-drag. The draw is routed to the drawn-on camera in
    // LayerManager's update:geojson handler instead.
    const isCreatingNewDetection = (): boolean => {
      if (selectedTrackId.value === null || !editingTrack.value) {
        return false;
      }
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (!track) {
        return false;
      }
      // Must use selectedCamera's own local frame, not aggregateController's
      // frame: under an aligned timeline (SEAL feature 5) the aggregate frame
      // is the global slot index, which diverges from any camera's local
      // frame -- and getFeature() is keyed by local frame, same as tracks are
      // stored. See LayerManager.vue's identically-named helper.
      let cameraFrame: number;
      try {
        cameraFrame = aggregateController.value.getController(selectedCamera.value).frame.value;
      } catch {
        // This camera's annotator never mounted (e.g. mid load/reload); fall
        // back to the aggregate frame rather than throwing.
        cameraFrame = aggregateController.value.frame.value;
      }
      return track.getFeature(cameraFrame)[0] == null;
    };
    // While editing, the creation cursor is live on any camera still missing
    // the selected track's geometry at this frame (see LayerManager's
    // cameraAwaitingGeometry, which this must mirror), so the detection can
    // be drawn on each camera in turn without switching first. A left-click
    // on such a camera is the start of that draw -- don't steal it to switch
    // cameras. For Point mode (point-click segmentation) and Polygon mode,
    // "missing" means no polygon at the selected key here yet, so a box-only
    // detection still accepts a draw.
    const isExtendingDetectionToCamera = (camera: string): boolean => {
      if (selectedTrackId.value === null || !editingTrack.value) {
        return false;
      }
      const editingType = editingMode.value;
      if (!editingType) {
        return false;
      }
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, camera);
      if (!track) {
        return true;
      }
      // Must use this camera's own local frame, not aggregateController's
      // frame: under an aligned timeline the aggregate frame is the global
      // slot index, which diverges from any camera's local frame -- and
      // getFeature() is keyed by local frame. Same pattern as
      // isCreatingNewDetection above.
      let cameraFrame: number;
      try {
        cameraFrame = aggregateController.value.getController(camera).frame.value;
      } catch {
        cameraFrame = aggregateController.value.frame.value;
      }
      const [feature] = track.getFeature(cameraFrame);
      if (feature == null) {
        return true;
      }
      if (editingType === 'Point' || editingType === 'Polygon') {
        return !featureHasSegmentationPolygon(feature, selectedKey.value);
      }
      return false;
    };
    let editingOnRightMouseDown = false;
    const noteRightMouseDown = () => {
      editingOnRightMouseDown = editingTrack.value;
    };
    // Handles changing camera using the dropdown or mouse clicks
    // When using mouse clicks and right button it will remain in edit mode for the selected track
    const changeCamera = (camera: string, event?: MouseEvent) => {
      if (selectedCamera.value === camera) {
        return;
      }
      // Don't intercept clicks mid-creation; let the draw land on this camera.
      // The draw is routed to the drawn-on camera in LayerManager's update handler.
      if (isCreatingNewDetection()) {
        return;
      }
      // Likewise, when a camera is still missing the selected track's
      // geometry its creation cursor is live (see LayerManager): a left-click
      // there starts a draw and a right-click cancels creation -- finalize
      // what was committed and deselect, exactly like the single-camera
      // behavior (the edit layer's own right-click handler does this).
      // Neither must be stolen to switch cameras: switching mid-draw runs
      // trackEdit -> finalizeInProgress, which interrupts the in-progress
      // line instead of finalizing the detection. The dropdown (no event) is
      // unaffected.
      if (event && isExtendingDetectionToCamera(camera)) {
        return;
      }
      // A right-click off the detection while editing must finalize it,
      // deselect it AND select the clicked camera in a single press, whatever
      // the edit mode. When the track also has geometry on the clicked camera,
      // that camera's edit layer has already ended editing by the time this
      // mouseup arrives -- leaving the detection selected -- so editingTrack
      // alone cannot tell; selectCamera(camera, true) would then put it
      // straight back into edit mode. Right-clicks ON an annotation never
      // reach here: the annotation layers' right-click handoff (including the
      // one that moves an edit in progress to this camera) switches the
      // selected camera synchronously first, so this handler returns at the
      // top (same camera).
      if (event?.button === 2 && (editingTrack.value || editingOnRightMouseDown)) {
        editingOnRightMouseDown = false;
        handler.trackSelect(null, false);
        selectCamera(camera, false);
        return;
      }
      // While editing a track that exists on the target camera, its edit
      // handles are live there too (see LayerManager): this mousedown may be
      // the start of a handle drag, which preventDefault would kill. The
      // switch still proceeds so the edit commits to the target camera.
      const editingOnTarget = editingTrack.value && selectedTrackId.value !== null
        && !!cameraStore.getPossibleTrack(selectedTrackId.value, camera);
      if (event && !editingOnTarget) {
        event.preventDefault();
      }
      // Left click should kick out of editing mode, unless the selected track
      // exists on the target camera (e.g. a stereo-warped annotation) — in that
      // case preserve editing so the user can immediately adjust it.
      if (event?.button === 0) {
        if (selectedTrackId.value !== null) {
          const targetTrack = cameraStore.getPossibleTrack(selectedTrackId.value, camera);
          if (!targetTrack) {
            editingTrack.value = false;
          }
        } else {
          editingTrack.value = false;
        }
      }
      selectCamera(camera, event?.button === 2);
      emit('change-camera', camera);
    };
    /** Trigger data load */
    const loadData = async () => {
      annotationUndo.reset();
      try {
        // Flush any pending shared-style write before this load replaces the
        // in-memory global* refs / manager customStyles (see onStyleEdit).
        scheduleGlobalStylePersist.flush();
        // Close and reset sideBar. A revision deep link is read-only, and
        // resetActive would otherwise close Revision History before paint
        // (and again on every annotation reload while it stays selected).
        context.resetActive();
        if (props.revision !== undefined) {
          context.state.last = 'RevisionHistory';
          context.state.active = 'RevisionHistory';
        }
        const meta = await loadConfig(datasetId.value);
        trackFilters.setTypeHierarchy(meta.typeHierarchy);
        trackFilters.setTaxonomySources(meta.taxonomySources);
        const hierarchyWarning = trackFilters.consumeLoadWarning();
        if (hierarchyWarning) {
          await prompt({
            title: 'Invalid Type Hierarchy',
            text: hierarchyWarning,
            positiveButton: 'OK',
          });
        }
        baseMulticamDatasetId.value = datasetId.value;
        if (meta.multiCamMedia) {
          /* We're loading a multicamera dataset */
          multiCamList.value = orderedMultiCamCameraNames(meta.multiCamMedia);
          // Publish the persisted rig order for consumers that need to know
          // which camera is first/last (see CameraStore.displayOrder).
          cameraStore.displayOrder.value = multiCamList.value;
          defaultCamera.value = meta.multiCamMedia.defaultDisplay;
          changeCamera(defaultCamera.value);
          baseMulticamDatasetId.value = datasetId.value;
          if (!selectedCamera.value) {
            throw new Error('Multicamera dataset without default camera specified.');
          }
        } else {
          multiCamList.value = ['singleCam'];
          // Clear any order carried over from a previously loaded multicam
          // dataset, so orderedCameraNames falls back to camMap.
          cameraStore.displayOrder.value = [];
          resetMulticamAlignment();
        }
        cameraStore.setCameraOrder(multiCamList.value);
        /* Otherwise, complete loading of the dataset */
        /**
         * When shared colors are enabled, overlay the cross-dataset styles on
         * top of this dataset's own styling (shared wins on conflicts), and
         * seed the shared store with any dataset styles it doesn't yet know so
         * imported colors propagate to future sequences.
         */
        let loadedGlobalStyles = false;
        datasetTypeStyles.value = meta.customTypeStyling ?? {};
        datasetGroupStyles.value = meta.customGroupStyling ?? {};
        if (sharedColorsEnabled() && loadGlobalStyleSettings) {
          try {
            const shared = await loadGlobalStyleSettings();
            globalTypeStyles.value = shared.customTypeStyling ?? {};
            globalGroupStyles.value = shared.customGroupStyling ?? {};
            loadedGlobalStyles = true;
          } catch {
            // Non-fatal: fall back to dataset-only styling.
            globalTypeStyles.value = {};
            globalGroupStyles.value = {};
          }
        }
        trackStyleManager.populateTypeStyles(
          loadedGlobalStyles
            ? { ...(meta.customTypeStyling ?? {}), ...globalTypeStyles.value }
            : meta.customTypeStyling,
        );
        groupStyleManager.populateTypeStyles(
          loadedGlobalStyles
            ? { ...(meta.customGroupStyling ?? {}), ...globalGroupStyles.value }
            : meta.customGroupStyling,
        );
        // The declared lists are replaced, not grown: an Overwrite species-list import
        // drops types, and a reload must stop listing them or the next save puts them back.
        trackFilters.setConfiguredTypes(Object.keys(meta.customTypeStyling ?? {}));
        groupFilters.setConfiguredTypes(Object.keys(meta.customGroupStyling ?? {}));
        if (loadedGlobalStyles) {
          // Do not importTypes() for shared keys: that would list every
          // historically colored type as an empty type in this dataset.
          // Shared styles are already in the StyleManagers above, so when a
          // type later appears (track created, or added manually) it picks up
          // the matching shared color automatically.
          // Seed the shared store with dataset styles it doesn't already have,
          // without overwriting the user's existing shared choices. Tag new
          // entries (and backfill untagged ones) with this dataset so Saved
          // Styles can show provenance.
          const sourceId = datasetId.value;
          const sourceName = meta.name;
          let seeded = false;
          const nextTypes = { ...globalTypeStyles.value };
          Object.entries(meta.customTypeStyling ?? {}).forEach(([name, style]) => {
            // A type declared by a species list has no style of its own, and a curated list
            // runs to hundreds of entries. There is nothing to share, so it is not seeded.
            if (!Object.keys(style).length) return;
            if (!(name in nextTypes)) {
              nextTypes[name] = {
                ...style,
                sourceDatasetId: sourceId,
                sourceDatasetName: sourceName,
              };
              seeded = true;
            } else if (!nextTypes[name].sourceDatasetId && !nextTypes[name].sourceDatasetName) {
              nextTypes[name] = {
                ...nextTypes[name],
                sourceDatasetId: sourceId,
                sourceDatasetName: sourceName,
              };
              seeded = true;
            }
          });
          const nextGroups = { ...globalGroupStyles.value };
          Object.entries(meta.customGroupStyling ?? {}).forEach(([name, style]) => {
            if (!(name in nextGroups)) {
              nextGroups[name] = {
                ...style,
                sourceDatasetId: sourceId,
                sourceDatasetName: sourceName,
              };
              seeded = true;
            } else if (!nextGroups[name].sourceDatasetId && !nextGroups[name].sourceDatasetName) {
              nextGroups[name] = {
                ...nextGroups[name],
                sourceDatasetId: sourceId,
                sourceDatasetName: sourceName,
              };
              seeded = true;
            }
          });
          if (seeded) {
            globalTypeStyles.value = nextTypes;
            globalGroupStyles.value = nextGroups;
            if (saveGlobalStyleSettings) {
              saveGlobalStyleSettings({
                customTypeStyling: globalTypeStyles.value,
                customGroupStyling: globalGroupStyles.value,
              });
            }
          }
        }
        if (meta.attributes) {
          loadAttributes(meta.attributes, { enableStereoLengthRender: meta.subType === 'stereo' });
        }
        trackFilters.setConfidenceFilters(meta.confidenceFilters);
        trackFilters.setTimeFilters(meta.timeFilters ?? null);
        /* imageEnhancements are loaded per-camera below */
        datasetName.value = meta.name;
        subType.value = meta.subType || null;
        datasetType.value = meta.type as DatasetType;
        initTime({
          frameRate: meta.fps,
          originalFps: meta.originalFps || null,
        });
        // Rebuild imageData with exactly this dataset's cameras, dropping the
        // initial 'singleCam' placeholder (on multicam datasets) and any
        // previous dataset's leftovers. A stale empty entry would make
        // alignedTimeline's canAlign() disqualify the dataset. Replacing the
        // whole object (rather than adding keys with bracket assignment,
        // which is non-reactive for new keys under Vue 2.7) also keeps the
        // alignedTimeline computed and the template reactive to these keys.
        imageData.value = Object.fromEntries(
          multiCamList.value.map((camera) => [camera, [] as FrameImage[]]),
        );
        stitchedSideByCamera.value = {};
        // The Viewer is reused across datasets; a leftover path would make the
        // next dataset's camera play the previous dataset's video.
        videoUrl.value = {};
        nativeVideoPath.value = {};
        for (let i = 0; i < multiCamList.value.length; i += 1) {
          const camera = multiCamList.value[i];
          let cameraId = baseMulticamDatasetId.value;
          if (multiCamList.value.length > 1) {
            cameraId = `${baseMulticamDatasetId.value}/${camera}`;
          }
          // eslint-disable-next-line no-await-in-loop
          const subCameraMeta = await loadConfig(cameraId);
          cameraTypesByCamera.value[camera] = subCameraMeta.type as DatasetType;
          if (multiCamList.value.length <= 1) {
            datasetType.value = subCameraMeta.type as DatasetType;
          }

          imageEnhancementsByCamera.value[camera] = subCameraMeta.imageEnhancements
            ? { ...subCameraMeta.imageEnhancements as ImageEnhancements }
            : { ...defaultImageEnhancements };
          percentileStretchSupportedByCamera.value[camera] = resolvePercentileStretchSupported(
            subCameraMeta,
            isDesktopApp,
            supportsLargeImageTileStretch,
          );
          rawImageData.value[camera] = cloneDeep(subCameraMeta.imageData) as FrameImage[];
          applyDisplayUrls(camera);
          if (subCameraMeta.videoUrl) {
            videoUrl.value[camera] = subCameraMeta.videoUrl;
          }
          if (subCameraMeta.nativeVideoPath) {
            nativeVideoPath.value[camera] = subCameraMeta.nativeVideoPath;
          }
          if (subCameraMeta.stitchedSide) {
            stitchedSideByCamera.value[camera] = subCameraMeta.stitchedSide;
          }
          cameraStore.addCamera(camera);
          addSaveCamera(camera);
          const {
            tracks,
            groups,
            sets: foundSets,
            // eslint-disable-next-line no-await-in-loop
          } = await loadDetections(cameraId, props.revision, props.currentSet);
          sets.value = foundSets.filter((item) => item);
          if (props.currentSet !== '' || sets.value.length > 0) {
            sets.value.push('default');
          }
          selectedSet.value = props.currentSet ? props.currentSet : 'default';
          progress.total = tracks.length + groups.length;
          const trackStore = cameraStore.camMap.value.get(camera)?.trackStore;
          const groupStore = cameraStore.camMap.value.get(camera)?.groupStore;
          if (trackStore && groupStore) {
            // Sorting stays off until every track is in (cameraStore.enableSorting
            // below): with it on, each yield would re-sort and re-filter the
            // partial list, which makes loading quadratic in the track count.
            let baseSet: string | undefined;
            if (props.comparisonSets.length) {
              baseSet = selectedSet.value;
            }
            let inserted = 0;
            const sliceIfDue = createTimeSlicer(LOAD_SLICE_MS, () => {
              progress.progress = inserted;
            });
            for (let j = 0; j < tracks.length; j += 1) {
              const pause = sliceIfDue();
              // eslint-disable-next-line no-await-in-loop
              if (pause) await pause;
              trackStore.insert(Track.fromJSON(tracks[j], baseSet), { imported: true });
              inserted += 1;
            }
            for (let j = 0; j < groups.length; j += 1) {
              const pause = sliceIfDue();
              // eslint-disable-next-line no-await-in-loop
              if (pause) await pause;
              groupStore.insert(Group.fromJSON(groups[j]), { imported: true });
              inserted += 1;
            }
            progress.progress = inserted;
          }
          // Check if we load more data for comparions
          if (props.comparisonSets.length) {
            // Only compare one at a time
            const firstSet = props.comparisonSets.slice(0, 1);
            for (let setIndex = 0; setIndex < firstSet.length; setIndex += 1) {
              const loadingSet = firstSet[setIndex] === 'default' ? undefined : firstSet[setIndex];
              const {
                tracks: setTracks,
                groups: setGroups,
                // eslint-disable-next-line no-await-in-loop
              } = await loadDetections(cameraId, props.revision, loadingSet);
              progress.total = setTracks.length + setGroups.length;
              if (trackStore && groupStore) {
                const sliceIfDue = createTimeSlicer(LOAD_SLICE_MS);
                // getNewId scans every ID, so take it once and count up from there.
                let nextId = trackStore.getNewId();
                for (let j = 0; j < setTracks.length; j += 1) {
                  const pause = sliceIfDue();
                  if (pause) {
                    progress.progress = j;
                    // eslint-disable-next-line no-await-in-loop
                    await pause;
                  }
                  // We need to increment the trackIds for the new comparison sets
                  setTracks[j].id = nextId;
                  nextId += 1;
                  trackStore.insert(
                    Track.fromJSON(
                      setTracks[j],
                      firstSet[setIndex],
                    ),
                    { imported: true },
                  );
                }
              }
            }
          }
        }
        // Enable sorting now that loading is complete, if it isn't already. This
        // covers groups too: without it the Group Manager lists no loaded groups.
        cameraStore.enableSorting();
        cameraStore.camMap.value.forEach((_cam, key) => {
          if (!multiCamList.value.includes(key)) {
            cameraStore.removeCamera(key);
            removeSaveCamera(key);
          }
        });
        if (multiCamList.value.length > 1 && props.comparisonSets.length === 0) {
          const divergenceWarning = formatDivergentClassificationWarning(
            cameraStore.divergentClassifications(),
          );
          if (divergenceWarning) {
            trackFilters.queueLoadWarning(divergenceWarning);
            const loadWarning = trackFilters.consumeLoadWarning();
            if (loadWarning) {
              await prompt({
                title: 'Divergent Track Classifications',
                text: loadWarning,
                positiveButton: 'OK',
              });
            }
          }
        }
        // Needs to be done after the cameraMap is created
        if (meta.attributeTrackFilters) {
          trackFilters.loadTrackAttributesFilter(Object.values(meta.attributeTrackFilters));
        }
        // Rehydrate any saved camera-to-camera registration homographies, points,
        // transform types, and producer provenance (multicamera only).
        if (isMultiCameraDataset.value) {
          cameraRegistration.hydrate(
            meta.cameraHomographies,
            meta.cameraCorrespondences,
            meta.cameraTransformTypes,
            meta.cameraRegistrationSource,
          );
          // Media is loaded at this point: resolve observation frames from
          // their image names against this dataset's own frame ordering.
          publishRegistrationFrameResolver();
          // Probe for the align_cameras pipes (fire and forget).
          autoRegisterJob.refreshAvailability();
          // Reset the aligned-view toggle for the newly loaded dataset (no
          // persistence this phase).
          alignedView.setEnabled(false);
        }
        setImageEnhancements(
          imageEnhancementsByCamera.value[selectedCamera.value] ?? { ...defaultImageEnhancements },
        );
        syncPercentileStretchSupported(selectedCamera.value);
        /**
         * With shared colors, capture every type/group color present in this
         * dataset (including ordinal defaults for types that were never
         * hand-edited) into the shared store — not only the last edited one.
         * Existing shared overrides win; new keys are tagged with this dataset.
         */
        if (loadedGlobalStyles) {
          const source = {
            sourceDatasetId: datasetId.value,
            sourceDatasetName: datasetName.value || meta.name,
          };
          const typeSeed = seedSharedStyles(
            globalTypeStyles.value,
            trackStyleManager.getTypeStyles(trackFilters.allTypes),
            source,
          );
          const groupSeed = seedSharedStyles(
            globalGroupStyles.value,
            groupStyleManager.getTypeStyles(groupFilters.allTypes),
            source,
          );
          if (typeSeed.changed || groupSeed.changed) {
            globalTypeStyles.value = typeSeed.next;
            globalGroupStyles.value = groupSeed.next;
            trackStyleManager.populateTypeStyles({
              ...datasetTypeStyles.value,
              ...globalTypeStyles.value,
            });
            groupStyleManager.populateTypeStyles({
              ...datasetGroupStyles.value,
              ...globalGroupStyles.value,
            });
            if (saveGlobalStyleSettings) {
              saveGlobalStyleSettings({
                customTypeStyling: globalTypeStyles.value,
                customGroupStyling: globalGroupStyles.value,
              });
            }
          }
        }
        annotationUndo.start();
        progress.loaded = true;
        fetchSelectedCameraHistogram().catch(() => {});
        // If multiCam add Tools and remove group Tools
        if (cameraStore.camMap.value.size > 1) {
          context.unregister({
            description: 'Group Manager',
            component: GroupSidebarVue,
          });
          context.register({
            component: MultiCamToolsVue,
            description: 'Multi Camera Tools',
          });
          // Camera registration applies to true multi-camera datasets only;
          // stereo pairs are aligned by their calibration file instead.
          if (subType.value !== 'stereo') {
            context.register({
              component: RegistrationToolsVue,
              description: 'Camera Registration',
            });
          } else {
            context.unregister({
              component: RegistrationToolsVue,
              description: 'Camera Registration',
            });
          }
        } else {
          context.unregister({
            component: MultiCamToolsVue,
            description: 'Multi Camera Tools',
          });
          context.unregister({
            component: RegistrationToolsVue,
            description: 'Camera Registration',
          });
          context.register({
            description: 'Group Manager',
            component: GroupSidebarVue,
          });
        }
      } catch (err) {
        progress.loaded = false;
        console.error(err);
        const errorEl = document.createElement('div');
        errorEl.innerHTML = getResponseError(err);
        loadError.value = errorEl.innerText
          .concat(". If you don't know how to resolve this, please contact the server administrator.");
        emit('load-error', loadError.value);
        throw err;
      }
    };
    function forwardLoadError(message: string, largeImage?: boolean) {
      emit('load-error', message, largeImage);
    }
    loadData();

    /**
     * Apply a deep link (initialFrame / initialTrackId) once: after the
     * annotations are loaded and every camera shows its first frame. Annotators
     * ignore seeks before then, and an image camera reports its frame range
     * well before it is ready.
     */
    let initialFocusApplied = false;
    const mediaReady = computed(() => {
      const { getController } = aggregateController.value;
      try {
        return multiCamList.value.every((camera) => getController(camera).ready.value);
      } catch {
        // A camera of the dataset has not mounted yet.
        return false;
      }
    });
    watch(
      () => [progress.loaded, mediaReady.value, aggregateController.value.maxFrame.value] as const,
      ([loaded, ready, maxFrame]) => {
        if (initialFocusApplied || !loaded || !ready) return;
        if (props.initialFrame === undefined && props.initialTrackId === undefined) return;
        if (props.initialFrame !== undefined && maxFrame <= 0) return;
        initialFocusApplied = true;
        nextTick(() => {
          if (props.initialFrame !== undefined) {
            handler.seekFrame(Math.min(props.initialFrame, maxFrame));
          }
          if (props.initialTrackId !== undefined
            && cameraStore.getAnyPossibleTrack(props.initialTrackId)) {
            handler.trackSelect(props.initialTrackId, false);
          }
        });
      },
      { immediate: true },
    );

    const reloadAnnotations = async () => {
      progress.loaded = false;
      discardChanges();
      Object.values(debouncedSaves).forEach((fn) => fn.cancel());
      Object.keys(debouncedSaves).forEach((k) => delete debouncedSaves[k]);
      Object.values(debouncedApplyUrlsByCam).forEach((fn) => fn.cancel());
      Object.keys(debouncedApplyUrlsByCam).forEach((k) => delete debouncedApplyUrlsByCam[k]);
      Object.keys(previousStretchByCam).forEach((k) => delete previousStretchByCam[k]);
      imageEnhancementsByCamera.value = {};
      cameraTypesByCamera.value = {};
      percentileStretchSupportedByCamera.value = {};
      setPercentileStretchSupported(false);
      setPercentileHistogram(null);
      setPercentileHistogramLoading(false);
      cameraStore.clearAll();
      mediaControllerClear();
      await loadData();
      displayComparisons.value = props.comparisonSets.length
        ? props.comparisonSets.slice(0, 1) : props.comparisonSets;
    };

    /** Detections carrying a length, over every camera; read after a pipeline reload. */
    const measuredDetectionCount = () => {
      let count = 0;
      cameraStore.camMap.value.forEach(({ trackStore }) => {
        count += countMeasuredDetections(
          trackStore.annotationIds.value.map((id) => trackStore.get(id)),
        );
      });
      return count;
    };

    watch(datasetId, reloadAnnotations);
    watch(readonlyState, () => handler.trackSelect(null, false));
    // Update segmentation recipe when frame changes to show only current frame's points
    watch(() => time.frame.value, (newFrame) => {
      segmentationRecipe.handleFrameChange(newFrame);
    });

    /*
     * Track 3D Viewer: plots detection positions in 3D, read from stereo3d_x/y/z,
     * or the midpoint_x/y/z (or head/tail) stereo measurement writes.
     */
    const showTrack3dViewer = ref(false);
    // Positions may arrive without definitions (stereo measurement, a pipeline
    // or an annotation upload), so the loaded tracks are checked too, and each
    // edited track afterwards (see markChangesPending). The flag keeps its
    // value while annotations reload, so an open viewer is not closed by it.
    watch(() => progress.loaded, (loaded) => {
      if (!loaded) return;
      tracksHaveStereo3dValues.value = hasStereo3dValues(
        Array.from(cameraStore.camMap.value.values())
          .flatMap(({ trackStore }) => Array.from(trackStore.annotationMap.values())),
      );
    }, { immediate: true });
    const hasStereo3dAttributes = computed(
      () => isStereo3dReady(attributes.value) || tracksHaveStereo3dValues.value,
    );
    const showTrack3dViewerToggle = computed(() => progress.loaded && hasStereo3dAttributes.value);
    watch(hasStereo3dAttributes, (ready) => {
      const item = { description: 'Track Viewer Settings', component: TrackViewerSettings };
      if (ready) {
        context.register(item);
      } else {
        context.unregister(item);
        showTrack3dViewer.value = false;
      }
    }, { immediate: true });
    const track3dViewerAbove = computed(
      () => showTrack3dViewer.value && clientSettings.layoutSettings.track3dViewer === 'above',
    );
    const track3dViewerBeside = computed(() => showTrack3dViewer.value && !track3dViewerAbove.value);
    // Registration picks points on both cameras of a pair, so it keeps them all.
    const onlySelectedCamera = computed(() => track3dViewerBeside.value
      && clientSettings.layoutSettings.track3dViewer === 'selected'
      && !registrationActive.value);
    const hiddenBy3dViewer = (camera: string) => (
      onlySelectedCamera.value && camera !== selectedCamera.value
    );
    // The viewer takes the hidden camera's side, so the shown one stays put.
    const track3dViewerOrder = computed(() => (
      onlySelectedCamera.value && multiCamList.value.indexOf(selectedCamera.value) > 0 ? -1 : 1
    ));
    // The stereo rig, so the viewer can draw its cameras
    const rigCalibration = ref(null as DatasetStereoCalibration | null);
    let rigCalibrationRequest = 0;
    watch([showTrack3dViewer, datasetId], async ([show]) => {
      rigCalibrationRequest += 1;
      const request = rigCalibrationRequest;
      rigCalibration.value = null;
      if (!show || subType.value !== 'stereo') return;
      let calibration: DatasetStereoCalibration | null = null;
      try {
        calibration = (await getDatasetCalibration(parentDatasetId(datasetId.value)))
          ?.calibration ?? null;
      } catch {
        calibration = null;
      }
      if (request === rigCalibrationRequest) rigCalibration.value = calibration;
    });
    onBeforeUnmount(() => {
      context.unregister({ description: 'Track Viewer Settings', component: TrackViewerSettings });
    });

    function handleResize() {
      if (controlsRef.value) {
        controlsHeight.value = controlsRef.value.$el.clientHeight;
      }
      onResize();
    }
    const observer = new ResizeObserver(handleResize);
    /* On a reload this will watch the controls element and add on observer
     * so that once done loading the or if the controlsRef is collapsed it will resize all cameras
    */
    watch(controlsRef, (next, previous) => {
      if (previous) observer.unobserve(previous.$el);
      if (next) observer.observe(next.$el);
    });
    // Also watch the camera-pane area itself. The bottom layout has its own
    // panes container, which can resize independently of the controls.
    const cameraPanesRef = ref<HTMLElement>();
    watch(cameraPanesRef, (el, previous) => {
      if (previous) observer.unobserve(previous);
      if (el) observer.observe(el);
    });
    // Opening/closing the context sidebar shrinks or widens the camera panes,
    // but nothing else notices: the only ResizeObserver watches the controls
    // bar, which is position:absolute in side layout and so keeps its content
    // width when the panes resize. Trigger a resize explicitly so the panes'
    // GeoJS size() stays in sync (an unnoticed shrink leaves content anchored
    // in a corner).
    watch([controlsCollapsed, sidebarMode, () => context.state.active, showTrack3dViewer], async () => {
      await nextTick();
      handleResize();
    });
    watch([
      track3dViewerAbove,
      () => multiCamList.value.filter((camera) => !hiddenBy3dViewer(camera)).join(),
    ], async () => {
      await nextTick();
      handleResize();
    });
    onBeforeUnmount(() => {
      debouncedAutoSave.cancel();
      Object.values(debouncedApplyUrlsByCam).forEach((fn) => fn.cancel());
      debouncedFetchHistogram.cancel();
      Object.values(debouncedSaves).forEach((fn) => fn.flush());
      scheduleGlobalStylePersist.flush();
      observer.disconnect();
    });

    const globalHandler = {
      ...handler,
      save,
      trackSplit,
      setAttribute,
      deleteAttribute,
      reloadAnnotations,
      setSVGFilters,
      selectCamera,
      linkCameraTrack,
      unlinkCameraTrack,
      setChange: handleSetChange,
    };

    const useAttributeFilters = {
      attributeFilters,
      addAttributeFilter,
      deleteAttributeFilter,
      modifyAttributeFilter,
      sortAndFilterAttributes,
      setTimelineEnabled,
      setTimelineFilter,
      attributeTimelineData,
      timelineFilter,
      timelineEnabled,

    };

    provideAnnotator(
      {
        annotatorPreferences: toRef(clientSettings, 'annotatorPreferences'),
        attributes,
        cameraStore,
        cameraRegistration,
        alignedView,
        trackViewerSettingsStore,
        datasetId,
        editingMode,
        groupFilters,
        groupStyleManager,
        multiSelectList,
        pendingSaveCount,
        progress,
        // undefined (not 0) when no revision is selected: revision 0 is the
        // empty revision, so 0 would export and show no annotations.
        revisionId: toRef(props, 'revision'),
        annotationSet: toRef(props, 'currentSet'),
        annotationSets: sets,
        comparisonSets: toRef(props, 'comparisonSets'),
        segmentationPoints,
        segmentationCursorLoading,
        selectedCamera,
        selectedKey,
        placingLinePoint,
        selectedTrackId,
        editingMultiTrack,
        editingGroupId,
        time,
        trackFilters,
        trackStyleManager,
        visibleModes,
        readOnlyMode: readonlyState,
        imageEnhancements,
        percentileStretchSupported,
        percentileHistogram,
        percentileHistogramLoading,
      },
      globalHandler,
      useAttributeFilters,
    );

    const disableAnnotationFilters = computed(() => (
      trackFilters.disableAnnotationFilters.value
    ));
    const saveTooltipText = computed(() => {
      if (readonlyState.value) {
        return readonlyReason.value
          ? `Read only mode (${readonlyReason.value}), cannot save changes`
          : 'Read only mode, cannot save changes';
      }
      if (saveInProgress.value) {
        return 'Saving changes...';
      }
      const changeLabel = pendingSaveCount.value === 1 ? 'change' : 'changes';
      let tooltip = `Save ${pendingSaveCount.value} ${changeLabel}`;
      if (clientSettings.autoSaveSettings.enabled) {
        tooltip += `. Auto-save is on (delay: ${clientSettings.autoSaveSettings.delaySeconds} seconds)`;
      }
      return tooltip;
    });
    const showMultiCamToolbar = computed(() => (
      typeof window !== 'undefined'
      && multiCamList.value.length > 1
      && clientSettings.multiCamSettings.showToolbar
    ));

    function seekToFrame(frame: number) {
      // `frame` arrives in the selected camera's own local frame space (track
      // begin/end from TrackItem/TrackList/TrackDetailsPanel, keyframe
      // navigation, BottomPanel...). Under an aligned timeline (SEAL feature
      // 5) the aggregate seek() expects a global slot index, so translate via
      // seekCameraFrame -- a passthrough when alignment isn't active.
      try {
        aggregateController.value.seekCameraFrame(selectedCamera.value, frame);
      } catch {
        // Ignore seek requests while controllers are initializing.
      }
    }

    function resetAggregateZoom() {
      try {
        aggregateController.value.resetZoom();
      } catch {
        // Ignore reset requests while controllers are initializing.
      }
    }

    // For bottom panel details view
    const selectedTrackForDetails = computed(() => {
      if (selectedTrackId.value !== null) {
        return cameraStore.getAnyTrack(selectedTrackId.value);
      }
      return null;
    });

    // Determine if confidence should be shown first (multiple types) or last (0-1 types)
    const showConfidenceFirst = computed(() => {
      if (selectedTrackForDetails.value) {
        return selectedTrackForDetails.value.confidencePairs.length > 1;
      }
      return false;
    });

    // Check if track has any track-level attributes set
    const hasTrackAttributes = computed(() => {
      if (selectedTrackForDetails.value && selectedTrackForDetails.value.attributes) {
        const attrs = selectedTrackForDetails.value.attributes;
        // Check if any non-userAttributes keys exist with values
        return Object.keys(attrs).some(
          (key) => key !== 'userAttributes' && attrs[key] !== undefined,
        );
      }
      return false;
    });

    // Determine attribute order: true = track first, false = detection first
    // If track has attributes, show track first; otherwise show detection first
    const showTrackAttributesFirst = computed(() => hasTrackAttributes.value);

    // Attribute editing state for bottom panel
    const editIndividual: Ref<Attribute | null> = ref(null);
    const editingAttribute: Ref<Attribute | null> = ref(null);
    const editingError: Ref<string | null> = ref(null);

    function setEditIndividual(attribute: Attribute | null) {
      editIndividual.value = attribute;
    }

    function resetEditIndividual(event: MouseEvent) {
      if (editIndividual.value) {
        const path = event.composedPath() as HTMLElement[];
        const inputs = ['INPUT', 'SELECT'];
        if (
          path.find(
            (item: HTMLElement) => (item.classList && item.classList.contains('v-input'))
              || inputs.includes(item.nodeName),
          )
        ) {
          return;
        }
        editIndividual.value = null;
      }
    }

    function addAttribute(type: 'Track' | 'Detection') {
      const belongs = type.toLowerCase() as 'track' | 'detection';
      editingAttribute.value = {
        belongs,
        datatype: 'text',
        name: `New${type}Attribute`,
        key: '',
      };
    }

    function editAttribute(attribute: Attribute) {
      editingAttribute.value = attribute;
    }

    async function closeAttributeEditor() {
      editingAttribute.value = null;
      editingError.value = null;
    }

    async function saveAttributeHandler({ data, oldAttribute, close }: {
      oldAttribute?: Attribute;
      data: Attribute;
      close: boolean;
    }) {
      editingError.value = null;
      if (!oldAttribute && attributes.value.some((attribute) => (
        attribute.name === data.name
        && attribute.belongs === data.belongs))) {
        editingError.value = 'Attribute with that name exists';
        return;
      }
      try {
        await setAttribute({ data, oldAttribute });
      } catch (err) {
        editingError.value = (err as Error).message;
      }
      if (!editingError.value && close) {
        closeAttributeEditor();
      }
    }

    async function deleteAttributeHandler(data: Attribute) {
      editingError.value = null;
      try {
        await deleteAttribute({ data });
      } catch (err) {
        editingError.value = (err as Error).message;
      }
      if (!editingError.value) {
        closeAttributeEditor();
      }
    }

    function cameraAnnotatorComponent(camera: string): string {
      const type = cameraTypesByCamera.value[camera] ?? datasetType.value;
      if (type === 'image-sequence') {
        return 'image-annotator';
      }
      if (type === 'video') {
        return nativeVideoPath.value[camera] ? 'native-video-annotator' : 'video-annotator';
      }
      return 'large-image-annotator';
    }

    function cameraEnhOutputs(camera: string) {
      return computeOutputs(
        imageEnhancementsByCamera.value[camera] ?? defaultImageEnhancements,
      );
    }

    function isCameraDefault(camera: string): boolean {
      return computeIsDefault(
        effectiveImageEnhancements(
          imageEnhancementsByCamera.value[camera] ?? defaultImageEnhancements,
          cameraSupportsPercentileStretch(camera),
        ),
      );
    }

    function cameraPercentileStretch(camera: string): PercentileStretch | null {
      const effective = effectiveImageEnhancements(
        imageEnhancementsByCamera.value[camera] ?? defaultImageEnhancements,
        cameraSupportsPercentileStretch(camera),
      );
      return effective.percentileStretch ?? null;
    }

    return {
      /* props */
      aggregateController,
      confidenceFilters: trackFilters.confidenceFilters,
      cameraStore,
      controlsRef,
      cameraPanesRef,
      controlsHeight,
      showTrack3dViewer,
      showTrack3dViewerToggle,
      track3dViewerAbove,
      track3dViewerBeside,
      track3dViewerOrder,
      hiddenBy3dViewer,
      rigCalibration,
      controlsCollapsed,
      sideBarCollapsed,
      editorMenuRef,
      onTextQueryServiceReady,
      onTextQuerySubmit,
      sidebarMode,
      cycleSidebarMode,
      sidebarModeIcon,
      sidebarModeTooltip,
      registrationActive,
      bottomRightPanelView,
      toggleBottomRightPanel,
      colorBy,
      clientSettings,
      datasetName,
      datasetType,
      cameraAnnotatorComponent,
      subType,
      editingTrack,
      editingMode,
      editingDetails,
      eventChartData,
      groupChartData,
      imageData,
      lineChartData,
      loadError,
      forwardLoadError,
      multiSelectActive,
      lassoModeActive: lassoMode.lassoModeActive,
      lassoDrawing: lassoMode.lassoDrawing,
      pendingSaveCount,
      progress,
      progressValue,
      saveInProgress,
      segmentGap,
      segmentGapUnavailable,
      segmentGapStores,
      segmentGapProgress: segmentInterpolated.progress,
      startSegmentGap,
      segmentGapFollowing: followSegmentGap.following,
      toggleSegmentGapFollow: followSegmentGap.toggle,
      // Moving on would discard a click or drag the user just started on the image.
      stopSegmentGapFollow: () => { followSegmentGap.stop(); followSegmentAhead.stop(); },
      cancelSegmentGap: segmentInterpolated.cancel,
      segmentAheadShown,
      segmentAheadStart,
      segmentAheadLastFrame,
      segmentAheadMenu,
      segmentGapMenu,
      segmentGapControls,
      openSegmentGap,
      segmentAheadShowsFrames,
      segmentAheadControls,
      openSegmentAhead,
      segmentAheadUnavailable,
      segmentAheadProgress: segmentAheadRun.progress,
      segmentAheadPreview,
      seekSegmentAhead,
      startSegmentAhead,
      segmentAheadFollowing: followSegmentAhead.following,
      toggleSegmentAheadFollow: followSegmentAhead.toggle,
      toggleSegmentAheadPause: segmentAheadRun.togglePause,
      cancelSegmentAhead: segmentAheadRun.cancel,
      canUndoAnnotation,
      undoAnnotation,
      runAnnotationOperation,
      showUserSettingsDialog,
      onGlobalStylesChange,
      playbackComponent,
      recipes,
      segmentationRecipe,
      selectedFeatureHandle,
      selectedFeatureHandles,
      selectedTrackId,
      editingGroupId,
      selectedKey,
      placingLinePoint,
      loneLinePoint,
      trackFilters,
      videoUrl,
      nativeVideoPath,
      usesNativePlayback,
      visibleModes,
      frameRate: time.frameRate,
      originalFps: time.originalFps,
      context,
      readonlyState,
      linkingState,
      cameraEnhOutputs,
      isCameraDefault,
      cameraPercentileStretch,
      disableAnnotationFilters,
      trackStyleManager,
      visible: () => visible() || unsavedChangesDialog.value?.show === true,
      selectedTrackForDetails,
      showConfidenceFirst,
      showTrackAttributesFirst,
      attributes,
      datasetId,
      /* Attribute editing for bottom panel */
      editIndividual,
      editingAttribute,
      editingError,
      setEditIndividual,
      resetEditIndividual,
      addAttribute,
      editAttribute,
      closeAttributeEditor,
      saveAttributeHandler,
      deleteAttributeHandler,
      saveTooltipText,
      readonlyReason,
      showMultiCamToolbar,
      displayedCameras,
      seekToFrame,
      resetAggregateZoom,
      /* large image methods */
      getTiles,
      getTileURL,
      /* methods */
      handler: globalHandler,
      save,
      saveThreshold,
      saveTimeFilter,
      selectedCameraUpdateTime,
      // multicam
      multiCamList,
      stitchedSideByCamera,
      defaultCamera,
      selectedCamera,
      changeCamera,
      noteRightMouseDown,
      // For Navigation Guarding
      unsavedChangesDialog,
      saveBeforeLeave,
      navigateAwayGuard,
      warnBrowserExit,
      hasUnsavedChanges,
      saveRegistration,
      reloadAnnotations,
      measuredDetectionCount,
      // Annotation Sets,
      sets,
      selectedSet,
      displayComparisons,
      annotationSetColor: trackStyleManager.typeStyling.value.annotationSetColor,
    };
  },
});
</script>

<template>
  <v-main data-testid="annotator-shell" class="viewer">
    <unsaved-changes-dialog
      ref="unsavedChangesDialog"
      :save="saveBeforeLeave"
      :saving="saveInProgress"
      :readonly="readonlyState"
    />
    <v-app-bar
      data-testid="annotator-appbar"
      extension-height="56"
    >
      <slot name="title" />
      <span
        class="text-title-large pl-3 flex-row"
        style="white-space:nowrap;overflow:hidden;text-overflow: ellipsis;"
      >
        <slot name="dataset-name-prefix" />
        {{ datasetName }}
        <v-tooltip
          v-if="currentSet || sets.length > 0 || comparisonSets.length"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-chip
              variant="outlined"
              :color="annotationSetColor(currentSet || 'default')"
              size="small"
              v-bind="props"
              @click="context.toggle('AnnotationSets')"
            > {{ currentSet || 'default' }}</v-chip>

          </template>
          <span>Custom Annotation Set.  Click to open the Annotation Set Settings</span>
        </v-tooltip>
        <span
          v-if="displayComparisons && displayComparisons.length"
          style="font-size:small"
          class="px-2"
        > Comparing: </span>

        <v-tooltip
          v-if="displayComparisons && displayComparisons.length"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-chip
              class="pl-2"
              size="small"
              variant="outlined"
              :color="annotationSetColor(displayComparisons[0] || 'default')"
              v-bind="props"
            > {{ displayComparisons[0] }}</v-chip>
          </template>
          Click on the {{ currentSet || 'default' }} chip to open the Comparison Menu
        </v-tooltip>
        <v-tooltip
          v-if="annotationSourceLabel"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-chip
              class="ml-2 annotation-source-chip"
              size="small"
              variant="outlined"
              color="info"
              v-bind="props"
            >
              <v-icon
                size="small"
                start
              >
                mdi-chart-box-outline
              </v-icon>
              {{ annotationSourceLabel }}
              <v-icon
                v-if="annotationSourceReturnable"
                size="small"
                end
                class="ml-1"
                @click.stop="$emit('return-to-current-annotations')"
              >
                mdi-close
              </v-icon>
            </v-chip>
          </template>
          <span>
            Annotations from a scoring result.
            <template v-if="annotationSourceReturnable">
              Click the close icon to return to the dataset's current annotations.
            </template>
          </span>
        </v-tooltip>
        <v-tooltip
          v-if="usesNativePlayback"
          location="bottom"
          max-width="360"
        >
          <template #activator="{ props }">
            <v-chip
              class="ml-2 native-playback-chip"
              size="small"
              variant="outlined"
              color="success"
              v-bind="props"
            >
              <v-icon
                size="small"
                start
              >
                mdi-filmstrip
              </v-icon>
              Native playback
            </v-chip>
          </template>
          <span>
            This video wasn't transcoded. Frames are decoded on demand from the
            original file, so it was available right away and uses no extra disk space.
            Playback is limited: it's best for stepping through frames, and continuous
            playback may stutter or run slower than real time on large or
            high-resolution videos. Jumping to a new spot can take a moment,
            there is no audio, and the playback speed setting has no effect.
            The original video file must stay where it was imported from.
          </span>
        </v-tooltip>
        <div
          v-if="readonlyState"
          class="mx-auto my-0 pa-0"
          style="line-height:0.2em;"
        >
          <v-tooltip
            location="bottom"
          >
            <template #activator="{ props }">
              <v-chip
                class="bg-warning pr-1"
                style="white-space:nowrap;display:inline"
                size="small"
                v-bind="props"
              >
                Read Only Mode
                <v-icon
                  class="pl-1"
                  size="small"
                >mdi-information-outline</v-icon>
              </v-chip>
            </template>
            <span>
              Read Only Mode<template v-if="readonlyReason"> ({{ readonlyReason }})</template>:
              Editing, Deleting and Importing actions are disabled
            </span>
          </v-tooltip>
        </div>
      </span>
      <v-spacer />
      <template #extension>
        <!--
          No sidebar while registering: the picking panes want the room, and
          the bottom layout in particular doesn't lay them out usably. The
          panel collapses the sidebar on open and restores it on close, so
          the toggle is simply not offered in between.
        -->
        <v-tooltip
          v-if="!registrationActive"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-icon
              data-testid="annotator-sidebar-mode-btn"
              v-bind="props"
              @click="cycleSidebarMode"
            >
              {{ sidebarModeIcon }}
            </v-icon>
          </template>
          <span>{{ sidebarModeTooltip }}</span>
        </v-tooltip>

        <EditorMenu
          ref="editorMenuRef"
          v-bind="{
            editingMode,
            visibleModes,
            editingTrack,
            recipes,
            multiSelectActive,
            editingDetails,
            loneLinePoint,
            placingLinePoint,
            groupEditActive: editingGroupId !== null,
            lassoModeActive: !readonlyState && lassoModeActive,
            lassoDrawing: !readonlyState && lassoDrawing,
            textQueryEnabled,
            textQueryAvailable,
            checkTextQueryAvailable,
            autoPopulateBusy,
            autoPopulateStatus,
            segmentAhead: segmentAheadMenu,
            segmentGap: segmentGapMenu,
          }"
          v-model:tail-settings="clientSettings.annotatorPreferences.trackTails"
          v-model:show-user-created-icon="clientSettings.annotatorPreferences.showUserCreatedIcon"
          v-model:show-suppressed-tags="clientSettings.annotatorPreferences.showSuppressedTags"
          v-model:suppression-display="clientSettings.annotatorPreferences.suppressionDisplay"
          :has-selected-track="selectedTrackId !== null"
          :disabled="readonlyState || linkingState || !progress.loaded"
          @set-annotation-state="handler.setAnnotationState"
          @exit-edit="handler.trackAbort"
          @confirm-segmentation="handler.segmentationConfirmAndExit"
          @segment-gap="openSegmentGap"
          @segment-ahead="openSegmentAhead"
          @cancel-auto-populate="$emit('cancel-auto-populate')"
          @text-query-init="$emit('text-query-init')"
          @text-query="onTextQuerySubmit"
          @text-query-all-frames="$emit('text-query-all-frames', $event)"
          @open-external-link="$emit('open-external-link', $event)"
        >
          <template #annotation-tools>
            <SegmentInterpolated
              v-if="segmentGap || segmentGapProgress"
              ref="segmentGapControls"
              :range="segmentGap"
              :progress="segmentGapProgress"
              :mask="segmentGapStores.mask"
              :points="segmentGapStores.points"
              :unavailable="segmentGapUnavailable"
              :camera="multiCamList.length > 1 ? selectedCamera : ''"
              :following="segmentGapFollowing"
              @toggle-follow="toggleSegmentGapFollow"
              @start="startSegmentGap"
              @cancel="cancelSegmentGap"
            />
            <SegmentAhead
              v-if="segmentAheadShown || segmentAheadProgress"
              ref="segmentAheadControls"
              :start-frame="segmentAheadStart"
              :last-frame="segmentAheadLastFrame"
              :progress="segmentAheadProgress"
              :mask="segmentGapStores.mask"
              :points="segmentGapStores.points"
              :unavailable="segmentAheadUnavailable"
              :camera="multiCamList.length > 1 ? selectedCamera : ''"
              :following="segmentAheadFollowing"
              :shows-frames="segmentAheadShowsFrames"
              :frame-preview="segmentAheadPreview"
              @toggle-follow="toggleSegmentAheadFollow"
              @toggle-pause="toggleSegmentAheadPause"
              @seek="seekSegmentAhead"
              @start="startSegmentAhead"
              @cancel="cancelSegmentAhead"
            />
          </template>
          <template #delete-controls>
            <delete-controls
              v-bind="{
                editingMode,
                selectedFeatureHandle,
                selectedPointCount: selectedFeatureHandles.length,
                loneLinePoint,
                placingLinePoint,
              }"
              class="mr-2"
              @delete-point="handler.removePoint"
              @delete-annotation="handler.removeAnnotation"
              @add-hole="handler.addHole"
              @add-polygon="handler.addPolygon"
              @place-line-point="handler.placeLinePoint"
              @finish-line-point="handler.finishLinePoint"
            />
          </template>
          <template
            v-if="showMultiCamToolbar && multiCamList.length > 1 && clientSettings.multiCamSettings.showToolbar"
            #multicam-controls
          >
            <multi-cam-toolbar />
          </template>
        </EditorMenu>
        <v-select
          v-if="showMultiCamToolbar && multiCamList.length > 1"
          :model-value="selectedCamera"
          :items="multiCamList"
          label="Camera"
          class="mx-1 flex-grow-0 flex-shrink-1 camera-select"
          :menu-props="{ minWidth: 140 }"
          variant="outlined"
          hide-details
          density="compact"
          @update:model-value="changeCamera"
        >
          <template #item="{ props, item }">
            <v-list-item
              v-bind="props"
              :title="`${item} ${item === defaultCamera ? '(Default)' : ''}`"
            />
          </template>
        </v-select>
        <aligned-view-toggle v-if="multiCamList.length > 1 && subType !== 'stereo'" />
        <track3d-viewer-toggle
          v-if="showTrack3dViewerToggle"
          v-model="showTrack3dViewer"
          v-model:layout="clientSettings.layoutSettings.track3dViewer"
          :multi-camera="multiCamList.length > 1"
        />

        <slot name="extension-right" />

        <v-divider
          vertical
          class="mx-2"
        />
        <v-tooltip
          location="bottom"
          :z-index="20"
        >
          <template #activator="{ props }">
            <v-icon
              data-testid="annotator-context-toggle-btn"
              v-bind="props"
              @click="context.toggle(undefined)"
            >
              {{ context.state.active ? 'mdi-chevron-right-box' : 'mdi-chevron-left-box' }}
            </v-icon>
          </template>
          <span>Menus for Advanced Tools/Settings</span>
        </v-tooltip>
      </template>

      <slot name="title-right" />
      <user-guide-button annotating />
      <v-tooltip location="bottom">
        <template #activator="{ props }">
          <span v-bind="props">
            <v-btn
              icon
              aria-label="Undo last annotation change"
              :disabled="!canUndoAnnotation"
              @click="undoAnnotation"
            >
              <v-icon>mdi-undo</v-icon>
            </v-btn>
          </span>
        </template>
        <span>Undo last annotation change (Ctrl+Z / ⌘Z)</span>
      </v-tooltip>
      <v-tooltip location="bottom">
        <template #activator="{ props }">
          <div v-bind="props">
            <v-btn
              icon
              @click="showUserSettingsDialog = true"
            >
              <v-icon>mdi-cog</v-icon>
            </v-btn>
          </div>
        </template>
        <span>User settings</span>
      </v-tooltip>

      <v-tooltip
        location="bottom"
      >
        <template #activator="{ props }">
          <v-badge
            floating
            location="bottom end"
            :color="readonlyState ? 'warning' : 'primary'"
            :icon="readonlyState ? 'mdi-exclamation-thick' : undefined"
            :content="!readonlyState ? pendingSaveCount : undefined"
            :model-value="readonlyState || pendingSaveCount > 0"
            offset-x="14"
            offset-y="18"
          >
            <v-btn
              icon
              :disabled="readonlyState || pendingSaveCount === 0 || saveInProgress"
              v-bind="props"
              @click="save(currentSet)"
            >
              <v-icon :class="{ 'mdi-spin': saveInProgress }">
                {{
                  saveInProgress
                    ? 'mdi-loading'
                    : (clientSettings.autoSaveSettings.enabled ? 'mdi-content-save-cog' : 'mdi-content-save')
                }}
              </v-icon>
            </v-btn>
          </v-badge>
        </template>
        <span>
          {{ saveTooltipText }}
        </span>
      </v-tooltip>
    </v-app-bar>
    <UserSettingsDialog
      :model-value="showUserSettingsDialog"
      @update:model-value="showUserSettingsDialog = $event"
      @styles-change="onGlobalStylesChange"
    />

    <!-- Standard layout (left sidebar visible or hidden) -->
    <v-row
      v-if="sidebarMode === 'left' || sidebarMode === 'collapsed'"
      data-testid="annotator-layout-standard"
      no-gutters
      class="fill-height"
      style="min-width: 700px;"
    >
      <sidebar
        v-if="sidebarMode === 'left'"
        :is-stereo-dataset="subType === 'stereo'"
        @track-seek="seekToFrame($event)"
      >
        <template #default>
          <v-divider />
          <primary-attribute-track-filter
            :toggle="context.toggle"
          />
          <ConfidenceFilter
            v-if="context.state.active !== 'TypeThreshold'"
            v-model:confidence="confidenceFilters.default"
            class="ma-2 mb-0"
            :disabled="disableAnnotationFilters"
            @end="saveThreshold"
          >
            <a
              style="text-decoration: underline; color: white;"
              @click="context.toggle('TypeThreshold')"
            >
              Advanced
            </a>
          </ConfidenceFilter>
        </template>
      </sidebar>
      <v-col
        data-testid="annotator-main"
        style="position: relative;"
        class="d-flex flex-column flex-grow-1 flex-shrink-0"
      >
        <div
          v-if="progress.loaded"
          v-mousetrap="[
            { bind: 'n', handler: () => !readonlyState && handler.trackAdd() },
            { bind: 'r', handler: () => resetAggregateZoom() },
            { bind: 'esc', handler: () => handler.trackAbort() },
            { bind: 'e', handler: () => multiCamList.length === 1 && selectedTrackId !== null && handler.trackEdit(selectedTrackId) },
          ]"
          class="d-flex flex-column flex-grow-1 flex-shrink-0"
        >
          <div
            v-if="track3dViewerAbove"
            data-testid="annotator-track-3d-viewer"
            class="track-3d-viewer-pane"
          >
            <TrackViewer :calibration="rigCalibration" />
          </div>
          <div
            ref="cameraPanesRef"
            data-testid="annotator-camera-panes"
            class="d-flex flex-grow-1 flex-shrink-0"
            :style="showTrack3dViewer ? { minHeight: 0, flexBasis: 0 } : undefined"
            @pointerdown.capture="stopSegmentGapFollow"
          >
            <!--
              Hidden panes swap to Vuetify's d-none instead of using v-show:
              d-flex is `display: flex !important`, which defeats v-show's
              inline `display: none`. Panes stay mounted either way, so their
              viewers keep state.
            -->
            <div
              v-for="camera in multiCamList"
              :key="camera"
              :data-testid="'annotator-camera-pane-' + camera"
              :class="[
                displayedCameras.includes(camera) && !hiddenBy3dViewer(camera)
                  ? 'd-flex flex-column flex-grow-1 flex-shrink-0' : 'd-none',
                { 'track-3d-viewer-split': track3dViewerBeside },
              ]"
              :style="{ height: `calc(100% - ${controlsHeight}px)` }"
              @mousedown.left="changeCamera(camera, $event)"
              @mousedown.right="noteRightMouseDown"
              @mouseup.right="changeCamera(camera, $event)"
            >
              <component
                :is="cameraAnnotatorComponent(camera)"
                v-if="(imageData[camera].length || videoUrl[camera] || nativeVideoPath[camera]) && progress.loaded"
                ref="subPlaybackComponent"
                class="fill-height"
                :class="{ 'selected-camera': selectedCamera === camera && camera !== 'singleCam' }"
                v-bind="{
                  imageData: imageData[camera],
                  videoUrl: videoUrl[camera],
                  nativeVideoPath: nativeVideoPath[camera],
                  updateTime: selectedCameraUpdateTime(camera),
                  frameRate,
                  originalFps,
                  camera,
                  imageEnhancementOutputs: cameraEnhOutputs(camera),
                  isDefaultImage: isCameraDefault(camera),
                  getTiles,
                  getTileURL,
                  percentileStretch: cameraPercentileStretch(camera),
                  filterId: `imageEnhancements-${camera}`,
                  stitchedSide: stitchedSideByCamera[camera] || null,
                }"
                @large-image-warning="$emit('large-image-warning', true)"
                @load-error="forwardLoadError"
              >
                <LayerManager :camera="camera" />
              </component>
            </div>
            <div
              v-if="track3dViewerBeside"
              data-testid="annotator-track-3d-viewer"
              class="track-3d-viewer-split"
              :style="{ height: `calc(100% - ${controlsHeight}px)`, order: track3dViewerOrder }"
            >
              <TrackViewer :calibration="rigCalibration" />
            </div>
          </div>
          <ControlsContainer
            ref="controlsRef"
            v-model:collapsed="controlsCollapsed"
            v-bind="{
              lineChartData, eventChartData, groupChartData, datasetType, isDefaultImage: isCameraDefault(selectedCamera),
            }"
          />
        </div>
        <div
          v-else
          data-testid="annotator-loading"
          class="d-flex justify-center align-center fill-height"
        >
          <v-alert
            v-if="loadError"
            type="error"
            prominent
            max-width="60%"
          >
            <p class="ma-2">
              {{ loadError }}
            </p>
          </v-alert>
          <v-progress-circular
            v-else
            :indeterminate="progressValue === 0"
            :model-value="progressValue"
            :transition="false"
            size="100"
            width="15"
            color="light-blue"
            class="main-progress-linear"
            rotate="-90"
          >
            <span v-if="progressValue === 0">Loading</span>
            <span v-else>{{ progressValue }}%</span>
          </v-progress-circular>
        </div>
      </v-col>
      <slot
        name="right-sidebar"
        :sidebar-mode="sidebarMode"
      />
    </v-row>

    <!-- Bottom sidebar layout -->
    <div
      v-else-if="sidebarMode === 'bottom'"
      data-testid="annotator-layout-bottom"
      class="d-flex flex-column fill-height"
      style="min-width: 700px;"
    >
      <div data-testid="annotator-bottom-body" class="d-flex flex-grow-1 flex-shrink-0" style="min-height: 0;">
        <div
          v-if="progress.loaded"
          v-mousetrap="[
            { bind: 'n', handler: () => !readonlyState && handler.trackAdd() },
            { bind: 'r', handler: () => resetAggregateZoom() },
            { bind: 'esc', handler: () => handler.trackAbort() },
            { bind: 'e', handler: () => multiCamList.length === 1 && selectedTrackId !== null && handler.trackEdit(selectedTrackId) },
            { bind: 'a', handler: () => sidebarMode === 'bottom' && toggleBottomRightPanel() },
          ]"
          data-testid="annotator-bottom-main"
          class="d-flex flex-column flex-grow-1 flex-shrink-0"
          style="min-height: 0; min-width: 0;"
        >
          <!-- Video/annotator area -->
          <div
            v-if="track3dViewerAbove"
            data-testid="annotator-track-3d-viewer"
            class="track-3d-viewer-pane"
          >
            <TrackViewer :calibration="rigCalibration" />
          </div>
          <div
            ref="cameraPanesRef"
            data-testid="annotator-camera-panes"
            class="d-flex flex-grow-1 flex-shrink-0"
            style="min-height: 0;"
            @pointerdown.capture="stopSegmentGapFollow"
          >
            <div
              v-for="camera in multiCamList"
              :key="camera"
              :data-testid="'annotator-camera-pane-' + camera"
              :class="[
                hiddenBy3dViewer(camera) ? 'd-none' : 'd-flex flex-column flex-grow-1 flex-shrink-0',
                { 'track-3d-viewer-split': track3dViewerBeside },
              ]"
              @mousedown.left="changeCamera(camera, $event)"
              @mousedown.right="noteRightMouseDown"
              @mouseup.right="changeCamera(camera, $event)"
            >
              <component
                :is="cameraAnnotatorComponent(camera)"
                v-if="(imageData[camera].length || videoUrl[camera] || nativeVideoPath[camera]) && progress.loaded"
                ref="subPlaybackComponent"
                class="fill-height"
                :class="{ 'selected-camera': selectedCamera === camera && camera !== 'singleCam' }"
                v-bind="{
                  imageData: imageData[camera],
                  videoUrl: videoUrl[camera],
                  nativeVideoPath: nativeVideoPath[camera],
                  updateTime: selectedCameraUpdateTime(camera),
                  frameRate,
                  originalFps,
                  camera,
                  imageEnhancementOutputs: cameraEnhOutputs(camera),
                  isDefaultImage: isCameraDefault(camera),
                  getTiles,
                  getTileURL,
                  percentileStretch: cameraPercentileStretch(camera),
                  filterId: `imageEnhancements-${camera}`,
                  stitchedSide: stitchedSideByCamera[camera] || null,
                }"
                @large-image-warning="$emit('large-image-warning', true)"
                @load-error="forwardLoadError"
              >
                <LayerManager :camera="camera" />
              </component>
            </div>
            <div
              v-if="track3dViewerBeside"
              data-testid="annotator-track-3d-viewer"
              class="track-3d-viewer-split"
              :style="{ order: track3dViewerOrder }"
            >
              <TrackViewer :calibration="rigCalibration" />
            </div>
          </div>
          <BottomPanel
            v-model:controls-collapsed="controlsCollapsed"
            :sidebar-mode="sidebarMode"
            :is-stereo-dataset="subType === 'stereo'"
            :line-chart-data="lineChartData"
            :event-chart-data="eventChartData"
            :group-chart-data="groupChartData"
            :dataset-type="datasetType"
            :is-default-image="isCameraDefault(selectedCamera)"
            :client-settings="clientSettings"
            :track-filters="trackFilters"
            :attributes="attributes"
            :frame-rate="frameRate"
            :readonly-state="readonlyState"
            :disable-annotation-filters="disableAnnotationFilters"
            :prompt-visible="visible"
            :confidence-filters="confidenceFilters"
            :aggregate-seek="seekToFrame"
            :track-style-manager="trackStyleManager"
            :bottom-right-panel-view="bottomRightPanelView"
            :toggle-bottom-right-panel="toggleBottomRightPanel"
            :selected-track-for-details="selectedTrackForDetails ?? undefined"
            :show-confidence-first="showConfidenceFirst"
            :show-track-attributes-first="showTrackAttributesFirst"
            :edit-individual="editIndividual ?? undefined"
            :set-edit-individual="setEditIndividual"
            :reset-edit-individual="resetEditIndividual"
            :add-attribute="addAttribute"
            :edit-attribute="editAttribute"
            :save-threshold="saveThreshold"
            @controls-mounted="controlsRef = $event"
          />
        </div>
        <div
          v-else
          data-testid="annotator-loading"
          class="d-flex justify-center align-center fill-height flex-grow-1 flex-shrink-0"
          style="min-width: 0;"
        >
          <v-alert
            v-if="loadError"
            type="error"
            prominent
            max-width="60%"
          >
            <p class="ma-2">
              {{ loadError }}
            </p>
          </v-alert>
          <v-progress-circular
            v-else
            :indeterminate="progressValue === 0"
            :model-value="progressValue"
            :transition="false"
            size="100"
            width="15"
            color="light-blue"
            class="main-progress-linear"
            rotate="-90"
          >
            <span v-if="progressValue === 0">Loading</span>
            <span v-else>{{ progressValue }}%</span>
          </v-progress-circular>
        </div>
        <slot
          name="right-sidebar"
          :sidebar-mode="sidebarMode"
        />
      </div>
    </div>
    <!-- Attribute editor dialog for bottom panel -->
    <v-dialog
      :model-value="editingAttribute != null"
      max-width="550"
      @click:outside="closeAttributeEditor"
      @keydown.esc.stop="closeAttributeEditor"
    >
      <AttributeEditor
        v-if="editingAttribute != null"
        :selected-attribute="editingAttribute"
        :error="editingError ?? undefined"
        @close="closeAttributeEditor"
        @save="saveAttributeHandler"
        @delete="deleteAttributeHandler"
      />
    </v-dialog>
  </v-main>
</template>

<style lang="scss">
.track-3d-viewer-pane {
  position: relative;
  flex: 0 0 40%;
  min-height: 0;
  border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
}
.track-3d-viewer-split {
  flex: 1 1 0 !important;
  min-width: 0;
  min-height: 0;
}
html {
  overflow-y: auto;
 scrollbar-face-color: #646464;
  scrollbar-base-color: #646464;
  scrollbar-3dlight-color: #646464;
  scrollbar-highlight-color: #646464;
  scrollbar-track-color: #000;
  scrollbar-arrow-color: #000;
  scrollbar-shadow-color: #646464;
}
::-webkit-scrollbar { width: 10px; height: 3px;}
::-webkit-scrollbar-button {  background-color: #666; height: 0px; }
::-webkit-scrollbar-track {  background-color: #646464;}
::-webkit-scrollbar-track-piece { background-color: #1E1E1E;}
::-webkit-scrollbar-thumb { height: 30px; background-color: #666; border-radius: 3px;}
::-webkit-scrollbar-corner { background-color: #646464;}
::-webkit-resizer { background-color: #666;}

.text-xs-center {
  text-align: center !important;
}

.bottom-panel-section {
  background-color: #1e1e1e;
  border: 1px solid #555;
  border-radius: 4px;
  margin: 4px;
}

.confidence-row-bottom {
  background-color: #262626;
  border-top: 1px solid #444;
  flex-shrink: 0;
  padding-top: 4px !important;
  padding-bottom: 4px !important;

  /* Match title styling with Tracks header */
  .text-body-medium {
    font-size: 14px !important;
    font-weight: 600;
    color: white !important;
  }
}

.bottom-filter-list {
  /* Match title styling with Tracks header */
  #type-header b {
    font-size: 14px;
    font-weight: 600;
    color: white;
  }
}

.right-panel-header {
  background-color: #262626;
  border-bottom: 1px solid #444;
  flex-shrink: 0;
  min-height: 28px;
}

.right-panel-title {
  font-size: 14px;
  font-weight: 600;
  color: white;
}

// v2 toolbar rows were padded 4px 16px (v4: none).
.viewer .v-app-bar .v-toolbar__content,
.viewer .v-app-bar .v-toolbar__extension {
  padding: 4px 16px;
}

// v2 toolbars made default-size icon buttons 48px (v4/G-2: 36px).
.viewer .v-app-bar .v-toolbar__content .v-btn--icon.v-btn--size-default {
  --v-btn-height: 48px;
}

.camera-select {
  width: 100px;
  max-width: 100px;
  flex: 0 0 auto;
  font-size: 0.9em;
}

.camera-select .v-field__input {
  flex-wrap: nowrap;
  min-width: 0;
}

.camera-select .v-select__selection-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.annotation-source-chip {
  max-width: min(280px, 40vw);

  .v-chip__content {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
