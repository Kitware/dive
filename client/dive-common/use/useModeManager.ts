import {
  computed, Ref, reactive, ref, onBeforeUnmount, toRef, watch,
} from 'vue';
import {
  cloneDeep, uniq, flatMapDeep, flattenDeep,
} from 'lodash';
import Track, { Feature, TrackId, TrackSupportedFeature } from 'vue-media-annotator/track';
import {
  RectBounds,
  updateBounds,
  validateRotation,
  getRotationFromAttributes,
  hasSignificantRotation,
  polygonWithinBounds,
  polygonEqualsBounds,
  translatePolygon,
  isBoundsTranslation,
  clipPolygonToBounds,
  ROTATION_ATTRIBUTE_NAME,
} from 'vue-media-annotator/utils';
import { HeadTailEnd, headTailLine, loneHeadTailPoint } from 'vue-media-annotator/headTail';
import type AlignedViewStore from 'vue-media-annotator/alignedView/AlignedViewStore';
import {
  mapBounds, mapRotatedBounds, mapGeoJSONFeatures,
} from 'vue-media-annotator/alignedView/alignedView';
import { EditAnnotationTypes, VisibleAnnotationTypes } from 'vue-media-annotator/layers';
import { AggregateMediaController } from 'vue-media-annotator/components/annotators/mediaControllerType';

