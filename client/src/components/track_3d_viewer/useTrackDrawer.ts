import { computed, Ref, watch } from 'vue';
import {
  useTrackFilters,
  useSelectedTrackId,
  useTrackStyleManager,
  useCameraStore,
} from 'vue-media-annotator/provides';
import * as vtkMath from '@kitware/vtk.js/Common/Core/Math';
import { AnnotationId } from 'vue-media-annotator/BaseAnnotation';
import { AnnotationWithContext, TrackWithContext } from 'vue-media-annotator/BaseFilterControls';
import Track from 'vue-media-annotator/track';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import vtkPoints from '@kitware/vtk.js/Common/Core/Points';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkSphereSource from '@kitware/vtk.js/Filters/Sources/SphereSource';
import vtkConeSource from '@kitware/vtk.js/Filters/Sources/ConeSource';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray';
import vtkLookupTable from '@kitware/vtk.js/Common/Core/LookupTable';
import TrackManager, {
  DetectionEnds, Position, ShownDetection, TrackTracker,
} from './TrackManager';
import { injectAggregateController } from '../annotators/useMediaController';
import {
  getTrackColor, getTrackType, getTrackTypeColor, ViewUtils, Feature,
} from './trackUtils';
import { buildLookupTable } from './lookupTable';
import { extractStereo3dFeatures } from './misc';
import { Bounds3, robustBounds, Vec3 } from './positions';

export interface TrackDrawerParams {
  trackManager: TrackManager;
  onlyShowSelectedTrack: Ref<boolean>;
  detectionGlyphSize: Ref<number>;
  viewUtils: ViewUtils;
  renderer: Ref<vtkRenderer | undefined>;
}

export default function useTrackDrawer({
  trackManager,
  onlyShowSelectedTrack,
  detectionGlyphSize,
  viewUtils,
  renderer,
}: TrackDrawerParams) {
  const selectedTrackIdRef = useSelectedTrackId();
  const mediaController = injectAggregateController();
  const trackStyleManager = useTrackStyleManager();
  const filteredTracksRef = useTrackFilters();
  const cameraStore = useCameraStore();
  // The aggregate controller is replaced when cameras or alignment change, so
  // read its frame through it rather than holding on to the first one.
  const frameRef = computed(() => mediaController.value.frame.value);
  const trackTypes = new Set<string>();

  // We uses a sphere to represents a detection in space
  const detectionGlyphSource = vtkSphereSource.newInstance();

  // Pointing along +x and centered on the origin; each actor moves and turns it
  const headCone = vtkConeSource.newInstance({ resolution: 16, direction: [1, 0, 0] });
  const coneMapper = vtkMapper.newInstance();
  coneMapper.setInputConnection(headCone.getOutputPort());
  const conePool: vtkActor[] = [];

  /** The cone is as wide as a sphere and three times as long. */
  const sizeHeadCone = function sizeHeadCone(radius: number) {
    headCone.setRadius(radius);
    headCone.setHeight(3 * radius);
  };

  let sceneBounds: Bounds3 | null = null;
  // eslint-disable-next-line no-param-reassign
  viewUtils.sceneBounds = () => sceneBounds;

  /**
   * Measure the scene from the tracks that pass the filters, ignoring
   * outliers, and size the spheres as a percentage of it so they suit any
   * units (metres or millimetres).
   */
  const updateSceneBounds = function updateSceneBounds() {
    const points: Vec3[] = [];
    trackManager.forEachTrack(({ hidden, detectionsMap, endsMap }) => {
      if (hidden) return;
      detectionsMap.forEach((position) => points.push(position));
      endsMap.forEach(({ head, tail }) => points.push(head, tail));
    });
    sceneBounds = robustBounds(points);
    const bounds = sceneBounds;
    const extent = bounds
      ? Math.max(bounds[1] - bounds[0], bounds[3] - bounds[2], bounds[5] - bounds[4]) : 0;
    const distance = bounds ? Math.max(...bounds.map(Math.abs)) : 0;
    let scale = 1;
    if (extent > 0) {
      scale = extent;
    } else if (distance > 0) {
      scale = distance;
    }
    const radius = (Number(detectionGlyphSize.value) / 100) * scale;
    detectionGlyphSource.setRadius(radius);
    sizeHeadCone(radius);
  };

  watch(detectionGlyphSize, () => {
    updateSceneBounds();
    viewUtils.rerender();
  }, {
    immediate: true,
  });

  detectionGlyphSource.setThetaResolution(20);

  // Spheres are only drawn for the current frame, so a small pool of actors
  // sharing one mapper is reused on every frame instead of one actor per
  // detection in the dataset.
  const sphereMapper = vtkMapper.newInstance();
  sphereMapper.setInputConnection(detectionGlyphSource.getOutputPort());
  const spherePool: vtkActor[] = [];

  const getSphere = function getSphere(index: number) {
    if (!spherePool[index]) {
      const actor = vtkActor.newInstance();
      actor.setMapper(sphereMapper);
      // Shading that peaks at the type color itself, so the sphere matches it
      actor.getProperty().setDiffuse(0.6);
      actor.getProperty().setAmbient(0.4);
      actor.setVisibility(false);
      renderer.value?.addActor(actor);
      spherePool[index] = actor;
    }
    return spherePool[index];
  };

  /*
   * Detections that record a head and a tail are drawn as a body segment from
   * tail to head with a cone at the head. Like the spheres, these exist only
   * for the current frame: one line actor rebuilt per frame holds every body,
   * and a pool of cone actors shares one cone.
   */
  const bodyPolyData = vtkPolyData.newInstance();
  const bodyMapper = vtkMapper.newInstance();
  bodyMapper.setInputData(bodyPolyData);
  bodyMapper.setScalarModeToUseCellData();
  bodyMapper.setColorModeToDirectScalars();
  const bodyActor = vtkActor.newInstance();
  bodyActor.setMapper(bodyMapper);
  bodyActor.getProperty().setLineWidth(3);
  bodyActor.getProperty().setLighting(false);
  bodyActor.setVisibility(false);
  let bodyAdded = false;

  const getCone = function getCone(index: number) {
    if (!conePool[index]) {
      const actor = vtkActor.newInstance();
      actor.setMapper(coneMapper);
      actor.getProperty().setDiffuse(0.6);
      actor.getProperty().setAmbient(0.4);
      actor.setVisibility(false);
      renderer.value?.addActor(actor);
      conePool[index] = actor;
    }
    return conePool[index];
  };

  /** Put a cone's tip on the head, pointing away from the tail. */
  const placeCone = function placeCone(cone: vtkActor, { head, tail }: DetectionEnds) {
    const length = Math.hypot(...head.map((value, axis) => value - tail[axis]));
    const [dx, dy, dz] = head.map((value, axis) => (value - tail[axis]) / length);
    // The rotation taking +x onto the direction, as a quaternion [x, y, z, w]
    let rotation = [0, -dz, dy, 1 + dx];
    if (rotation[3] < 1e-9) rotation = [0, 1, 0, 0]; // pointing along -x
    const norm = Math.hypot(...rotation);
    cone.setOrientationFromQuaternion(new Float32Array(rotation.map((value) => value / norm)));
    const half = headCone.getHeight() / 2;
    cone.setPosition(head[0] - dx * half, head[1] - dy * half, head[2] - dz * half);
  };

  /** Draw the bodies and head cones of the shown detections that have both ends. */
  const showFrameEnds = function showFrameEnds(
    shown: ShownDetection[],
    colorOf: (trackId: AnnotationId) => [number, number, number] | undefined,
  ) {
    const withEnds = shown.filter(({ ends }) => ends);
    if (!bodyAdded && renderer.value) {
      renderer.value.addActor(bodyActor);
      bodyAdded = true;
    }
    const points = vtkPoints.newInstance();
    points.setNumberOfPoints(withEnds.length * 2);
    const cells = new Uint32Array(withEnds.length * 3);
    const colors = new Uint8Array(withEnds.length * 3);
    withEnds.forEach(({ trackId, ends }, idx) => {
      const { head, tail } = ends as DetectionEnds;
      points.setPoint(2 * idx, ...tail);
      points.setPoint(2 * idx + 1, ...head);
      cells.set([2, 2 * idx, 2 * idx + 1], 3 * idx);
      const color = colorOf(trackId) ?? [1, 1, 1];
      colors.set(color.map((value) => Math.round(255 * value)), 3 * idx);

      const cone = getCone(idx);
      placeCone(cone, ends as DetectionEnds);
      cone.getProperty().setColor(...color);
      cone.setVisibility(true);
    });
    conePool.slice(withEnds.length).forEach((cone) => cone.setVisibility(false));
    bodyPolyData.setPoints(points);
    bodyPolyData.setLines(vtkCellArray.newInstance({ values: cells }));
    bodyPolyData.getCellData().setScalars(vtkDataArray.newInstance({
      name: 'colors', numberOfComponents: 3, values: colors,
    }));
    bodyPolyData.modified();
    bodyActor.setVisibility(withEnds.length > 0);
  };

  /**
   * A track's detections are shown when the track passes the filters and,
   * in only-selected mode, when it is the selected track.
   */
  const isDetectionShown = function isDetectionShown(trackId: AnnotationId) {
    const trackTracker = trackManager.getTrack(trackId);
    if (!trackTracker || trackTracker.hidden) {
      return false;
    }
    return !onlyShowSelectedTrack.value || trackId === selectedTrackIdRef.value;
  };

  /** Draw a sphere for each shown detection of the given frame. */
  const showFrameDetections = function showFrameDetections(frameNumber: number) {
    const frameTracker = trackManager.getFrameTracker(frameNumber);
    const shown: ShownDetection[] = [];
    frameTracker?.trackIds.forEach((trackId, idx) => {
      if (isDetectionShown(trackId)) {
        shown.push({
          trackId,
          position: frameTracker.positions[idx],
          ends: trackManager.getTrack(trackId)?.endsMap.get(frameNumber),
        });
      }
    });
    const selectedColor = vtkMath.hex2float(
      trackStyleManager.stateStyles.selected.color,
    ) as [number, number, number];
    const colorOf = (trackId: AnnotationId) => (trackId === selectedTrackIdRef.value
      ? selectedColor : trackManager.getTrack(trackId)?.trackColor);
    shown.forEach(({ trackId, position }, idx) => {
      const sphere = getSphere(idx);
      sphere.setPosition(...position);
      const color = colorOf(trackId);
      if (color) sphere.getProperty().setColor(...color);
      sphere.setVisibility(true);
    });
    spherePool.slice(shown.length).forEach((sphere) => sphere.setVisibility(false));
    showFrameEnds(shown, colorOf);
    // eslint-disable-next-line no-param-reassign
    trackManager.shownDetections = shown;
  };

  const drawFeature = function drawFeature(
    points: vtkPoints,
    lines: vtkCellArray,
    { x, y, z }: { x: number; y: number; z: number},
    idx: number,
    frameDataArray: vtkDataArray,
    frameNumber: number,
  ): Position {
    points.setPoint(
      idx,
      x,
      y,
      z,
    );

    frameDataArray.setTuple(idx, [frameNumber]);

    if (idx > 0) {
      // eslint-disable-next-line no-param-reassign
      lines.getData()[idx] = idx - 1;
      // eslint-disable-next-line no-param-reassign
      lines.getData()[idx + 1] = idx;
    }

    return [x, y, z];
  };

  /**
   * A 3D track is vtkPolyData made of one single line.
   * Each point in this line represents a single detection.
   * The points are ordered by frame number.
   * We also store a point data field array to store the exact frame number of each point.
   */
  const drawTrack = function drawTrack(
    mapper: vtkMapper,
    features: Feature[],
  ) {
    const numberOfFeatures = features.length;
    // One point stands for one detection
    const points = vtkPoints.newInstance();
    const trackPolyData = vtkPolyData.newInstance();

    const frameDataArray = vtkDataArray.newInstance({
      numberOfComponents: 1,
      size: numberOfFeatures,
      dataType: 'Uint32Array',
      name: 'frames',
    });

    const trackActor = vtkActor.newInstance();
    const trackActorProperty = trackActor.getProperty();
    points.setNumberOfPoints(numberOfFeatures);

    const lines = vtkCellArray.newInstance({ size: numberOfFeatures + 1 });
    lines.getData()[0] = numberOfFeatures;

    const frameDetections: [number, Position, DetectionEnds?][] = features
      .map((feature, idx) => {
        const position = drawFeature(
          points,
          lines,
          feature,
          idx,
          frameDataArray,
          feature.frameNumber,
        );
        const { head, tail } = feature;
        return [feature.frameNumber, position, head && tail ? { head, tail } : undefined];
      });

    trackPolyData.setPoints(points);

    // store the frame number of each point
    trackPolyData.getPointData().setScalars(frameDataArray);

    mapper.setInputData(trackPolyData);
    trackPolyData.setLines(lines);

    // trackActorProperty.setColor(...trackColor);
    trackActorProperty.setLineWidth(3);
    // Unlit, so the line shows its type color as is, like the 2D annotations
    trackActorProperty.setLighting(false);
    trackActor.setMapper(mapper);

    if (renderer.value) {
      renderer.value.addActor(trackActor);
    }

    return {
      trackActor,
      frameDetections,
    };
  };

  /**
   * Emphasize on a specific track: make sure it is visible, increase its line width and
   * set its color to selected
   */
  const emphasizeTrack = function emphasizeTrack(trackId: AnnotationId) {
    const trackTracker = trackManager.getTrack(trackId);

    if (!trackTracker) {
      return;
    }

    const { trackActor } = trackTracker;
    // A filtered-out or unchecked track can still be selected from the list
    trackActor.setVisibility(!trackTracker.hidden);
    trackActor.getProperty().setLineWidth(5);
    // Its selection color comes from updateLookupTables: the line is colored
    // by its frame scalars, so the actor color would be ignored.
  };

  const deEmphasizeTrack = function deEmphasizeTrack(trackActor: vtkActor) {
    // Restore line width
    trackActor.getProperty().setLineWidth(3);
  };

  const hideTrack = function hideTrack(trackMap: TrackTracker) {
    trackMap.trackActor.setVisibility(false);
  };

  /**
   * Hide all tracks except the one matching the track id passed in the except param.
   */
  const hideAllTracks = function hideAllTracks(except?: AnnotationId | null) {
    trackManager.forEachTrack(({ trackActor }, trackId) => {
      if (trackId !== except) {
        trackActor.setVisibility(false);
      }
    });
  };

  /**
   * Show all tracks, except the ones that are explicitly flagged as hidden
   */
  const showAllTracks = function showAllTracks() {
    trackManager.forEachTrack(({ trackActor, hidden }) => {
      if (hidden) {
        return;
      }

      trackActor.setVisibility(true);
    });
  };

  /**
   * Sum of the revisions of a track's per-camera copies: it changes whenever a
   * feature, an attribute or the type of the track changes on any camera.
   */
  const getTrackRevision = function getTrackRevision(trackId: AnnotationId) {
    return cameraStore.getTrackAll(trackId)
      .reduce((sum, track) => sum + track.revision.value, 0);
  };
  // Revision each track was last drawn at, to redraw tracks edited since.
  const drawnRevisions = new Map<AnnotationId, number>();

  const initializeTrack = function initializeTrack(trackWithContext: TrackWithContext) {
    const trackId = trackWithContext.annotation.id;
    drawnRevisions.set(trackId, getTrackRevision(trackId));
    // One Track per camera; the 3D points may live on any of them.
    const features: Feature[] = extractStereo3dFeatures(cameraStore.getTrackAll(trackId));

    if (features.length > 0) {
      const trackColor = getTrackColor(trackWithContext, trackStyleManager);
      const mapper = vtkMapper.newInstance({
        useLookupTableScalarRange: true,
      });
      mapper.setColorByArrayName('frames');
      mapper.setScalarVisibility(true);
      mapper.setColorModeToMapScalars();
      mapper.setInterpolateScalarsBeforeMapping(true);

      const { trackActor, frameDetections } = drawTrack(mapper, features);

      const trackType = getTrackType(trackWithContext);
      trackTypes.add(trackType);
      trackManager.registerTrack(trackId, trackActor, frameDetections, trackColor, trackType);
    }
  };

  /**
   * Build one lookup table per track type.
   * Then, assign the correct lookup table to the track actor mapper.
   */
  const updateLookupTables = function updateLookupTables(currentFrame: number) {
    const selectedColor = vtkMath.hex2float(
      trackStyleManager.stateStyles.selected.color,
    ) as [number, number, number];
    const selectedLut = buildLookupTable(selectedColor, currentFrame);
    const trackTypeToLut: Map<string, vtkLookupTable> = new Map();
    trackTypes.forEach((trackType) => {
      if (!trackTypeToLut.get(trackType)) {
        const trackTypeColor = getTrackTypeColor(trackType, trackStyleManager);
        trackTypeToLut.set(trackType, buildLookupTable(trackTypeColor, currentFrame));
      }
    });

    trackManager.forEachTrack((trackTracker, trackId) => {
      const { trackType } = trackTracker;
      const lut = trackId === selectedTrackIdRef.value
        ? selectedLut
        : trackTypeToLut.get(trackType);
      const mapper = trackTracker.trackActor.getMapper();
      if (mapper && lut) { mapper.setLookupTable(lut); }
    });
  };

  /**
   * Show the detections representation for the current frame and hide others.
   * If onlyShowSelectedTrack is true, only detections from this track will be shown.
   */
  const onFrameChange = function onFrameChange(newFrameNumber: number) {
    updateLookupTables(newFrameNumber);
    showFrameDetections(newFrameNumber);
    viewUtils.rerender();
  };

  /**
   * Emphasize on the new selected track and de-emphasize the previous one.
   */
  const onSelectedTrackChange = function onSelectedTrackChange(
    newTrackId: number|null,
    oldTrackId: number|null,
  ) {
    if (newTrackId !== null) {
      emphasizeTrack(newTrackId);
    }

    // The old track may have no 3D positions, and so no tracker
    const oldTracker = oldTrackId !== null ? trackManager.getTrack(oldTrackId) : undefined;
    if (oldTracker) {
      deEmphasizeTrack(oldTracker.trackActor);

      if (onlyShowSelectedTrack.value) {
        hideTrack(oldTracker);
      }
    }

    updateLookupTables(frameRef.value);
    showFrameDetections(frameRef.value);
    viewUtils.rerender();
  };

  const onOnlyShowSelectedTrackChange = function onOnlyShowSelectedTrackChange(
    newOnlyShowSelectedTrack: boolean,
  ) {
    if (newOnlyShowSelectedTrack) {
      // Hide all tracks except the one that is selected (if there is one)
      hideAllTracks(selectedTrackIdRef.value);
    } else {
      showAllTracks();
    }
    showFrameDetections(frameRef.value);

    viewUtils.rerender(true);
  };

  const onFilteredAnnotationsChange = function onFilteredAnnotationsChange(
    annotations: AnnotationWithContext<Track>[],
  ) {
    const trackIds = new Set<AnnotationId>();
    let typeChanged = false;

    annotations.forEach((trackWithContext) => {
      const trackId = trackWithContext.annotation.id;
      trackIds.add(trackId);

      let trackTracker = trackManager.getTrack(trackId);

      // New track, so initialize it
      if (!trackTracker) {
        initializeTrack(trackWithContext);
        trackTracker = trackManager.getTrack(trackId);
      }
      if (trackTracker) {
        // Filters can change which of its types a track shows as (its best
        // one that passes), and so its color
        const trackType = getTrackType(trackWithContext);
        if (trackType !== trackTracker.trackType) {
          trackTracker.trackType = trackType;
          trackTracker.trackColor = getTrackTypeColor(trackType, trackStyleManager);
          trackTypes.add(trackType);
          typeChanged = true;
        }
        // The track passes the filters; in only-selected mode its line is
        // still drawn only when it is the selected track.
        trackTracker.hidden = false;
        trackTracker.trackActor.setVisibility(
          !onlyShowSelectedTrack.value || trackId === selectedTrackIdRef.value,
        );
      }
    });

    // Tracks that are filtered out or unchecked are hidden
    trackManager.forEachTrack((track, trackId) => {
      if (!trackIds.has(trackId)) {
        // eslint-disable-next-line no-param-reassign
        track.hidden = true;
        track.trackActor.setVisibility(false);
      }
    });

    if (typeChanged) updateLookupTables(frameRef.value);
    updateSceneBounds();
    showFrameDetections(frameRef.value);
    viewUtils.rerender();
  };

  /** Redraw the filtered tracks edited since they were drawn. */
  const onTrackRevisionsChange = function onTrackRevisionsChange(
    revisions: [AnnotationId, number][],
  ) {
    let redrawn = false;
    revisions.forEach(([trackId, revision]) => {
      const drawnRevision = drawnRevisions.get(trackId);
      if (drawnRevision === undefined || drawnRevision === revision) {
        // New tracks are drawn by onFilteredAnnotationsChange
        return;
      }
      const trackWithContext = filteredTracksRef.enabledAnnotations.value
        .find((track) => track.annotation.id === trackId);
      if (!trackWithContext) return;
      const removed = trackManager.removeTrack(trackId);
      if (removed) {
        renderer.value?.removeActor(removed.trackActor);
        removed.trackActor.delete();
      }
      initializeTrack(trackWithContext);
      const trackTracker = trackManager.getTrack(trackId);
      if (trackTracker) {
        trackTracker.trackActor.setVisibility(
          !onlyShowSelectedTrack.value || trackId === selectedTrackIdRef.value,
        );
        if (trackId === selectedTrackIdRef.value) {
          emphasizeTrack(trackId);
        }
      }
      redrawn = true;
    });
    if (redrawn) {
      updateSceneBounds();
      updateLookupTables(frameRef.value);
      showFrameDetections(frameRef.value);
      viewUtils.rerender();
    }
  };

  const initializeTracks = function drawTracks() {
    filteredTracksRef.enabledAnnotations.value.forEach(initializeTrack);
    updateSceneBounds();

    onFrameChange(frameRef.value);
    onSelectedTrackChange(selectedTrackIdRef.value, null);
  };

  /** Follow type color changes made while the viewer is open. */
  const onStyleChange = function onStyleChange() {
    trackManager.forEachTrack((trackTracker) => {
      // eslint-disable-next-line no-param-reassign
      trackTracker.trackColor = getTrackTypeColor(trackTracker.trackType, trackStyleManager);
    });
    updateLookupTables(frameRef.value);
    showFrameDetections(frameRef.value);
    viewUtils.rerender();
  };

  /** The spheres drawn on the current frame, in world units, for picking. */
  const visibleBalls = function visibleBalls() {
    const radius = detectionGlyphSource.getRadius();
    return trackManager.shownDetections.map(({ trackId, position }) => ({
      trackId, center: position as Vec3, radius,
    }));
  };

  watch(selectedTrackIdRef, onSelectedTrackChange);
  watch(trackStyleManager.typeStyling, onStyleChange);
  watch(frameRef, onFrameChange);
  watch(onlyShowSelectedTrack, onOnlyShowSelectedTrackChange);
  // Enabled: passing the type and confidence filters and checked in the track
  // list, the same tracks the camera panes draw
  watch(filteredTracksRef.enabledAnnotations, onFilteredAnnotationsChange);
  watch(
    () => filteredTracksRef.enabledAnnotations.value.map(
      ({ annotation }) => [annotation.id, getTrackRevision(annotation.id)] as [AnnotationId, number],
    ),
    onTrackRevisionsChange,
  );

  return {
    onSelectedTrackChange,
    onFrameChange,
    initializeTracks,
    initialize: initializeTracks,
    visibleBalls,
    /** The spheres' radius, in world units. */
    glyphRadius: () => detectionGlyphSource.getRadius(),
  };
}