import Recipe from 'vue-media-annotator/recipe';
import type { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import type TrackFilterControls from 'vue-media-annotator/TrackFilterControls';

import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { clientSettings, isStereoInteractiveModeEnabled } from 'dive-common/store/settings';
import type { SegmentationPolygon } from 'dive-common/apispec';
import GroupFilterControls from 'vue-media-annotator/GroupFilterControls';
import CameraStore from 'vue-media-annotator/CameraStore';
import { SortedAnnotation } from 'vue-media-annotator/BaseAnnotationStore';
import { HeadTailLineKey } from 'dive-common/recipes/headtail';
import SegmentationPointClick, {
  SegmentationPolygonKey,
  SegmentationPredictionResult,
  MultiFrameSegmentationResult,
} from 'dive-common/recipes/segmentationpointclick';
import {
  componentsBounds, isSegmentationPolygonKey, segmentationComponents, segmentationPolygonFeatures,
} from 'dive-common/recipes/segmentationPolygons';
import { boundsEnclosing } from './autoPopulate';
import { linePointEdit } from './stereo/keypointTransfer';

type SupportedFeature = GeoJSON.Feature<GeoJSON.Point | GeoJSON.Polygon | GeoJSON.LineString>;

/* default to index + 1
 * call with -1 to select previous, or pass any other delta
 */
function selectNext<T extends SortedAnnotation<T>>(
  filtered: readonly T[],
  selected: Readonly<AnnotationId | null>,
  delta = 1,
): AnnotationId | null {
  if (filtered.length > 0) {
    if (selected === null) {
      // if no track is selected, return the first trackId
      return filtered[0].id;
    }
    // return the trackId by the delta offset if it exists
    const index = filtered.findIndex((t) => t.id === selected);
    const newIndex = index + delta;
    if (newIndex >= 0 && newIndex < filtered.length) {
      // if we are not at the end
      return filtered[newIndex].id;
    }
  }
  //Return null if no other conditions are met
  return null;
}

interface SetAnnotationStateArgs {
  visible?: VisibleAnnotationTypes[];
  editing?: EditAnnotationTypes;
  key?: string;
  recipeName?: string;
  /** Place this end of a head/tail line if the detection has only the other one */
  placePoint?: HeadTailEnd;
}

export type NewAnnotationGeometryParams = {
  camera: string;
  trackId: number;
  frameNum: number;
  /**
   * The shape was not drawn: it is the box interpolation gives this frame
   * between two keyframes, and the frame is not a keyframe yet.
   */
  interpolated?: boolean;
} & (
  | { source: 'box'; bounds: [number, number, number, number] }
  | { source: 'line'; line: [number, number][] }
  | { source: 'points'; points: [number, number][] }
  | {
    source: 'mask';
    polygons: SegmentationPolygon[];
    /** Box of the mask alone, before it was grown around any head/tail points. */
    maskBounds?: [number, number, number, number];
    /**
     * Set when the mask replaces the shape of a detection that already had a
     * head/tail line: the mask it had before (empty when it had none).
     */
    replaces?: SegmentationPolygon[];
  }
);

export type StereoAnnotationCompleteParams =
  | { type: 'point'; camera: string; trackId: number; frameNum: number; point: [number, number]; key: string; insert?: boolean; }
  | { type: 'line'; camera: string; trackId: number; frameNum: number;
      line: [number, number][]; key: string; }
  | { type: 'box'; camera: string; trackId: number; frameNum: number;
      bounds: [number, number, number, number]; }
  | { type: 'polygon'; camera: string; trackId: number; frameNum: number;
      polygon: [number, number][]; key: string; }
  | { type: 'segmentation'; camera: string; trackId: number; frameNum: number;
      points: [number, number][]; labels: number[]; };

export type StereoAnnotationResetParams = {
  trackId: number;
  frameNum: number;
  sourceCamera: string;
};

export type StereoSegmentationFinalizeParams = {
  trackId: number;
  frameNums: number[];
};

/** Commits the shape on a camera's edit layer; drawingOnly skips finished shapes. */
type FinalizeCreation = (drawingOnly: boolean) => void;

/**
 * The point of this composition function is to define and manage the transition betwee
 * different UI states within the program.  States and state transitions can be modified
 * based on settings, blocked if it tries to go to incompatible state or provide feedback
 *
 * Mostly allows us to inject additional logic into transitions.
 */
export default function useModeManager({
  cameraStore,
  trackFilterControls,
  groupFilterControls,
  aggregateController,
  readonlyState,
  recipes,
  alignedView,
  isStereoscopicDataset,
  lassoModeActive,
  lassoDrawing,
  onStereoAnnotationComplete,
  onStereoAnnotationReset,
  onNewAnnotationGeometry,
  onStereoSegmentationFinalize,
}: {
    cameraStore: CameraStore;
    trackFilterControls: TrackFilterControls;
    groupFilterControls: GroupFilterControls;
    aggregateController: Ref<AggregateMediaController>;
    readonlyState: Readonly<Ref<boolean>>;
    recipes: Recipe[];
    /**
     * When provided, geometry drawn/edited while the Align View is active is
     * mirrored onto every other aligned camera (see
     * {@link mirrorFeatureToAlignedCameras}).
     */
    alignedView?: AlignedViewStore;
    /** When set, interactive stereo only runs on stereoscopic datasets. */
    isStereoscopicDataset?: Ref<boolean>;
    /** Alt-held lasso mode — keep in sync with EditorMenu tool disabling. */
    lassoModeActive?: Readonly<Ref<boolean>>;
    lassoDrawing?: Readonly<Ref<boolean>>;
    onStereoAnnotationComplete?: (params: StereoAnnotationCompleteParams) => void;
    onStereoAnnotationReset?: (params: StereoAnnotationResetParams) => void;
    /**
     * A detection just got its first shape on this frame (a newly drawn box,
     * or a newly completed line). Fires per frame, not only for a brand-new track.
     */
    onNewAnnotationGeometry?: (params: NewAnnotationGeometryParams) => void;
    onStereoSegmentationFinalize?: (params?: StereoSegmentationFinalizeParams) => void;
}) {
  let creating = false;
  const { prompt } = usePrompt();

  function stereoInteractiveActive(): boolean {
    return isStereoInteractiveModeEnabled()
      && (isStereoscopicDataset === undefined || isStereoscopicDataset.value);
  }

  function isMeasurementStale(trackId: TrackId, frameNum: number): boolean {
    return cameraStore.getPossibleTrack(trackId, selectedCamera.value)
      ?.features[frameNum]?.attributes?.measurement_stale === true;
  }

  /**
   * A stereo length belongs to the pair, so when moving one camera's line clears
   * it, the other camera's copy is out of date too. With interactive stereo on,
   * the stereo handler does this and measures again.
   */
  function clearCounterpartLengths(trackId: TrackId, frameNum: number) {
    if (!isStereoscopicDataset?.value || stereoInteractiveActive()
      || !isMeasurementStale(trackId, frameNum)) return;
    cameraStore.camMap.value.forEach(({ trackStore }, camera) => {
      if (camera !== selectedCamera.value) {
        trackStore.getPossible(trackId)?.invalidateMeasurement(frameNum);
      }
    });
  }

  const annotationModes = reactive({
    visible: ['rectangle', 'Polygon', 'LineString', 'text'] as VisibleAnnotationTypes[],
    editing: 'rectangle' as EditAnnotationTypes,
  });
  const trackSettings = toRef(clientSettings, 'trackSettings');
  const groupSettings = toRef(clientSettings, 'groupSettings');
  const selectedCamera = ref('singleCam');

  /**
   * The currently selected camera's own local frame number. Under an aligned
   * timeline (SEAL feature 5), aggregateController.value.frame is the global
   * slot index, which diverges from any camera's local frame -- but tracks
   * are stored/keyed by local frame. Every read/write below that keys track
   * storage for selectedCamera must go through this, not aggregateController
   * directly. See LayerManager.vue and Viewer.vue's isCreatingNewDetection
   * for the identical pattern elsewhere.
   */
  function selectedCameraFrame(): number {
    return cameraFrame(selectedCamera.value).frame;
  }

  /** A camera's own local frame, and whether it has an image at the current time. */
  function cameraFrame(camera: string): { frame: number; hasFrame: boolean } {
    try {
      const controller = aggregateController.value.getController(camera);
      return { frame: controller.frame.value, hasFrame: controller.hasFrame.value };
    } catch {
      // No controller registered for the camera (e.g. its annotator
      // hasn't mounted yet during load/reload); fall back to the aggregate
      // frame rather than throwing.
      return { frame: aggregateController.value.frame.value, hasFrame: true };
    }
  }

  const linkingState = ref(false);
  const linkingTrack: Ref<AnnotationId| null> = ref(null);
  const linkingCamera = ref('');

  // Meaning of this value varies based on the editing mode.  When in
  // polygon edit mode, this corresponds to a polygon point.  Ditto in line mode.
  const selectedFeatureHandle = ref(-1);
  /* Vertices lassoed together while editing a polygon */
  const selectedFeatureHandles = ref([] as number[]);
  //The Key of the selected type, for now mostly ''
  const selectedKey = ref('');

  // The line tool is waiting for the second point of a head/tail line. While
  // this is false, a lone head or tail is edited as a point of its own.
  const placingLinePoint = ref(false);

  // the currently selected Track
  const selectedTrackId = ref(null as AnnotationId | null);

  // the currently editing Group
  const editingGroupId = ref(null as AnnotationId | null);

  // boolean whether or not selectedTrackId is also being edited.
  const editingTrack = ref(false);

  // boolean denoting whether or not multiple tracks are selected for delete/edit
  const editingMultiTrack = ref(false);

  // which type is currently being edited, if any
  const editingMode = computed(() => editingTrack.value && annotationModes.editing);
  const editingCanary = ref(false);

  /**
   * Callback that the LayerManager registers to finalize in-progress shapes
   * (e.g., an incomplete polygon) before switching tracks or creating new ones.
   */
  // One per camera: each has its own edit layer, and they mount in any order.
  const finalizeCreationCallbacks = new Map<string, FinalizeCreation>();

  // Track Multi-select state
  const multiSelectList = ref([] as AnnotationId[]);
  const multiSelectActive = computed(() => multiSelectList.value.length > 0);

  const _filteredTracks = computed(
    () => trackFilterControls.filteredAnnotations.value.map((filtered) => filtered.annotation),
  );

  const _filteredGroups = computed(
    () => groupFilterControls.filteredAnnotations.value.map((filtered) => filtered.annotation),
  );

  const selectNextTrack = (delta = 1) => selectNext(_filteredTracks.value, selectedTrackId.value, delta);

  const selectNextGroup = (delta = 1) => selectNext(_filteredGroups.value, editingGroupId.value, delta);

  /**
   * Remove a track if it has no features (empty detection with nothing drawn).
   * Returns true if the track was removed.
   */
  function _removeIfEmpty(checkTrackId: AnnotationId): boolean {
    const track = cameraStore.getPossibleTrack(checkTrackId, selectedCamera.value);
    // featureIndex is empty for never-drawn detections and for tracks whose
    // last keyframe was deleted (begin/end become Infinity,0 — begin === end
    // is false there, so a bounds-only check would leave ghosts in the list).
    if (track && track.featureIndex.length === 0) {
      const trackStore = cameraStore.camMap.value.get(selectedCamera.value)?.trackStore;
      if (trackStore) {
        trackStore.remove(checkTrackId);
        return true;
      }
    }
    return false;
  }

  // The right mousedown that selects a detection for point segmentation is
  // followed on Windows by its contextmenu only after mouseup, once edit mode
  // has begun. That contextmenu must not finalize the fresh edit, while a
  // later right-click with no points placed still does, so remember which
  // press entered edit mode.
  let mouseDownCount = 0;
  let editEnteredOnMouseDown = -1;
  const countMouseDown = () => { mouseDownCount += 1; };
  if (typeof document !== 'undefined') document.addEventListener('mousedown', countMouseDown, true);

  function selectTrack(trackId: AnnotationId | null, edit = false) {
    // Reset segmentation recipe state when switching to a different track
    // so stale points/mask from the previous detection don't interfere. This
    // is not a user reset (see handleConfirmRecipe).
    if (trackId !== selectedTrackId.value) {
      recipes.forEach((r) => {
        if (r instanceof SegmentationPointClick && r.active.value) {
          r.resetPoints(false);
        }
      });
    }
    if (trackId !== null && edit && (trackId !== selectedTrackId.value || !editingTrack.value)) {
      editEnteredOnMouseDown = mouseDownCount;
    }
    // Clean up empty tracks when leaving edit mode (e.g., created a detection
    // but never drew an annotation, then clicked away or right-clicked to deselect)
    if (
      selectedTrackId.value !== null
      && editingTrack.value
      && selectedTrackId.value !== trackId
    ) {
      _removeIfEmpty(selectedTrackId.value);
    }
    if (trackId !== selectedTrackId.value || !edit) placingLinePoint.value = false;
    selectedTrackId.value = trackId;
    if (edit && readonlyState.value) {
      prompt({ title: 'Read Only Mode', text: 'This Dataset is in Read Only mode, no edits can be made.' });
    } else {
      editingTrack.value = trackId !== null && edit;
    }
  }

  /** end  */
  function _depend(): boolean {
    return editingCanary.value;
  }
  function _nudgeEditingCanary() {
    editingCanary.value = !editingCanary.value;
  }

  /** The only end of the line being edited, when it has just a head or a tail. */
  const loneLinePoint = computed((): HeadTailEnd | null => {
    _depend();
    if (editingMode.value !== 'LineString' || selectedTrackId.value === null) return null;
    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    return loneHeadTailPoint(track?.getFeature(selectedCameraFrame())[0]?.geometry?.features);
  });
  watch(() => aggregateController.value.frame.value, () => { placingLinePoint.value = false; }, { flush: 'sync' });

  // What is occuring in editing mode
  const editingDetails = computed(() => {
    _depend();
    if (editingMode.value && selectedTrackId.value !== null) {
      const frame = selectedCameraFrame();
      try {
        const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
        if (track) {
          const [feature] = track.getFeature(frame);
          if (feature) {
            if (!feature?.bounds?.length) {
              return 'Creating';
            } if (annotationModes.editing === 'rectangle') {
              return 'Editing';
            }
            if (loneLinePoint.value) return placingLinePoint.value ? 'Creating' : 'Editing';
            // Check if there's a geometry matching both the type AND the selectedKey
            const matchingGeometry = feature.geometry?.features.filter(
              (item) => item.geometry.type === annotationModes.editing
                && item.properties?.key === selectedKey.value,
            );
            return (matchingGeometry?.length ? 'Editing' : 'Creating');
          }
          return 'Creating';
        }
      } catch {
      // No Track for this camera
        return 'disabled';
      }
    }
    return 'disabled';
  });
  // which types are currently visible, always including the editingType
  const visibleModes = computed(() => (
    uniq(annotationModes.visible.concat(editingMode.value || []))
  ));

  /**
   * Figure out if a new feature should enable interpolation
   * based on current state and the result of canInterolate.
   */
  function _shouldInterpolate(canInterpolate: boolean) {
    // if this is a track, then whether to interpolate
    // is determined by newTrackSettings (if new track)
    // or canInterpolate (if existing track)
    const interpolateTrack = creating
      ? trackSettings.value.newTrackSettings.modeSettings.Track.interpolate
      : canInterpolate;
    // if detection, interpolate is always false
    return trackSettings.value.newTrackSettings.mode === 'Detection'
      ? false
      : interpolateTrack;
  }

  function seekNearest(track: Readonly<Pick<Track, 'begin' | 'end'>>) {
    // Seek to the nearest point in the track. Compares/seeks using
    // selectedCamera's own local frame (see selectedCameraFrame) rather than
    // aggregateController.frame directly -- under an aligned timeline (SEAL
    // feature 5) that's the global slot index, a different number space than
    // track.begin/end. seekCameraFrame translates back through the timeline
    // so every camera stays aligned; it's a no-op passthrough when alignment
    // isn't active.
    const frame = selectedCameraFrame();
    if (frame < track.begin) {
      aggregateController.value.seekCameraFrame(selectedCamera.value, track.begin);
    } else if (frame > track.end) {
      aggregateController.value.seekCameraFrame(selectedCamera.value, track.end);
    }
  }

  /**
   * Seek to the closest frame where the track is drawn, staying put if any camera
   * already shows it. Unlike seekNearest, this also leaves gaps between keyframes.
   * Each camera is compared and seeked in its own local frame numbers.
   */
  function seekNearestVisible(trackId: TrackId) {
    let nearest: { camera: string; frame: number; distance: number } | undefined;
    // The selected camera goes first so that it wins ties.
    const cameras = uniq([selectedCamera.value, ...cameraStore.camMap.value.keys()]);
    for (let i = 0; i < cameras.length; i += 1) {
      const camera = cameras[i];
      const track = cameraStore.getPossibleTrack(trackId, camera);
      if (track) {
        const current = cameraFrame(camera);
        const frame = track.getNearestVisibleFrame(current.frame);
        const distance = Math.abs(frame - current.frame);
        if (distance === 0 && current.hasFrame) {
          return;
        }
        if (!nearest || distance < nearest.distance) {
          nearest = { camera, frame, distance };
        }
      }
    }
    if (nearest) {
      aggregateController.value.seekCameraFrame(nearest.camera, nearest.frame);
    }
  }

  // frame is selectedCamera's own local frame (e.g. FilterList.vue's
  // "jump to peak frame" derives it from selectedCamera's own trackStore) --
  // route through seekCameraFrame so this still lands correctly under an
  // aligned timeline (SEAL feature 5), where local and global frame numbers
  // can diverge.
  function seekFrame(frame: number) {
    aggregateController.value.seekCameraFrame(selectedCamera.value, frame);
  }

  async function _setLinkingTrack(trackId: TrackId) {
    //Confirm that there is no track for other cameras.
    const trackList = cameraStore.getTrackAll(trackId);
    if (trackList.length > 1) {
      prompt({
        title: 'Linking Error',
        text: [`TrackId: ${trackId} has tracks on other cameras besides the selected camera ${linkingCamera.value}`,
          `You need to select a track that only exists on camera: ${linkingCamera.value} `,
          'You can split of the track you were trying to select by clicking OK and hitting Escape to exit Linking Mode and using the split tool',
        ],
        positiveButton: 'OK',
      });
    } else {
      linkingTrack.value = trackId;
    }
  }

  function _selectKey(key: string | undefined) {
    if (typeof key === 'string') {
      selectedKey.value = key;
    } else {
      selectedKey.value = '';
    }
  }

  function handleSelectFeatureHandle(i: number, key = '') {
    selectedFeatureHandles.value = [];
    if (i !== selectedFeatureHandle.value) {
      selectedFeatureHandle.value = i;
    } else {
      selectedFeatureHandle.value = -1;
    }
    _selectKey(key);
  }

  function handleSelectFeatureHandles(indices: number[], key = '') {
    handleSelectFeatureHandle(-1, key);
    selectedFeatureHandles.value = [...indices];
  }

  function handleLassoSelect(
    trackIds: AnnotationId[],
    modifiers: { ctrl: boolean } = { ctrl: false },
  ) {
    if (creating || trackIds.length === 0) {
      return;
    }
    creating = false;
    if (modifiers?.ctrl) {
      const selected = new Set(multiSelectList.value);
      trackIds.forEach((id) => selected.add(id));
      multiSelectList.value = Array.from(selected);
    } else {
      multiSelectList.value = [...trackIds];
    }
    editingMultiTrack.value = true;
    selectedTrackId.value = null;
    editingTrack.value = false;
    editingGroupId.value = null;
  }

  function handleSelectTrack(
    trackId: AnnotationId | null,
    edit = false,
    modifiers: { ctrl: boolean } = { ctrl: false },
  ) {
    /**
     * If creating mode and editing and selectedTrackId is the same,
     * don't kick out of creating mode.  This happens when moving between
     * rect/poly/line during continuous creation.
     */
    if (!(creating && edit && trackId === selectedTrackId.value)) {
      creating = false;
    }

    if (!modifiers?.ctrl && editingMultiTrack.value) {
      editingMultiTrack.value = false;
      multiSelectList.value = [];
    }

    if (trackId !== null && !edit && !creating && modifiers?.ctrl) {
      const selected = new Set(multiSelectList.value);
      if (selected.has(trackId) && editingMultiTrack.value) {
        // If ctrl + click on an already-selected track, remove that track from the list.
        selected.delete(trackId);
        multiSelectList.value = Array.from(selected);
      } else if (selectedTrackId.value === null) {
        multiSelectList.value = Array.from(selected.add(trackId));
      } else {
        multiSelectList.value = Array.from((new Set([selectedTrackId.value])).add(trackId));
        selectedTrackId.value = null;
      }
      if (multiSelectList.value.length > 0) {
        editingMultiTrack.value = true;
        selectedTrackId.value = null;
      }
      return;
    }

    /**
     * If merge is in progress, add selected tracks to the merge list
     */
    if (trackId !== null && multiSelectActive.value) {
      multiSelectList.value = Array.from((new Set(multiSelectList.value).add(trackId)));
      /**
       * If editing group, then the newly selected track should be added to the group
       */
      if (editingGroupId.value !== null && !edit) {
        const track = cameraStore.getAnyTrack(trackId);
        const groupStore = cameraStore.camMap.value.get(selectedCamera.value)?.groupStore;
        if (groupStore) {
          groupStore.get(editingGroupId.value).addMembers({
            [trackId]: { ranges: [[track.begin, track.end]] },
          });
        }
      } else if (edit) {
        editingGroupId.value = null;
        multiSelectList.value = [];
      }
    } else if (linkingState.value) {
      // Only use the first non-null track with is clicked on to link
      if (trackId !== null) {
        _setLinkingTrack(trackId);
      }
      return;
    }
    /* Do not allow editing when merge is in progress */
    selectTrack(trackId, edit && !multiSelectActive.value);
  }

  /** Put UI into group editing mode. */
  function handleGroupEdit(groupId: AnnotationId | null) {
    creating = false;
    editingTrack.value = false;
    editingGroupId.value = groupId;
    if (groupId !== null) {
      /** When moving into a group edit mode, multi-select all track members */
      const groupStore = cameraStore.camMap.value.get(selectedCamera.value)?.groupStore;
      if (groupStore) {
        const group = groupStore.get(groupId);
        multiSelectList.value = group.memberIds;
        selectedTrackId.value = null;
        seekNearest(cameraStore.getAnyTrack(multiSelectList.value[0]));
      }
    }
  }

  //Handles deselection or hitting escape including while editing
  function handleEscapeMode() {
    if (selectedTrackId.value !== null) {
      _removeIfEmpty(selectedTrackId.value);
    }
    linkingState.value = false;
    linkingCamera.value = '';
    linkingTrack.value = null;
    multiSelectList.value = [];
    handleGroupEdit(null);
    handleSelectTrack(null, false);
  }

  function handleAddTrackOrDetection(overrideTrackId?: number, finalizeInProgress = true): TrackId {
    // If a segmentation recipe has a pending prediction, commit it permanently
    // by clearing preSegmentationFeatures. Without this, selectTrack calls
    // resetPoints → handleSegmentationReset which restores the pre-segmentation
    // state (deleting the polygon) AFTER _removeIfEmpty already ran, leaving
    // an empty detection in the list.
    const hasSegPrediction = recipes.some(
      (r) => r instanceof SegmentationPointClick && r.active.value && r.hasPendingPrediction(),
    );
    if (hasSegPrediction) {
      preSegmentationFeatures.clear();
      onStereoSegmentationFinalize?.();
    }
    // Finalize any in-progress shape (e.g., incomplete polygon) before
    // escaping and creating a new track. This commits the shape if valid
    // (3+ polygon vertices) or discards it otherwise.
    if (finalizeInProgress) {
      finalizeCreationCallbacks.get(selectedCamera.value)?.(false);
    }
    // Handles adding a new track with the NewTrack Settings
    handleEscapeMode();
    const frame = selectedCameraFrame();
    let trackType = trackSettings.value.newTrackSettings.type;
    let sourceTrack: Track | undefined;
    if (overrideTrackId !== undefined) {
      sourceTrack = cameraStore.getAnyPossibleTrack(overrideTrackId);
      if (sourceTrack !== undefined) {
        // eslint-disable-next-line prefer-destructuring
        trackType = sourceTrack.confidencePairs[0][0];
      }
    } else {
      // eslint-disable-next-line no-param-reassign
      overrideTrackId = cameraStore.getNewTrackId();
    }
    const trackStore = cameraStore.camMap.value.get(selectedCamera.value)?.trackStore;
    if (trackStore?.getPossible(overrideTrackId)) {
      // Adding it again would replace what is already drawn on this camera.
      selectTrack(overrideTrackId, true);
      return overrideTrackId;
    }
    if (trackStore) {
      const newTrack = trackStore.add(
        frame,
        trackType,
        selectedTrackId.value || undefined,
        overrideTrackId,
      );
      if (sourceTrack) {
        newTrack.confidencePairs = cloneDeep(sourceTrack.confidencePairs);
      }
      selectTrack(newTrack.id, true);
      creating = true;
      return newTrack.id;
    }
    throw Error(`Could not find trackStore for Camera: ${selectedCamera.value}`);
  }

  /**
   * In Detection mode an annotation belongs to one frame. True when this is
   * a detection drawn on a single frame other than the one now showing:
   * editing it here would take the next shape drawn as a second keyframe and
   * silently turn it into a track. Existing multi-frame tracks and a new
   * detection with nothing drawn yet are not affected.
   */
  function _isDetectionOffFrame(trackId: AnnotationId): boolean {
    if (trackSettings.value.newTrackSettings.mode !== 'Detection') {
      return false;
    }
    let keyframes = 0;
    let onCurrentFrame = false;
    let multiFrame = false;
    cameraStore.camMap.value.forEach((camera, cameraName) => {
      const track = camera.trackStore.getPossible(trackId);
      if (!track) return;
      keyframes += track.featureIndex.length;
      if (track.featureIndex.length > 1) multiFrame = true;
      const { frame, hasFrame } = cameraFrame(cameraName);
      if (hasFrame && track.features[frame]) onCurrentFrame = true;
    });
    return keyframes > 0 && !multiFrame && !onCurrentFrame;
  }

  // Stop editing a detection once the frame moves off it, so the next shape
  // drawn needs a new detection instead of extending this one.
  watch(() => selectedCameraFrame(), () => {
    if (
      editingTrack.value
      && selectedTrackId.value !== null
      && _isDetectionOffFrame(selectedTrackId.value)
    ) {
      // An unconfirmed mask belongs to the frame being left, so commit it here.
      // Left pending, it would be reset once another track is selected, which
      // leaves this detection with no frames.
      handleSegmentationConfirmAndExit();
      // Editing on a camera nothing was drawn on leaves an empty copy there.
      if (selectedTrackId.value !== null) _removeIfEmpty(selectedTrackId.value);
      creating = false;
      editingTrack.value = false;
    }
  });

  function newTrackSettingsAfterLogic(addedTrack: Track) {
    // Default settings which are updated by the TrackSettings component
    let newCreatingValue = false; // by default, disable creating at the end of this function
    if (creating) {
      if (addedTrack && trackSettings.value.newTrackSettings !== null) {
        if (trackSettings.value.newTrackSettings.mode === 'Track'
        && trackSettings.value.newTrackSettings.modeSettings.Track.autoAdvanceFrame
        ) {
          aggregateController.value.nextFrame();
          newCreatingValue = true;
        } else if (trackSettings.value.newTrackSettings.mode === 'Detection') {
          if (
            trackSettings.value.newTrackSettings.modeSettings.Detection.continuous) {
            // The shape was just committed but is still on the edit layer:
            // finalizing it again would commit it again and recurse forever.
            handleAddTrackOrDetection(cameraStore.getNewTrackId(), false);
            newCreatingValue = true; // don't disable creating mode
          }
        }
      }
    }
    _nudgeEditingCanary();
    creating = newCreatingValue;
  }

  /**
   * Continuous cross-camera mirror: while the Align View is active (the rig
   * is fully aligned and the user toggled the aligned display), re-project
   * the source camera's keyframe at `sourceFrame` onto every other camera
   * through the camera-to-camera homographies, creating the
   * same-id track on cameras where it doesn't exist yet. Stored geometry
   * stays native per camera (decision D3): each camera receives coordinates
   * already mapped into its own image space.
   *
   * Called after every geometry write/removal below; a no-op when the
   * aligned view is off, so single-camera and unaligned multicam behavior is
   * unchanged. The camera that received the edit is always the source, so
   * later edits on any camera re-sync the others (continuous mirror --
   * per-camera fine-tuning is intentionally overwritten by the next edit).
   */
  function mirrorFeatureToAlignedCameras(trackId: AnnotationId, sourceFrame: number) {
    if (!alignedView?.active.value) {
      return;
    }
    const sourceCamera = selectedCamera.value;
    const sourceTrack = cameraStore.getPossibleTrack(trackId, sourceCamera);
    if (!sourceTrack) {
      return;
    }
    const sourceFeature = sourceTrack.features[sourceFrame];
    const hasKeyframe = Boolean(sourceFeature && sourceFeature.keyframe);
    // Under an aligned timeline, cameras sit on different local frames for
    // the same instant; the per-camera controller frames give the mapping
    // for the CURRENT slot. Edits at any other frame (e.g. multi-frame
    // segmentation) fall back to the same local frame number.
    const sourceIsCurrentFrame = sourceFrame === selectedCameraFrame();
    cameraStore.camMap.value.forEach(({ trackStore }, cameraName) => {
      if (cameraName === sourceCamera) {
        return;
      }
      const matrix = alignedView.cameraToCamera(sourceCamera, cameraName);
      if (!matrix) {
        return;
      }
      let targetFrame = sourceFrame;
      if (sourceIsCurrentFrame) {
        try {
          const controller = aggregateController.value.getController(cameraName);
          if (!controller.hasFrame.value) {
            // This camera has no frame at the current aligned slot.
            return;
          }
          targetFrame = controller.frame.value;
        } catch {
          // No controller mounted for the camera; assume matching local frames.
        }
      }
      let targetTrack = trackStore.getPossible(trackId);
      if (!hasKeyframe) {
        // The source keyframe was removed: drop the mirrored keyframe too,
        // and the mirrored track itself when that leaves it empty.
        if (targetTrack && targetTrack.features[targetFrame]?.keyframe) {
          targetTrack.deleteFeature(targetFrame);
          if (targetTrack.featureIndex.length === 0) {
            trackStore.remove(trackId);
          }
        }
        return;
      }
      const mappedGeometry = sourceFeature.geometry
        ? mapGeoJSONFeatures(matrix, sourceFeature.geometry.features)
        : [];
      let mappedBounds: RectBounds | undefined;
      let mappedRotation: number | undefined;
      const sourceRotation = getRotationFromAttributes(sourceFeature.attributes);
      if (sourceFeature.bounds) {
        if (sourceRotation !== undefined) {
          const mapped = mapRotatedBounds(matrix, sourceFeature.bounds, sourceRotation);
          mappedBounds = mapped.bounds;
          mappedRotation = validateRotation(mapped.rotation);
        } else {
          mappedBounds = mapBounds(matrix, sourceFeature.bounds);
        }
      }
      if (!targetTrack) {
        targetTrack = trackStore.add(
          targetFrame,
          sourceTrack.confidencePairs[0][0],
          undefined,
          trackId,
        );
        targetTrack.confidencePairs = cloneDeep(sourceTrack.confidencePairs);
      }
      // setFeature only upserts geometry by (key, type): drop mirrored
      // geometry the source no longer has so deletions propagate too.
      const targetFeature = targetTrack.features[targetFrame];
      if (targetFeature?.geometry) {
        const mappedKeys = new Set(mappedGeometry.map(
          (geo) => `${geo.properties?.key ?? ''}|${geo.geometry.type}`,
        ));
        targetFeature.geometry.features = targetFeature.geometry.features.filter(
          (geo) => mappedKeys.has(`${geo.properties?.key ?? ''}|${geo.geometry.type}`),
        );
      }
      targetTrack.setFeature({
        frame: targetFrame,
        flick: sourceFeature.flick,
        bounds: mappedBounds,
        keyframe: true,
        interpolate: sourceFeature.interpolate,
      }, mappedGeometry);
      if (mappedRotation !== undefined) {
        targetTrack.setFeatureAttribute(targetFrame, ROTATION_ATTRIBUTE_NAME, mappedRotation);
      } else {
        const written = targetTrack.features[targetFrame];
        if (written?.attributes && ROTATION_ATTRIBUTE_NAME in written.attributes) {
          targetTrack.setFeatureAttribute(targetFrame, ROTATION_ATTRIBUTE_NAME, undefined);
        }
      }
    });
  }

  function handleUpdateRectBounds(frameNum: number, flickNum: number, bounds: RectBounds, rotation?: number) {
    if (selectedTrackId.value !== null) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        // Determines if we are creating a new Detection
        const { interpolate, features } = track.canInterpolate(frameNum);
        const [real] = features;
        // If there's already a keyframe at this frame, we're editing an existing annotation
        const isEditingExisting = real !== null && real.keyframe;
        const normalizedRotation = validateRotation(rotation);
        // Prefer the rotation passed with this edit. validateRotation maps ~0 to
        // undefined, so detect an explicit arg via the raw parameter — otherwise
        // fall back to the detection's stored rotation and avoid axis-align
        // clipping a rotated box's polygon against its unrotated envelope.
        const effectiveRotation = (rotation !== undefined && rotation !== null)
          ? normalizedRotation
          : getRotationFromAttributes(
            track.features[frameNum]?.attributes ?? real?.attributes,
          );

        // Keep polygons in sync with box edits. setFeature rounds bounds, so
        // compare/clip against rounded values. Rotated boxes are skipped:
        // their stored bounds are the unrotated envelope, so an axis-aligned
        // clip would cut the wrong region.
        // - Pure move (same size, new origin): translate polygons by the delta.
        // - Resize: trim polygons that stick outside the new box.
        const updatedGeometry: GeoJSON.Feature<TrackSupportedFeature>[] = [];
        const removedPolygonKeys: string[] = [];
        if (!hasSignificantRotation(effectiveRotation)) {
          const roundedBounds: RectBounds = [
            Math.round(bounds[0]), Math.round(bounds[1]),
            Math.round(bounds[2]), Math.round(bounds[3]),
          ];
          const oldBounds: RectBounds | null = real?.bounds
            ? [
              Math.round(real.bounds[0]), Math.round(real.bounds[1]),
              Math.round(real.bounds[2]), Math.round(real.bounds[3]),
            ]
            : null;
          const polygons = track.getFeatureGeometry(frameNum, { type: 'Polygon' });
          if (oldBounds && isBoundsTranslation(oldBounds, roundedBounds)) {
            const dx = roundedBounds[0] - oldBounds[0];
            const dy = roundedBounds[1] - oldBounds[1];
            polygons.forEach((polyFeature) => {
              const polygon = polyFeature.geometry as GeoJSON.Polygon;
              updatedGeometry.push({
                ...polyFeature,
                geometry: translatePolygon(polygon, dx, dy),
              });
            });
          } else {
            polygons.forEach((polyFeature) => {
              const polygon = polyFeature.geometry as GeoJSON.Polygon;
              if (!polygonWithinBounds(polygon, roundedBounds)) {
                const clipped = clipPolygonToBounds(polygon, roundedBounds);
                // A clip that leaves the polygon identical to the box carries
                // no information beyond the box itself, so drop it too.
                if (clipped && !polygonEqualsBounds(clipped, roundedBounds)) {
                  updatedGeometry.push({ ...polyFeature, geometry: clipped });
                } else {
                  removedPolygonKeys.push(polyFeature.properties?.key ?? '');
                }
              }
            });
          }
        }

        track.setFeature({
          frame: frameNum,
          flick: flickNum,
          bounds,
          keyframe: true,
          interpolate: _shouldInterpolate(interpolate),
        }, updatedGeometry);
        removedPolygonKeys.forEach((key) => {
          track.removeFeatureGeometry(frameNum, { key, type: 'Polygon' });
        });

        // Save rotation as detection attribute if provided
        if (normalizedRotation !== undefined) {
          track.setFeatureAttribute(frameNum, ROTATION_ATTRIBUTE_NAME, normalizedRotation);
        } else {
          // Remove rotation attribute if rotation is 0 or undefined
          const feature = track.features[frameNum];
          if (feature && feature.attributes && ROTATION_ATTRIBUTE_NAME in feature.attributes) {
            track.setFeatureAttribute(frameNum, ROTATION_ATTRIBUTE_NAME, undefined);
          }
        }

        // Mark as user-modified if editing existing annotation (as detection attribute)
        // Skip if track is userCreated (user-created tracks don't need userModified on every detection)
        if (isEditingExisting && track.attributes?.userCreated !== true) {
          track.setFeatureAttribute(frameNum, 'userModified', true);
        }

        mirrorFeatureToAlignedCameras(track.id, frameNum);

        // Capture track ID before newTrackSettingsAfterLogic, which may
        // create a new track in continuous detection mode and change
        // selectedTrackId
        const completedTrackId = selectedTrackId.value as number;

        newTrackSettingsAfterLogic(track);

        // First box on this frame (no prior feature here). Do not require
        // `creating`: that flag clears after the first shape, but Track-mode
        // edits still draw new boxes on later frames of the same track.
        // Interpolated frames have a non-null `real`, so resizing them does
        // not re-trigger.
        if (onNewAnnotationGeometry && real === null) {
          onNewAnnotationGeometry({
            camera: selectedCamera.value,
            trackId: completedTrackId,
            frameNum,
            source: 'box',
            bounds: bounds as [number, number, number, number],
          });
        }

        // Stereo: emit box annotation complete
        if (onStereoAnnotationComplete && stereoInteractiveActive()) {
          onStereoAnnotationComplete({
            type: 'box',
            camera: selectedCamera.value,
            trackId: completedTrackId,
            frameNum,
            bounds: bounds as [number, number, number, number],
          });
        }
      }
    }
  }

  /**
   * Set a feature on a track with proper interpolation handling.
   * This is used by segmentation and other modes that need to set features
   * while respecting track settings and interpolation logic.
   */
  function handleSetTrackFeature(
    frameNum: number,
    bounds: RectBounds,
    geometry: GeoJSON.Feature<TrackSupportedFeature>[],
    runAfterLogic: boolean = true,
  ) {
    if (selectedTrackId.value !== null) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        const { interpolate } = track.canInterpolate(frameNum);

        track.setFeature({
          frame: frameNum,
          flick: 0,
          bounds,
          keyframe: true,
          interpolate: _shouldInterpolate(interpolate),
        }, geometry);

        mirrorFeatureToAlignedCameras(track.id, frameNum);

        if (runAfterLogic) {
          newTrackSettingsAfterLogic(track);
        }
      }
    }
  }

  function handleUpdateGeoJSON(
    eventType: 'in-progress' | 'editing',
    frameNum: number,
    flickNum: number,
    // Type alias this
    data: SupportedFeature,
    key?: string,
    preventInterrupt?: () => void,
  ) {
    /**
     * Declare aggregate update collector. Each recipe
     * will have the opportunity to modify this object.
     */
    const update = {
      // Geometry data to be applied to the feature
      geoJsonFeatureRecord: {} as Record<string, SupportedFeature[]>,
      // Ploygons to be unioned with existing bounds (update)
      union: [] as GeoJSON.Polygon[],
      // Polygons to be unioned without existing bounds (overwrite)
      unionWithoutBounds: [] as GeoJSON.Polygon[],
      // If the editor mode should change types
      newType: undefined as EditAnnotationTypes | undefined,
      // If the selected key should change
      newSelectedKey: undefined as string | undefined,
      // If the recipe has completed
      done: [] as (boolean|undefined)[],
    };

    if (selectedTrackId.value !== null) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        // newDetectionMode is true if there's no keyframe on frameNum
        const { features, interpolate } = track.canInterpolate(frameNum);
        const [real] = features;
        const previousLine = real?.geometry?.features.find((g) => g.geometry.type === 'LineString' && g.properties?.key === key);
        const previousCoordinates = previousLine?.geometry.type === 'LineString'
          ? previousLine.geometry.coordinates.map((p) => [...p]) : undefined;

        // Give each recipe the opportunity to make changes
        recipes.forEach((recipe) => {
          const changes = recipe.update(eventType, frameNum, track, [data], key);
          // Prevent key conflicts among recipes
          Object.keys(changes.data).forEach((key_) => {
            if (key_ in update.geoJsonFeatureRecord) {
              throw new Error(`Recipe ${recipe.name} tried to overwrite key ${key_} when it was already set`);
            }
          });
          Object.assign(update.geoJsonFeatureRecord, changes.data);
          // Collect unions
          update.union.push(...changes.union);
          update.unionWithoutBounds.push(...changes.unionWithoutBounds);
          update.done.push(changes.done);
          // Prevent more than 1 recipe from changing a given mode/key
          if (changes.newType) {
            if (update.newType) {
              throw new Error(`Recipe ${recipe.name} tried to modify type when it was already set`);
            }
            update.newType = changes.newType;
          }
          if (changes.newSelectedKey) {
            if (update.newSelectedKey) {
              throw new Error(`Recipe ${recipe.name} tried to modify selectedKey when it was already set`);
            }
            update.newSelectedKey = changes.newSelectedKey;
          }
        });

        // somethingChanged indicates whether there will need to be a redraw
        // of the geometry currently displayed
        const somethingChanged = (
          update.union.length !== 0
          || update.unionWithoutBounds.length !== 0
          || Object.keys(update.geoJsonFeatureRecord).length !== 0
        );

        // If a drawable changed, but we aren't changing modes
        // prevent an interrupt within EditAnnotationLayer
        // Use === undefined to distinguish "no key change" from "change to empty key"
        if (
          somethingChanged
          && update.newSelectedKey === undefined
          && !update.newType
          && preventInterrupt
        ) {
          preventInterrupt();
        } else {
          // Otherwise, one of these state changes will trigger an interrupt.
          // Use !== undefined to allow setting key to empty string
          if (update.newSelectedKey !== undefined) {
            selectedKey.value = update.newSelectedKey;
          }
          if (update.newType) {
            annotationModes.editing = update.newType;
            recipes.forEach((r) => r.deactivate());
          }
        }
        // Update the state of the track in the trackstore.
        if (somethingChanged) {
          if (data.geometry.type === 'LineString') {
            placingLinePoint.value = update.done.includes(false);
          }
          // If there's already a keyframe at this frame, we're editing an existing annotation
          const isEditingExisting = real !== null && real.keyframe;

          const wasStale = isMeasurementStale(track.id, frameNum);
          track.setFeature({
            frame: frameNum,
            flick: flickNum,
            keyframe: true,
            bounds: updateBounds(real?.bounds, update.union, update.unionWithoutBounds),
            interpolate: _shouldInterpolate(interpolate),
          }, flatMapDeep(
            update.geoJsonFeatureRecord,
            (geomlist, key_) => geomlist.map((geom) => ({
              type: geom.type,
              geometry: geom.geometry,
              properties: { key: key_ },
            })),
          ));
          if (!wasStale) clearCounterpartLengths(track.id, frameNum);

          // Mark as user-modified if editing existing annotation (as detection attribute)
          // Skip if track is userCreated (user-created tracks don't need userModified on every detection)
          if (isEditingExisting && track.attributes?.userCreated !== true) {
            track.setFeatureAttribute(frameNum, 'userModified', true);
          }

          mirrorFeatureToAlignedCameras(track.id, frameNum);
          // Show the options for a line that has only its first point.
          if (placingLinePoint.value) _nudgeEditingCanary();

          // Emit persisted named points. Completed lines use their existing
          // whole-line transfer event instead, and the first end of a line still
          // being drawn waits for it: mapping it mid-draw interrupts the draw.
          if (onStereoAnnotationComplete && stereoInteractiveActive()
              && update.done.every((v) => v !== false)
              && !(data.geometry.type === 'LineString' && data.geometry.coordinates.length >= 2)) {
            Object.entries(update.geoJsonFeatureRecord).forEach(([pointKey, geoms]) => {
              geoms.forEach((geom) => {
                if (geom.geometry.type === 'Point' && pointKey) {
                  onStereoAnnotationComplete({
                    type: 'point',
                    camera: selectedCamera.value,
                    trackId: track.id as number,
                    frameNum,
                    point: geom.geometry.coordinates as [number, number],
                    key: pointKey,
                  });
                }
              });
            });
          }

          // Only perform "initialization" after the first shape.
          // Treat this as a completed annotation if eventType is editing
          // Or none of the recieps reported that they were unfinished.
          if (eventType === 'editing' || update.done.every((v) => v !== false)) {
            // Capture track ID before newTrackSettingsAfterLogic which may
            // change selectedTrackId in continuous detection mode
            const completedTrackId = selectedTrackId.value;
            // A line is "new" until it has been completed once on this frame.
            // In-progress draws store a head/tail Point first; edits already
            // have a 2+ point LineString. Do not require `creating` so a later
            // frame of the same track still auto-populates.
            const isNewCompletedLine = data.geometry.type === 'LineString'
              && data.geometry.coordinates.length >= 2
              && (!previousCoordinates || previousCoordinates.length < 2);

            newTrackSettingsAfterLogic(track);

            if (onNewAnnotationGeometry && isNewCompletedLine && completedTrackId !== null) {
              onNewAnnotationGeometry({
                camera: selectedCamera.value,
                trackId: completedTrackId as number,
                frameNum,
                source: 'line',
                line: data.geometry.coordinates as [number, number][],
              });
            }

            // Stereo: emit line or polygon annotation complete
            if (onStereoAnnotationComplete && stereoInteractiveActive()
                && completedTrackId !== null) {
              // Check for LineString with exactly 2 points (line annotation)
              if (data.geometry.type === 'LineString'
                  && data.geometry.coordinates.length >= 2) {
                const coords = data.geometry.coordinates as [number, number][];
                const editedPoint = linePointEdit(previousCoordinates, coords);
                if (editedPoint) {
                  onStereoAnnotationComplete({
                    type: 'point',
                    camera: selectedCamera.value,
                    trackId: completedTrackId as number,
                    frameNum,
                    ...editedPoint,
                  });
                } else {
                  onStereoAnnotationComplete({
                    type: 'line',
                    camera: selectedCamera.value,
                    trackId: completedTrackId as number,
                    frameNum,
                    line: coords,
                    key: selectedKey.value,
                  });
                }
              }
              // Check for completed Polygon (done=true from recipes)
              if (update.done.some((v) => v === true)) {
                // Look for polygon geometry in the update record
                Object.entries(update.geoJsonFeatureRecord).forEach(([geoKey, features]) => {
                  features.forEach((feat) => {
                    if (feat.geometry.type === 'Polygon'
                        && feat.geometry.coordinates[0]
                        && feat.geometry.coordinates[0].length >= 3) {
                      const polyCoords = feat.geometry.coordinates[0] as [number, number][];
                      onStereoAnnotationComplete({
                        type: 'polygon',
                        camera: selectedCamera.value,
                        trackId: completedTrackId as number,
                        frameNum,
                        polygon: polyCoords,
                        key: geoKey,
                      });
                    }
                  });
                });
              }
            }
          }
        }
      } else {
        throw new Error(`${selectedTrackId.value} missing from trackMap`);
      }
    } else {
      throw new Error('Cannot call handleUpdateGeojson without a selected Track ID');
    }
  }

  /** Place the missing end of a line that has only its head or its tail. */
  function handlePlaceLinePoint() {
    if (loneLinePoint.value) placingLinePoint.value = true;
  }

  /** Finish a line with only the end it has. */
  function handleFinishLinePoint() {
    if (!placingLinePoint.value || !loneLinePoint.value || selectedTrackId.value === null) return;
    placingLinePoint.value = false;
    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    if (track) newTrackSettingsAfterLogic(track);
  }

  /* If any recipes are active, allow them to remove a point */
  function handleRemovePoint() {
    const lassoed = selectedFeatureHandles.value;
    if (selectedTrackId.value !== null && (selectedFeatureHandle.value !== -1 || lassoed.length)) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        if (lassoed.length) {
          const deleted = recipes.every((r) => !r.active.value || !r.deletePoints
            || r.deletePoints(
              selectedCameraFrame(),
              track,
              lassoed,
              selectedKey.value,
              annotationModes.editing,
            ));
          if (!deleted) {
            // Keep the selection so it can be adjusted.
            prompt({
              title: 'Cannot delete points',
              text: 'A polygon needs at least 3 points. Select fewer points, or delete the whole polygon.',
            });
            return;
          }
        }
        recipes.forEach((r) => {
          if (r.active.value && !lassoed.length) {
            r.deletePoint(
              selectedCameraFrame(),
              track,
              selectedFeatureHandle.value,
              selectedKey.value,
              annotationModes.editing,
            );
          }
        });
        mirrorFeatureToAlignedCameras(track.id, selectedCameraFrame());
        const line = track.getFeatureGeometry(selectedCameraFrame(), { type: 'LineString', key: selectedKey.value })[0];
        if (line?.geometry.type === 'LineString' && onStereoAnnotationComplete && stereoInteractiveActive()) {
          onStereoAnnotationComplete({
            type: 'line',
            camera: selectedCamera.value,
            trackId: track.id as number,
            frameNum: selectedCameraFrame(),
            line: line.geometry.coordinates as [number, number][],
            key: selectedKey.value,
          });
        }
      }
    }
    // Clear the deleted handle, not the geometry key that keeps the editor on
    // the remaining line (or on its surviving endpoint when only one remains).
    handleSelectFeatureHandle(-1, selectedKey.value);
    _nudgeEditingCanary();
  }

  /* If any recipes are active, remove the geometry they added */
  function handleRemoveAnnotation() {
    if (selectedTrackId.value !== null) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        const frameNum = selectedCameraFrame();
        recipes.forEach((r) => {
          if (r.active.value) {
            r.delete(frameNum, track, selectedKey.value, annotationModes.editing);
          }
        });

        // After deleting a polygon, recalculate bounds from remaining polygons
        if (annotationModes.editing === 'Polygon') {
          const remainingPolygons = track.getPolygonFeatures(frameNum);
          if (remainingPolygons.length > 0) {
            // Recalculate bounds from remaining polygons
            const polygonGeometries = remainingPolygons.map((p) => p.geometry);
            const newBounds = updateBounds(undefined, [], polygonGeometries);

            // Get current feature and update with new bounds
            const [currentFeature] = track.getFeature(frameNum);
            if (currentFeature && newBounds) {
              track.setFeature({
                ...currentFeature,
                bounds: newBounds,
              });
            }
          }
        }

        mirrorFeatureToAlignedCameras(track.id, frameNum);

        _nudgeEditingCanary();
      }
    }
  }

  /**
   * Unstage a track from the merge list
   */
  function handleUnstageFromMerge(trackIds: TrackId[]) {
    multiSelectList.value = multiSelectList.value.filter((trackId) => !trackIds.includes(trackId));
    /* Unselect a track when it is unstaged */
    if (selectedTrackId.value !== null && trackIds.includes(selectedTrackId.value)) {
      handleSelectTrack(null);
    }
    /** Remove members from group if group editing */
    if (editingGroupId.value !== null) {
      const groupStore = cameraStore.camMap.value.get(selectedCamera.value)?.groupStore;
      if (groupStore) {
        const group = groupStore.annotationMap.get(editingGroupId.value);
        if (group) group.removeMembers(trackIds);
      }
    }
    /** Exit group editing mode if last track is removed */
    if (multiSelectList.value.length === 0) {
      handleEscapeMode();
    }
  }

  async function handleRemoveTrack(
    trackIds: TrackId[],
    forcePromptDisable = false,
    cameraName = '',
    autoSelectNextTrack = true,
  ) {
    /* Figure out next track ID */
    const maybeNextTrackId = selectNextTrack(1);
    let previousOrNext = maybeNextTrackId !== null
      ? maybeNextTrackId
      : selectNextTrack(-1);
    /* Delete track */
    if (!forcePromptDisable && trackSettings.value.deletionSettings.promptUser) {
      const trackStrings = trackIds.map((track) => track.toString());
      const groups = flattenDeep(
        trackIds.map((trackId) => cameraStore.lookupGroups(trackId)),
      );
      const text = (['Would you like to delete the following tracks:']).concat(trackStrings);
      if (groups.length > 0) {
        text.push('');
        text.push(`This track will be removed from ${groups.length} groups.`);
      }
      text.push('');
      text.push('This setting can be changed under the Track Settings');
      const result = await prompt({
        title: 'Delete Confirmation',
        text,
        positiveButton: 'OK',
        negativeButton: 'Cancel',
        confirm: true,
      });
      if (!result) {
        return;
      }
    }
    cameraStore.removeMany(trackIds, cameraName);

    if (!multiSelectList.value.length) {
      editingMultiTrack.value = false;
      previousOrNext = null;
    }

    handleUnstageFromMerge(trackIds);
    if (autoSelectNextTrack) {
      selectTrack(previousOrNext, false);
    }
  }

  /** Toggle editing mode for track */
  function handleTrackEdit(trackId: TrackId) {
    const track = cameraStore.getPossibleTrack(trackId, selectedCamera.value);
    if (track) {
      seekNearest(track);
      const editing = trackId === selectedTrackId.value ? (!editingTrack.value) : true;
      // When in LineString mode, set the selected key so EditAnnotationLayer
      // can find the geometry (lines are stored with a recipe key like 'HeadTails').
      if (editing) {
        const [feature] = track.getFeature(selectedCameraFrame());
        if (feature?.geometry?.features?.length) {
          if (annotationModes.editing === 'LineString') {
            const lineFeature = feature.geometry.features.find(
              (f) => f.geometry.type === 'LineString',
            );
            selectedKey.value = lineFeature?.properties?.key
              || (loneHeadTailPoint(feature.geometry.features) ? HeadTailLineKey : '');
          }
        }
        // If editing type is Point (segmentation), ensure the segmentation
        // recipe is active so point clicks generate segmentation predictions.
        // Only set the active flag directly - don't call activate() which would
        // re-emit the activate event and interfere with the track selection.
        if (annotationModes.editing === 'Point') {
          const segRecipe = recipes.find(
            (rec) => rec instanceof SegmentationPointClick && !rec.active.value,
          ) as SegmentationPointClick | undefined;
          if (segRecipe) {
            segRecipe.active.value = true;
          }
        }
      }
      handleSelectTrack(trackId, editing);
    } else if (cameraStore.getAnyTrack(trackId) !== undefined) {
      // A detection stays on one frame, so draw its counterpart on that frame too.
      if (_isDetectionOffFrame(trackId)) seekNearestVisible(trackId);
      //track exists in other cameras we create in the current map using override
      handleAddTrackOrDetection(trackId);
      const camTrack = cameraStore.getPossibleTrack(trackId, selectedCamera.value);
      // now that we have a new track we select it for editing
      if (camTrack) {
        const editing = trackId === selectedTrackId.value;
        handleSelectTrack(trackId, editing);
      }
    }
  }

  function handleTrackClick(trackId: TrackId, modifiers?: { ctrl: boolean }) {
    seekNearestVisible(trackId);
    handleSelectTrack(trackId, editingTrack.value, modifiers);
  }

  function handleSelectNext(
    delta: number,
    filteredOverride?: readonly SortedAnnotation<Track>[],
  ) {
    const newTrack = selectNext(filteredOverride ?? _filteredTracks.value, selectedTrackId.value, delta);
    /** Only allow selectNext when not in group editing mode. */
    if (newTrack !== null && editingGroupId.value === null) {
      handleSelectTrack(newTrack, false);
      seekNearestVisible(newTrack);
    }
  }

  /**
   * Entering polygon editing without naming a polygon: land on one the
   * detection already has (masks are often keyed, e.g. SegmentationPolygon)
   * so its vertices are editable at once rather than starting a new polygon.
   */
  function existingPolygonKey(): string {
    if (selectedTrackId.value === null) return '';
    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    const keys = track?.getPolygonFeatures(selectedCameraFrame()).map((p) => p.key) ?? [];
    if (!keys.length || keys.includes('')) return '';
    return keys.includes(selectedKey.value) ? selectedKey.value : keys[0];
  }

  function handleSetAnnotationState({
    visible, editing, key, recipeName, placePoint,
  }: SetAnnotationStateArgs) {
    if (visible) {
      annotationModes.visible = visible;
    }
    if (editing) {
      // Match EditorMenu toolsDisabled so async recipe activate (e.g. seg init)
      // cannot create/edit while the toolbar is blocked.
      if (readonlyState.value || multiSelectActive.value
          || editingGroupId.value !== null || linkingState.value
          || lassoModeActive?.value || lassoDrawing?.value) {
        // completeActivation may already have set recipe.active before emitting.
        if (recipeName) {
          recipes.find((r) => r.name === recipeName)?.deactivate();
        }
        return;
      }
      annotationModes.editing = editing;
      // A tool picked while a detection from another frame is selected starts
      // a new detection here rather than adding a frame to that one.
      if (selectedTrackId.value === null || _isDetectionOffFrame(selectedTrackId.value)) {
        handleAddTrackOrDetection();
      }
      _selectKey(editing === 'Polygon' && !key ? existingPolygonKey() : key);
      handleSelectTrack(selectedTrackId.value, true);
      placingLinePoint.value = !!placePoint && !!loneLinePoint.value && placePoint !== loneLinePoint.value;
      recipes.forEach((r) => {
        if (recipeName !== r.name) {
          r.deactivate();
        }
      });
    }
  }

  /**
   * Confirm the current annotation for any active recipe that supports it.
   * Called when right-click is used in Point mode to lock the annotation.
   */
  function handleConfirmRecipe() {
    // A pending prediction is committed; with nothing placed (or after an
    // Escape reset) the right-click just finalizes the detection, leaving
    // edit mode. Neither applies to the contextmenu of the very press that
    // entered edit mode, which Windows delivers after mouseup.
    let hadPendingPredictionOrReset = false;
    recipes.forEach((r) => {
      if (r.active.value && r.confirm && r instanceof SegmentationPointClick) {
        if (r.hasPendingPrediction() || r.wasReset) {
          hadPendingPredictionOrReset = true;
        }
      }
    });
    if (!hadPendingPredictionOrReset) {
      if (selectedTrackId.value === null || !editingTrack.value
          || mouseDownCount === editEnteredOnMouseDown) {
        return;
      }
    }
    const activeSegRecipes: SegmentationPointClick[] = [];
    recipes.forEach((r) => {
      if (r.active.value && r.confirm) {
        if (r instanceof SegmentationPointClick) {
          activeSegRecipes.push(r);
        }
        r.confirm();
      }
    });
    // Clear saved state - the confirmed polygons are now permanent
    preSegmentationFeatures.clear();
    onStereoSegmentationFinalize?.();
    // Re-arm the recipe for the next detection first: activating it
    // re-selects the current track in edit mode (handleSetAnnotationState).
    activeSegRecipes.forEach((r) => r.activate());
    const confirmedId = selectedTrackId.value;
    if (confirmedId !== null) _removeIfEmpty(confirmedId);
    selectTrack(null, false);
  }

  /**
   * Commit any pending segmentation and leave segmentation mode, unlike
   * handleConfirmRecipe, which re-arms the recipe for the next detection.
   * The detection stays selected but is no longer being edited.
   */
  function handleSegmentationConfirmAndExit() {
    const activeSegRecipes = recipes.filter(
      (r): r is SegmentationPointClick => r instanceof SegmentationPointClick && r.active.value,
    );
    if (!activeSegRecipes.length) return;
    activeSegRecipes.forEach((r) => r.confirm());
    // The confirmed polygons are now permanent.
    preSegmentationFeatures.clear();
    onStereoSegmentationFinalize?.();
    // handleTrackEdit re-activates segmentation while the mode is Point, so
    // fall back to the default mode for the next edit.
    annotationModes.editing = 'rectangle';
    _selectKey('');
    const confirmedId = selectedTrackId.value;
    const removed = confirmedId !== null && _removeIfEmpty(confirmedId);
    selectTrack(removed ? null : confirmedId, false);
  }

  /**
   * Finalize any pending segmentation on the current camera WITHOUT
   * deselecting the track, then re-arm the recipe. Used by the cross-camera
   * continuation flow: when a segmentation point click lands on another
   * camera, the current camera's pending mask is locked in first, and the
   * recipe's accumulated prompt points are cleared so they cannot leak into
   * the other camera's prediction (the points belong to this camera's image).
   */
  function handleSegmentationFinalizePending() {
    const activeSegRecipes = recipes.filter(
      (r): r is SegmentationPointClick => r instanceof SegmentationPointClick && r.active.value,
    );
    if (!activeSegRecipes.length) {
      return;
    }
    if (!activeSegRecipes.some((r) => r.hasPendingPrediction() || r.hasPoints())) {
      // Nothing in progress on this camera: the recipe is already fresh.
      return;
    }
    // confirm() commits the pending mask (or just deactivates when there is
    // none); the commit targets the still-selected camera's track.
    activeSegRecipes.forEach((r) => r.confirm());
    // The confirmed polygons are now permanent.
    preSegmentationFeatures.clear();
    onStereoSegmentationFinalize?.();
    // Re-activate so the next click (on the other camera) segments fresh.
    // completeActivation re-emits Point editing mode and keeps the current
    // selection (handleSetAnnotationState re-selects the same track).
    activeSegRecipes.forEach((r) => {
      if (!r.active.value) {
        r.activate();
      }
    });
  }

  /**
   * Merge: Enabled whenever there are candidates in the merge list
   */
  function handleToggleMerge(): TrackId[] {
    if (!multiSelectActive.value && selectedTrackId.value !== null) {
      /* If no merge in progress and there is a selected track id */
      multiSelectList.value = [selectedTrackId.value];
      /* no editing in merge mode */
      selectTrack(selectedTrackId.value, false);
    } else {
      multiSelectList.value = [];
      handleGroupEdit(null);
    }
    return multiSelectList.value;
  }

  /**
   * Merge: Commit the multi-select list to merge
   */
  function handleCommitMerge() {
    if (multiSelectList.value.length >= 2) {
      const targetTrackId = multiSelectList.value[0];
      const otherTrackIds = multiSelectList.value.slice(1);
      cameraStore.mergeTracks(targetTrackId, otherTrackIds);
      handleRemoveTrack(otherTrackIds, true);
      handleToggleMerge();
      handleSelectTrack(targetTrackId, false);
    }
  }

  function handleStartLinking(camera: string) {
    if (!linkingState.value && selectedTrackId.value !== null) {
      linkingState.value = true;
      if (cameraStore.camMap.value.has(camera)) {
        linkingCamera.value = camera;
      } else {
        throw Error(`Camera: ${camera} does not exist in the system for linking`);
      }
    } else if (selectedTrackId.value === null) {
      throw Error('Cannot start Linking without a track selected');
    }
  }

  function handleStopLinking() {
    linkingState.value = false;
    linkingTrack.value = null;
    linkingCamera.value = '';
  }
  /**
   * Group: Add the currently selected track to a new group and
   * enter group editing mode.
   */
  function handleAddGroup() {
    if (selectedTrackId.value !== null) {
      const members = [cameraStore.getTrack(selectedTrackId.value, selectedCamera.value)];
      const groupStore = cameraStore.camMap.value.get(selectedCamera.value)?.groupStore;
      if (groupStore) {
        const newGrp = groupStore.add(members, groupSettings.value.newGroupSettings.type);
        handleGroupEdit(newGrp.id);
      }
    }
  }

  /**
   * Delete every track that is currently multi-selected.
   */
  async function handleDeleteSelectedTracks() {
    if (editingMultiTrack.value) {
      await handleRemoveTrack(multiSelectList.value, undefined, undefined, false);
      selectedTrackId.value = null;
    }
  }

  /**
   * Group: Remove group ids and unselect everything.
   */
  function handleRemoveGroup(ids: AnnotationId[]) {
    ids.forEach((groupId) => {
      const groupStore = cameraStore.camMap.value.get(selectedCamera.value)?.groupStore;
      if (groupStore) {
        groupStore.remove(groupId);
      }
    });
    /* Figure out next track ID */
    const maybeNextGroupId = selectNextGroup(1);
    const previousOrNext = maybeNextGroupId !== null
      ? maybeNextGroupId
      : selectNextGroup(-1);
    handleEscapeMode();
    handleGroupEdit(previousOrNext);
  }

  /**
   * Save original track feature state before segmentation prediction modifies it.
   * Used by handleSegmentationReset to restore the detection to its pre-segmentation state.
   */
  const preSegmentationFeatures = new Map<number, {
    hadFeature: boolean;
    bounds?: RectBounds;
    interpolate?: boolean;
    geometryFeatures?: GeoJSON.Feature[];
    fishLength?: number;
    attributes?: Feature['attributes'];
    existingPolygonKeys?: Set<string>;
  }>();

  /**
   * A mask is the detection's whole shape on that frame, so polygons from
   * elsewhere (a text query, an import, a drawn one) go with it; a reset
   * restores them.
   */
  function dropOtherPolygons(track: Track, frameNum: number) {
    track.getPolygonFeatures(frameNum).forEach((existing) => {
      if (existing.key !== SegmentationPolygonKey) {
        track.removeFeatureGeometry(frameNum, { key: existing.key, type: 'Polygon' });
      }
    });
  }

  /**
   * Segmentation prompt points for visualization (green=foreground, red=background)
   */
  const segmentationPoints: Ref<{ points: [number, number][]; labels: number[]; frameNum: number }> = ref({
    points: [],
    labels: [],
    frameNum: -1,
  });

  /**
   * Handle segmentation points update - update visual display of prompt points
   */
  function handleSegmentationPointsUpdated(data: { points: [number, number][]; labels: number[]; frameNum: number }) {
    segmentationPoints.value = {
      points: [...data.points],
      labels: [...data.labels],
      frameNum: data.frameNum,
    };
  }

  /**
   * A point-segmented mask is the first shape of a brand-new detection, so it
   * gets the same auto-populate pass (head/tail from the mask) as a drawn box,
   * again after every click that reshapes it. Refining an existing detection's
   * mask only lets an automatic head/tail line it already has follow the mask.
   */
  function emitMaskGeometry(
    track: Track,
    frameNum: number,
    polygons: SegmentationPolygon[],
    maskBounds: RectBounds,
  ) {
    if (!onNewAnnotationGeometry || polygons.length === 0) return;
    const saved = preSegmentationFeatures.get(frameNum);
    let replaces: SegmentationPolygon[] | undefined;
    if (saved?.hadFeature === true) {
      // An existing detection only gets its head/tail re-derived, and only
      // when it has one; whether that line is still an automatic one is
      // decided against the mask it is replacing.
      const before = saved.geometryFeatures ?? [];
      // The snapshot outlives a tool switch, so the line may be gone by now.
      const current = track.getFeature(frameNum)[0]?.geometry?.features;
      if (!headTailLine(before) || !headTailLine(current)) return;
      replaces = before
        .filter((f): f is GeoJSON.Feature<GeoJSON.Polygon> => f.geometry.type === 'Polygon')
        .map((f) => ({
          exterior: f.geometry.coordinates[0] as [number, number][],
          holes: f.geometry.coordinates.slice(1) as [number, number][][],
        }));
    }
    onNewAnnotationGeometry({
      camera: selectedCamera.value,
      trackId: track.id,
      frameNum,
      source: 'mask',
      polygons,
      maskBounds,
      replaces,
    });
  }

  /**
   * Store a mask's components as keyed polygons on the detection, dropping the
   * components of the previous prediction that this one no longer has.
   */
  function applySegmentationPolygons(
    track: Track,
    frameNum: number,
    components: ReturnType<typeof segmentationComponents>,
    bounds: RectBounds | null | undefined,
  ) {
    const polygons = segmentationPolygonFeatures(components, SegmentationPolygonKey);
    const keys = new Set(polygons.map((polygon) => polygon.properties?.key));
    track.getPolygonFeatures(frameNum).forEach((existing) => {
      if (isSegmentationPolygonKey(existing.key, SegmentationPolygonKey) && !keys.has(existing.key)) {
        track.removeFeatureGeometry(frameNum, { key: existing.key, type: 'Polygon' });
      }
    });
    const { interpolate: canInterpolate } = track.canInterpolate(frameNum);
    // A keyframe added to a new track follows the new-track setting, as when its
    // box is drawn. A pending mask is applied again on every visit to its frame,
    // so one that exists keeps whatever the user toggled it to since.
    const interpolate = creating && !track.features[frameNum]
      ? _shouldInterpolate(canInterpolate) : canInterpolate;
    const maskBounds = bounds || componentsBounds(components);
    // The box holds everything on the detection: a head/tail point the mask
    // does not reach (one the user placed, say) still belongs inside it.
    const [existing] = track.getFeature(frameNum);
    const linePoints = headTailLine(existing?.geometry?.features) ?? [];
    track.setFeature({
      frame: frameNum,
      flick: 0,
      bounds: linePoints.length ? boundsEnclosing(maskBounds, linePoints) : maskBounds,
      keyframe: true,
      interpolate,
    }, polygons as GeoJSON.Feature<TrackSupportedFeature>[]);
    return maskBounds;
  }

  /**
   * Handle segmentation prediction ready - update visual display with pending polygon/mask.
   * This is called when the segmentation model returns a prediction.
   * During editing, we show the polygon preview but don't commit it yet.
   */
  function handleSegmentationPredictionReady(result: SegmentationPredictionResult, fromClick = false) {
    if (selectedTrackId.value === null) {
      return;
    }

    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    if (!track) {
      return;
    }

    // Create polygon geometry from prediction result
    const components = segmentationComponents(result);
    if (components.length > 0) {
      // Update the track's feature with the preview polygon
      // Use frame number from the result if provided, otherwise current frame
      const targetFrame = result.frameNum ?? selectedCameraFrame();

      // Save original feature state before first prediction modifies the track
      if (!preSegmentationFeatures.has(targetFrame)) {
        const [existingFeature] = track.getFeature(targetFrame);
        // Track which polygon keys existed before segmentation so reset can
        // tell originals from segmentation-added polygons.
        const existingPolygonKeys = new Set<string>();
        if (existingFeature?.geometry?.features) {
          existingFeature.geometry.features.forEach((f) => {
            if (f.geometry.type === 'Polygon') {
              existingPolygonKeys.add(f.properties?.key ?? '');
            }
          });
        }
        if (existingFeature) {
          preSegmentationFeatures.set(targetFrame, {
            hadFeature: true,
            bounds: existingFeature.bounds
              ? [...existingFeature.bounds] as RectBounds : undefined,
            interpolate: existingFeature.interpolate,
            geometryFeatures: existingFeature.geometry?.features
              ? JSON.parse(JSON.stringify(existingFeature.geometry.features))
              : undefined,
            fishLength: existingFeature.fishLength,
            attributes: existingFeature.attributes
              ? JSON.parse(JSON.stringify(existingFeature.attributes))
              : undefined,
            existingPolygonKeys,
          });
        } else {
          preSegmentationFeatures.set(targetFrame, { hadFeature: false, existingPolygonKeys });
        }
      }

      dropOtherPolygons(track, targetFrame);
      const maskBounds = applySegmentationPolygons(track, targetFrame, components, result.bounds);

      mirrorFeatureToAlignedCameras(track.id, targetFrame);

      _nudgeEditingCanary();

      if (result.controlPoints) emitMaskGeometry(track, targetFrame, components, maskBounds);

      // Interactive stereo: as soon as the left polygon is predicted, generate
      // the other-camera polygon + head/tail lines + measurement automatically,
      // without waiting for the user to finalize the detection. Only fired for
      // fresh predictions (controlPoints present), so navigating frames or
      // restoring a pending preview does not re-trigger stereo work.
      if (onStereoAnnotationComplete && stereoInteractiveActive()
          && selectedTrackId.value !== null && result.controlPoints) {
        onStereoAnnotationComplete({
          type: 'segmentation',
          camera: selectedCamera.value,
          trackId: selectedTrackId.value as number,
          frameNum: targetFrame,
          points: result.controlPoints.points,
          labels: result.controlPoints.labels,
        });
      }

      // Continuous detection mode: each fresh foreground click commits its own
      // detection, then immediately start a new one so the next click segments a
      // new track instead of refining this one. controlPoints distinguishes a
      // real click from a preview restored on frame navigation; fromClick
      // excludes the right-click/Enter confirm path. Background (negative) clicks
      // only make sense as refinements, so they do not spawn a new detection.
      const { labels } = result.controlPoints ?? { labels: [] };
      const lastPointForeground = labels.length > 0 && labels[labels.length - 1] !== 0;
      if (fromClick && result.controlPoints && lastPointForeground
        && trackSettings.value.newTrackSettings?.mode === 'Detection'
        && trackSettings.value.newTrackSettings.modeSettings.Detection.continuous
        && recipes.some((r) => r instanceof SegmentationPointClick && r.active.value)) {
        preSegmentationFeatures.clear();
        onStereoSegmentationFinalize?.();
        handleAddTrackOrDetection();
      }
    }
  }

  /**
   * Handle segmentation prediction confirmed - commit the polygon to the track.
   * This is called when the user confirms the segmentation (right-click or Enter).
   */
  function handleSegmentationPredictionConfirmed(result: SegmentationPredictionResult) {
    // Each click already ran the stereo copy and auto-populate for this mask;
    // confirming only commits it.
    handleSegmentationPredictionReady({ ...result, controlPoints: undefined });
  }

  /** Click-path variant: a fresh point click that should honor continuous mode. */
  function handleSegmentationPredictionReadyFromClick(result: SegmentationPredictionResult) {
    handleSegmentationPredictionReady(result, true);
  }

  /**
   * Handle multi-frame segmentation confirmation.
   * Commits polygons for all frames that have valid predictions.
   */
  function handleSegmentationConfirmedMulti(result: MultiFrameSegmentationResult) {
    if (selectedTrackId.value === null) {
      return;
    }

    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    if (!track) {
      return;
    }

    // Apply each frame's prediction to the track
    result.frames.forEach((frameResult, frameNum) => {
      const components = segmentationComponents(frameResult);
      if (components.length > 0) {
        dropOtherPolygons(track, frameNum);
        applySegmentationPolygons(track, frameNum, components, frameResult.bounds);

        mirrorFeatureToAlignedCameras(track.id, frameNum);

        // Note: the other-camera (stereo) annotation is generated earlier, on
        // each fresh prediction (handleSegmentationPredictionReady), so there is
        // no need to regenerate it on confirm.
        preSegmentationFeatures.delete(frameNum);
      }
    });

    _nudgeEditingCanary();

    if (onStereoSegmentationFinalize && selectedTrackId.value !== null) {
      onStereoSegmentationFinalize({
        trackId: selectedTrackId.value as number,
        frameNums: Array.from(result.frames.keys()),
      });
    }
  }

  /**
   * Handle segmentation prediction error - show error dialog to user
   */
  function handleSegmentationPredictionError(errorMessage: string) {
    prompt({
      title: 'Segmentation Error',
      text: [errorMessage],
    });
  }

  /**
   * Restore one frame to its pre-segmentation snapshot (or delete the feature
   * when the session created it). Full delete+setFeature avoids setFeature
   * merge leftovers (head/tail, extra polygons) from looking "not reset".
   */
  function handleSegmentationReset(data: { frameNum: number }) {
    if (selectedTrackId.value === null) return;
    const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
    if (!track) return;

    const saved = preSegmentationFeatures.get(data.frameNum);
    if (!saved) return;

    if (!saved.hadFeature) {
      track.deleteFeature(data.frameNum);
    } else {
      track.deleteFeature(data.frameNum);
      const origFeatures = (saved.geometryFeatures
        ? JSON.parse(JSON.stringify(saved.geometryFeatures))
        : []) as GeoJSON.Feature<TrackSupportedFeature>[];
      track.setFeature({
        frame: data.frameNum,
        flick: 0,
        bounds: saved.bounds,
        keyframe: true,
        interpolate: saved.interpolate ?? false,
        fishLength: saved.fishLength,
        attributes: saved.attributes
          ? JSON.parse(JSON.stringify(saved.attributes))
          : undefined,
      }, origFeatures);
    }

    mirrorFeatureToAlignedCameras(track.id, data.frameNum);

    if (onStereoAnnotationReset && stereoInteractiveActive()) {
      onStereoAnnotationReset({
        trackId: selectedTrackId.value as number,
        frameNum: data.frameNum,
        sourceCamera: selectedCamera.value,
      });
    }

    preSegmentationFeatures.delete(data.frameNum);
    _nudgeEditingCanary();
  }

  /**
   * Clear every in-progress segmentation frame for the current detection.
   * Recipe resetPoints emits this so Reset always drops the pending mask(s),
   * not only frames the recipe still has prompt points for.
   */
  function handleSegmentationResetSession() {
    [...preSegmentationFeatures.keys()].forEach((frameNum) => {
      handleSegmentationReset({ frameNum });
    });
  }

  /**
   * Set up polygon recipe for adding a hole to an existing polygon.
   * The recipe emits an activate event that triggers creation mode.
   */
  function handleAddHole() {
    if (selectedTrackId.value === null) return;

    const polygonRecipe = recipes.find((r) => r.name === 'PolygonBase');
    if (polygonRecipe && 'setAddingHole' in polygonRecipe) {
      (polygonRecipe as { setAddingHole: () => void }).setAddingHole();
    }
  }

  /**
   * Set up polygon recipe for adding a new separate polygon.
   */
  function handleAddPolygon() {
    if (selectedTrackId.value === null) return;

    const polygonRecipe = recipes.find((r) => r.name === 'PolygonBase');
    if (polygonRecipe && 'setAddingPolygon' in polygonRecipe) {
      const track = cameraStore.getPossibleTrack(selectedTrackId.value, selectedCamera.value);
      if (track) {
        const newKey = track.getNextPolygonKey(selectedCameraFrame());
        (polygonRecipe as { setAddingPolygon: (key: string) => void }).setAddingPolygon(newKey);
      }
    }
  }

  /**
   * Cancel any in-progress creation mode (hole or polygon addition).
   */
  function handleCancelCreation() {
    const polygonRecipe = recipes.find((r) => r.name === 'PolygonBase');
    if (polygonRecipe && 'resetAddingMode' in polygonRecipe) {
      (polygonRecipe as { resetAddingMode: () => void }).resetAddingMode();
    }
  }

  /** Drop tool previews without replaying segmentation reset over restored data. */
  function prepareAnnotationUndo() {
    preSegmentationFeatures.clear();
    if (selectedTrackId.value !== null) _removeIfEmpty(selectedTrackId.value);
    selectedTrackId.value = null;
    recipes.forEach((recipe) => {
      if (recipe instanceof SegmentationPointClick) recipe.resetPoints();
    });
    handleCancelCreation();
    handleEscapeMode();
    onStereoSegmentationFinalize?.();
  }

  /**
   * Register a callback to finalize in-progress creation shapes.
   * Called by LayerManager to connect the edit layer's finalize method.
   */
  function registerFinalizeCreation(camera: string, cb: FinalizeCreation) {
    finalizeCreationCallbacks.set(camera, cb);
  }

  /**
   * Commit a half-drawn shape on the selected camera (or discard it if it has
   * too few points) before switching to another one. The detection it belongs
   * to stays selected, even in continuous mode.
   */
  function finalizeDrawing() {
    const trackId = selectedTrackId.value;
    finalizeCreationCallbacks.get(selectedCamera.value)?.(true);
    if (trackId !== null && selectedTrackId.value !== trackId) {
      handleSelectTrack(trackId, true);
    }
  }

  /* Subscribe to recipe activation events */
  recipes.forEach((r) => r.bus.$on('activate', handleSetAnnotationState));

  /* Subscribe to segmentation recipe events */
  recipes.forEach((r) => {
    if (r instanceof SegmentationPointClick) {
      r.bus.$on('points-updated', handleSegmentationPointsUpdated);
      r.bus.$on('prediction-ready', handleSegmentationPredictionReadyFromClick);
      r.bus.$on('prediction-confirmed', handleSegmentationPredictionConfirmed);
      r.bus.$on('prediction-confirmed-multi', handleSegmentationConfirmedMulti);
      r.bus.$on('prediction-error', handleSegmentationPredictionError);
      r.bus.$on('prediction-reset', handleSegmentationReset);
      r.bus.$on('prediction-reset-session', handleSegmentationResetSession);
    }
  });

  /* Unsubscribe before unmount */
  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') document.removeEventListener('mousedown', countMouseDown, true);
    recipes.forEach((r) => r.bus.$off('activate', handleSetAnnotationState));
    recipes.forEach((r) => {
      if (r instanceof SegmentationPointClick) {
        r.bus.$off('points-updated', handleSegmentationPointsUpdated);
        r.bus.$off('prediction-ready', handleSegmentationPredictionReadyFromClick);
        r.bus.$off('prediction-confirmed', handleSegmentationPredictionConfirmed);
        r.bus.$off('prediction-confirmed-multi', handleSegmentationConfirmedMulti);
        r.bus.$off('prediction-error', handleSegmentationPredictionError);
        r.bus.$off('prediction-reset', handleSegmentationReset);
        r.bus.$off('prediction-reset-session', handleSegmentationResetSession);
      }
    });
  });

  return {
    selectedTrackId,
    editingGroupId,
    editingMode,
    editingTrack,
    editingMultiTrack,
    editingDetails,
    linkingTrack,
    linkingState,
    linkingCamera,
    multiSelectList,
    multiSelectActive,
    visibleModes,
    selectedFeatureHandle,
    selectedFeatureHandles,
    selectedKey,
    placingLinePoint,
    loneLinePoint,
    selectedCamera,
    selectNextTrack,
    segmentationPoints,
    handler: {
      commitMerge: handleCommitMerge,
      confirmRecipe: handleConfirmRecipe,
      segmentationFinalizePending: handleSegmentationFinalizePending,
      segmentationConfirmAndExit: handleSegmentationConfirmAndExit,
      groupAdd: handleAddGroup,
      deleteSelectedTracks: handleDeleteSelectedTracks,
      groupEdit: handleGroupEdit,
      toggleMerge: handleToggleMerge,
      trackAdd: handleAddTrackOrDetection,
      trackAbort: handleEscapeMode,
      prepareAnnotationUndo,
      trackEdit: handleTrackEdit,
      trackSeek: handleTrackClick,
      trackSelect: handleSelectTrack,
      lassoSelect: handleLassoSelect,
      trackSelectNext: handleSelectNext,
      setTrackFeature: handleSetTrackFeature,
      updateRectBounds: handleUpdateRectBounds,
      updateGeoJSON: handleUpdateGeoJSON,
      removeTrack: handleRemoveTrack,
      removePoint: handleRemovePoint,
      removeAnnotation: handleRemoveAnnotation,
      removeGroup: handleRemoveGroup,
      selectFeatureHandle: handleSelectFeatureHandle,
      selectFeatureHandles: handleSelectFeatureHandles,
      setAnnotationState: handleSetAnnotationState,
      unstageFromMerge: handleUnstageFromMerge,
      startLinking: handleStartLinking,
      stopLinking: handleStopLinking,
      seekFrame,
      addHole: handleAddHole,
      addPolygon: handleAddPolygon,
      placeLinePoint: handlePlaceLinePoint,
      finishLinePoint: handleFinishLinePoint,
      cancelCreation: handleCancelCreation,
      registerFinalizeCreation,
      finalizeDrawing,
    },
  };
}
