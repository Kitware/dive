<script lang="ts">
import {
  ref, computed, onMounted, onBeforeUnmount, defineComponent, watch, PropType,
} from 'vue';

import '@kitware/vtk.js/Rendering/Profiles/Glyph';
import '@kitware/vtk.js/Rendering/Profiles/Geometry';

import vtkCubeAxesActor from '@kitware/vtk.js/Rendering/Core/CubeAxesActor';
import vtkOpenGLRenderWindow from '@kitware/vtk.js/Rendering/OpenGL/RenderWindow';
import vtkRenderer from '@kitware/vtk.js/Rendering/Core/Renderer';
import vtkRenderWindow from '@kitware/vtk.js/Rendering/Core/RenderWindow';
import vtkRenderWindowInteractor from '@kitware/vtk.js/Rendering/Core/RenderWindowInteractor';
import vtkInteractorStyleTrackballCamera from '@kitware/vtk.js/Interaction/Style/InteractorStyleTrackballCamera';
import { debounce } from '@kitware/vtk.js/macros';
import {
  useHandler,
  useSelectedTrackId,
  useTrackStyleManager,
  useTrackViewerSettingsStore,
} from 'vue-media-annotator/provides';
import { ViewUtils } from './trackUtils';
import TrackManager from './TrackManager';
import useTrackDrawer from './useTrackDrawer';
import { boundsAreValid, smoothBounds } from './utils';
import { noOp } from './misc';
import { useOrientationMarkerWidget } from './useOrientationMarkerWidget';
import { useLabelDrawer } from './useLabelDrawer';
import useSceneGuides from './useSceneGuides';
import { RigCalibration } from './sceneGuides';
import { Vec3 } from './positions';
import { ballAt, Point2 } from './picking';
import { injectAggregateController } from '../annotators/useMediaController';

const TRACK_FONT = 'bold 14px sans-serif';
const SELECTED_FONT = 'bold 18px sans-serif';
const GUIDE_FONT = '12px sans-serif';
// Screen pixels: the least a ball measures for picking, and how far a press
// may travel before it counts as a drag of the view
const MINIMUM_PICK_RADIUS = 6;
const CLICK_TRAVEL = 4;
// Degrees the view turns for each press of a rotate button
const ROTATE_STEP = 15;

export default defineComponent({
  name: 'TrackViewer',

  props: {
    /** The stereo rig, to draw its cameras; the left one alone shows without it. */
    calibration: {
      type: Object as PropType<RigCalibration | null>,
      default: null,
    },
  },

  setup(props) {
    const orientationMarkerWidget = useOrientationMarkerWidget();
    const trackViewerSettingsStore = useTrackViewerSettingsStore();

    const {
      onlyShowSelectedTrack,
      cameraParallelProjection,
      detectionGlyphSize,
      cubeAxesBounds,
      adjustCubeAxesBoundsManually,
      showAxesBox,
      lockToSelectedTrack,
    } = trackViewerSettingsStore;
    const selectedTrackIdRef = useSelectedTrackId();
    const mediaController = injectAggregateController();
    // The aggregate controller is replaced when cameras or alignment change
    const frameRef = computed(() => mediaController.value.frame.value);
    const trackStyleManager = useTrackStyleManager();
    const handler = useHandler();

    const renderer = ref<vtkRenderer>();
    const viewportDimensions = ref({
      height: 0,
      width: 0,
    });

    // Initialize the data structure to keep track of every tracks present in the 3d view
    const trackManager = new TrackManager();
    const vtkContainer = ref<HTMLDivElement>();

    let renderWindow: vtkRenderWindow | undefined;
    let renderWindowInteractor: vtkRenderWindowInteractor | undefined;
    const openglRenderWindow = ref<vtkOpenGLRenderWindow>();

    const viewUtils: ViewUtils = {
      rerender: noOp,
      sceneBounds: () => null,
    };
    const sceneGuides = useSceneGuides(renderer);
    let frameView: () => void = noOp;
    // True until the user turns, pans or zooms the view: a framed view is
    // framed again when the pane changes size, since the pane only reaches
    // its final size after the viewer mounts.
    let viewIsFramed = false;
    /**
     * While locked, the view turns around the selected track: the camera's
     * focal point, which the mouse rotates about, follows the track's
     * detection on the current frame. The camera moves with it, keeping its
     * direction and distance. On frames without a detection the view stays put.
     */
    const followSelectedTrack = function followSelectedTrack() {
      const selectedId = selectedTrackIdRef.value;
      if (!lockToSelectedTrack.value || selectedId === null || !renderer.value) return false;
      const target = trackManager.getTrack(selectedId)?.detectionsMap.get(frameRef.value);
      if (!target) return false;
      const camera = renderer.value.getActiveCamera();
      const focal = camera.getFocalPoint();
      const position = camera.getPosition();
      camera.setFocalPoint(...target);
      camera.setPosition(
        position[0] + target[0] - focal[0],
        position[1] + target[1] - focal[1],
        position[2] + target[2] - focal[2],
      );
      // Framing looks at the scene's middle; centered on the track it is off
      camera.setWindowCenter(0, 0);
      renderer.value.resetCameraClippingRange();
      return true;
    };

    const resetView = () => {
      frameView();
      followSelectedTrack();
      viewUtils.rerender();
    };

    const toggleLock = () => {
      lockToSelectedTrack.value = !lockToSelectedTrack.value;
    };
    watch([lockToSelectedTrack, selectedTrackIdRef, frameRef], () => {
      if (followSelectedTrack()) viewUtils.rerender();
    });
    /**
     * Turns the scene about the vertical through what the view looks at:
     * -1 counter-clockwise as seen from above, 1 clockwise.
     */
    const rotateView = (direction: number) => {
      if (!renderer.value) return;
      const camera = renderer.value.getActiveCamera();
      viewIsFramed = false;
      camera.azimuth(direction * ROTATE_STEP);
      camera.orthogonalizeViewUp();
      renderer.value.resetCameraClippingRange();
      viewUtils.rerender();
    };

    let vtkContainerResizeObserver: ResizeObserver | null = null;

    const { initialize: initializeTrackDrawer, visibleBalls, glyphRadius } = useTrackDrawer({
      trackManager,
      onlyShowSelectedTrack,
      detectionGlyphSize,
      viewUtils,
      renderer,
    });

    const { initialize: initializeLabelDrawer, drawLabels, clearLabelContext } = useLabelDrawer({
      renderer,
      viewportDimensions,
      openglRenderWindow,
    });

    /** Where a point is drawn in the pane, or null when it is behind the viewer. */
    const toScreen = function toScreen(position: Vec3): Point2 | null {
      if (!renderer.value || !openglRenderWindow.value) return null;
      const camera = renderer.value.getActiveCamera();
      const eye = camera.getPosition();
      const direction = camera.getDirectionOfProjection();
      const ahead = position.reduce(
        (sum, value, axis) => sum + (value - eye[axis]) * direction[axis],
        0,
      );
      if (ahead <= 0) return null;
      const display = openglRenderWindow.value.worldToDisplay(...position, renderer.value);
      return [display[0], viewportDimensions.value.height - display[1]];
    };

    /** How big a sphere of this world radius at this point is drawn, in pixels. */
    const screenRadius = function screenRadius(center: Vec3, radius: number) {
      const up = renderer.value?.getActiveCamera().getViewUp() ?? [0, 1, 0];
      const middle = toScreen(center);
      const edge = toScreen(center.map((value, axis) => value + radius * up[axis]) as Vec3);
      return middle && edge ? Math.hypot(edge[0] - middle[0], edge[1] - middle[1]) : null;
    };

    // Half a label's height, plus a gap, above the top of the sphere
    const LABEL_GAP = 9;
    const labelLift = (position: Vec3) => (
      screenRadius(position, glyphRadius()) ?? 0) + LABEL_GAP;

    const drawCurrentFrameDetectionLabels = function drawCurrentFrameDetectionLabels() {
      clearLabelContext();
      sceneGuides.labels().forEach(({ position, text, color }) => {
        drawLabels(new Map([[position, text]]), { color, font: GUIDE_FONT });
      });
      const selectedId = selectedTrackIdRef.value;
      const positionToLabel = new Map<Vec3, string>();
      let selectedPosition: Vec3 | undefined;
      trackManager.shownDetections.forEach(({ trackId, position }) => {
        if (trackId === selectedId) {
          selectedPosition = position;
        } else {
          positionToLabel.set(position, String(trackId));
        }
      });
      drawLabels(positionToLabel, { color: 'white', font: TRACK_FONT, lift: labelLift });
      // Drawn last so the selected track's label is never covered
      if (selectedPosition) {
        drawLabels(new Map([[selectedPosition, String(selectedId)]]), {
          color: trackStyleManager.stateStyles.selected.color,
          font: SELECTED_FONT,
          lift: (position) => labelLift(position) + 2,
        });
      }
    };

    /** The track whose sphere is under the pointer, or null. */
    const trackAt = function trackAt(event: MouseEvent) {
      const bounds = vtkContainer.value?.getBoundingClientRect();
      if (!bounds) return null;
      const balls = visibleBalls().flatMap(({ trackId, center, radius }) => {
        const middle = toScreen(center);
        const size = screenRadius(center, radius);
        return middle && size !== null ? [{ id: trackId, center: middle, radius: size }] : [];
      });
      return ballAt(
        balls,
        [event.clientX - bounds.left, event.clientY - bounds.top],
        MINIMUM_PICK_RADIUS,
      );
    };

    let pressed: Point2 | null = null;
    const onPointerDown = function onPointerDown(event: PointerEvent) {
      pressed = [event.clientX, event.clientY];
    };
    const onWheel = function onWheel() {
      viewIsFramed = false;
    };
    // A press that does not move selects the track under it, or clears the
    // selection over empty space; one that moves turns the view
    const onPointerUp = function onPointerUp(event: PointerEvent) {
      const start = pressed;
      pressed = null;
      if (!start || event.button !== 0
        || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > CLICK_TRAVEL) {
        return;
      }
      const trackId = trackAt(event);
      if (trackId !== selectedTrackIdRef.value) {
        handler.trackSelect(trackId, false);
      }
    };
    const onPointerMove = function onPointerMove(event: PointerEvent) {
      if (pressed
        && Math.hypot(event.clientX - pressed[0], event.clientY - pressed[1]) > CLICK_TRAVEL) {
        viewIsFramed = false;
      }
      if (vtkContainer.value && event.buttons === 0) {
        vtkContainer.value.style.cursor = trackAt(event) === null ? '' : 'pointer';
      }
    };

    onMounted(() => {
      renderWindow = vtkRenderWindow.newInstance();

      openglRenderWindow.value = vtkOpenGLRenderWindow.newInstance();
      renderWindow.addView(openglRenderWindow.value);

      openglRenderWindow.value.setContainer(vtkContainer.value!);

      // Initialize the openglRenderWindow original size

      const { width, height } = vtkContainer.value!.getBoundingClientRect();
      openglRenderWindow.value.setSize(width, height);
      viewportDimensions.value.width = width;
      viewportDimensions.value.height = height;
      renderWindowInteractor = vtkRenderWindowInteractor.newInstance();
      renderWindowInteractor.setView(openglRenderWindow.value);
      renderWindowInteractor.initialize();
      renderWindowInteractor.bindEvents(vtkContainer.value);
      vtkContainer.value!.addEventListener('pointerdown', onPointerDown);
      vtkContainer.value!.addEventListener('pointerup', onPointerUp);
      vtkContainer.value!.addEventListener('pointermove', onPointerMove);
      vtkContainer.value!.addEventListener('wheel', onWheel, { passive: true });
      renderWindowInteractor.setInteractorStyle(vtkInteractorStyleTrackballCamera.newInstance());

      renderWindowInteractor.onAnimation(drawCurrentFrameDetectionLabels);

      renderer.value = vtkRenderer.newInstance({
        background: [0, 0, 0],
      });
      const { labelTextCanvas } = initializeLabelDrawer();
      // Initialize the openglRenderWindow original size

      vtkContainer.value!.appendChild(labelTextCanvas);
      renderWindow.addRenderer(renderer.value);

      const camera = renderer.value.getActiveCamera();
      /**
       * Positions are in the left camera's frame (x right, y down, z forward).
       * The view looks down the depth axis like the cameras do, from just
       * behind and above the rig so the rig itself stays in sight.
       */
      frameView = () => {
        if (!renderer.value) return;
        camera.setFocalPoint(0, 0, 0);
        camera.setPosition(0, -0.35, -1);
        camera.setViewUp(0, -1, 0);
        renderer.value.resetCamera(sceneGuides.extent());
        // resetCamera fits the bounding sphere, which leaves a wide margin, and
        // looking down on the grid leaves the top of the view empty. It fits
        // the height only, so a narrow pane needs to stand further back.
        const { width, height } = viewportDimensions.value;
        const aspect = height > 0 ? width / height : 1;
        camera.dolly(1.9 * Math.min(1, aspect / 1.6));
        camera.setWindowCenter(0, -0.2);
        renderer.value.resetCameraClippingRange();
        viewIsFramed = true;
      };

      watch(cameraParallelProjection, (parProjection) => {
        if (!renderer.value) {
          throw new Error('vtkRenderer instance not found.');
        }
        renderer.value.getActiveCamera().setParallelProjection(parProjection);
        // renderer.value.resetCamera();
        viewUtils.rerender();
      }, {
        immediate: true,
      });

      // trying to turn off shadows
      const light = renderer.value.getLights()[0];

      if (light) {
        light.setShadowAttenuation(0);
      }

      const cubeAxes = vtkCubeAxesActor.newInstance();
      cubeAxes.setCamera(camera);
      cubeAxes.setVisibility(showAxesBox.value);

      // The axes box spans the plotted positions, ignoring outliers
      const dataBounds = () => {
        const bounds = viewUtils.sceneBounds();
        return smoothBounds(bounds && boundsAreValid(bounds) ? bounds : [-1, 1, -1, 1, -1, 1]);
      };

      let guidesKey = '';
      let framedRig = '';
      let framedData = false;
      /** Rebuild the grid, axes and rig when the data's extent or the rig changes. */
      const updateGuides = function updateGuides() {
        const sceneBounds = viewUtils.sceneBounds();
        const rigKey = JSON.stringify(props.calibration);
        const key = JSON.stringify(sceneBounds) + rigKey;
        if (key === guidesKey) return;
        // The first positions to appear, or a new rig, change what there is to frame
        const reframe = guidesKey === '' || rigKey !== framedRig
          || (sceneBounds !== null) !== framedData;
        guidesKey = key;
        framedRig = rigKey;
        framedData = sceneBounds !== null;
        sceneGuides.build(sceneBounds, props.calibration);
        if (reframe) {
          frameView();
          followSelectedTrack();
        }
      };

      viewUtils.rerender = debounce((resetCamera = false) => {
        if (!renderWindow || renderWindow.isDeleted() || !renderer.value) {
          // pass
        } else {
          updateGuides();
          if (!adjustCubeAxesBoundsManually.value && viewUtils.sceneBounds()) {
            cubeAxes.setDataBounds(dataBounds());
          }
          if (resetCamera) {
            renderer.value.resetCamera(sceneGuides.extent());
          }
          drawCurrentFrameDetectionLabels();
          renderWindow.render();
        }
      }, 10);

      watch(() => props.calibration, () => viewUtils.rerender());
      watch(showAxesBox, (show) => {
        cubeAxes.setVisibility(show);
        viewUtils.rerender();
      });

      orientationMarkerWidget.enable(
        renderWindowInteractor,
        renderer.value.getActiveCamera(),
        viewUtils.rerender,
      );

      // Initial track drawing
      initializeTrackDrawer();

      const applyManualBounds = function applyManualBounds() {
        const { xrange, yrange, zrange } = cubeAxesBounds.value;
        cubeAxes.setDataBounds([...xrange, ...yrange, ...zrange]);
      };
      // Seed the manual ranges from the axes currently drawn
      const storeCurrentBounds = function storeCurrentBounds() {
        const b = cubeAxes.getDataBounds();
        cubeAxesBounds.value = {
          xrange: [b[0], b[1]],
          yrange: [b[2], b[3]],
          zrange: [b[4], b[5]],
        };
      };

      if (adjustCubeAxesBoundsManually.value) {
        // Keep the ranges the user set before the viewer was last closed
        applyManualBounds();
      } else {
        cubeAxes.setDataBounds(dataBounds());
        storeCurrentBounds();
      }

      watch(cubeAxesBounds, () => {
        if (!adjustCubeAxesBoundsManually.value) return;
        applyManualBounds();
        viewUtils.rerender();
      }, {
        deep: true,
      });

      watch(adjustCubeAxesBoundsManually, (manual) => {
        // Turning manual ranges on starts from the axes shown; turning them
        // off goes back to the automatic ranges straight away.
        if (manual) storeCurrentBounds();
        viewUtils.rerender();
      });

      renderer.value.addActor(cubeAxes);

      vtkContainerResizeObserver = new ResizeObserver((entries: readonly ResizeObserverEntry[]) => {
        const vtkContainerEntry = entries[0];

        const { width, height } = vtkContainerEntry.contentRect;
        if (openglRenderWindow.value) openglRenderWindow.value.setSize(width, height);

        viewportDimensions.value.width = width;
        viewportDimensions.value.height = height;

        labelTextCanvas.setAttribute('width', String(width));
        labelTextCanvas.setAttribute('height', String(height));
        if (viewIsFramed) {
          frameView();
          followSelectedTrack();
        }
        viewUtils.rerender();
      });
      // Observe the renderWindow container so we automatically resize the openglRenderWindow

      vtkContainerResizeObserver.observe(vtkContainer.value!);
      viewUtils.rerender();
    });

    onBeforeUnmount(() => {
      viewUtils.rerender = noOp;
      frameView = noOp;
      vtkContainer.value?.removeEventListener('pointerdown', onPointerDown);
      vtkContainer.value?.removeEventListener('pointerup', onPointerUp);
      vtkContainer.value?.removeEventListener('pointermove', onPointerMove);
      vtkContainer.value?.removeEventListener('wheel', onWheel);
      sceneGuides.clear();
      // Stop observing for resize
      if (vtkContainerResizeObserver) vtkContainerResizeObserver.disconnect();
      orientationMarkerWidget.disable();

      // vtk.js never frees the WebGL context, and a browser only allows a few at once
      const gl = openglRenderWindow.value?.get3DContext({});

      if (renderer.value) renderer.value.delete();
      if (openglRenderWindow.value) openglRenderWindow.value.delete();
      if (renderWindow) renderWindow.delete();

      if (renderWindowInteractor) {
        renderWindowInteractor.unbindEvents();
        renderWindowInteractor.delete();
      }
      (gl as WebGLRenderingContext | null | undefined)
        ?.getExtension('WEBGL_lose_context')?.loseContext();
      openglRenderWindow.value = undefined;
      renderWindow = undefined;
      renderWindowInteractor = undefined;
    });

    return {
      vtkContainer,
      resetView,
      rotateView,
      lockToSelectedTrack,
      toggleLock,
    };
  },
});
</script>

<template>
  <div class="track-viewer">
    <div
      ref="vtkContainer"
      class="vtk-container"
    />
    <v-btn
      class="vtk-button vtk-lock"
      :class="{ 'vtk-lock--on': lockToSelectedTrack }"
      icon
      size="small"
      :color="lockToSelectedTrack ? 'primary' : undefined"
      :title="lockToSelectedTrack
        ? 'Unlock: stop turning around the selected track'
        : 'Lock: turn the view around the selected track'"
      :aria-pressed="lockToSelectedTrack"
      data-testid="track-viewer-lock"
      @click="toggleLock"
    >
      <v-icon>{{ lockToSelectedTrack ? 'mdi-lock' : 'mdi-lock-open-variant-outline' }}</v-icon>
    </v-btn>
    <v-btn
      class="vtk-button vtk-reset"
      icon
      size="small"
      title="Reset view"
      data-testid="track-viewer-reset"
      @click="resetView"
    >
      <v-icon>mdi-image-filter-center-focus</v-icon>
    </v-btn>
    <v-btn
      class="vtk-button vtk-rotate-left"
      icon
      size="small"
      title="Rotate left"
      data-testid="track-viewer-rotate-left"
      @click="rotateView(-1)"
    >
      <v-icon>mdi-rotate-left</v-icon>
    </v-btn>
    <v-btn
      class="vtk-button vtk-rotate-right"
      icon
      size="small"
      title="Rotate right"
      data-testid="track-viewer-rotate-right"
      @click="rotateView(1)"
    >
      <v-icon>mdi-rotate-right</v-icon>
    </v-btn>
  </div>
</template>

<style>
.track-viewer {
  position: relative;
  width: 100%;
  height: 100%;
}

.vtk-container {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.vtk-button {
  position: absolute;
  background: rgba(0, 0, 0, 0.6);
}

.vtk-reset {
  top: 8px;
  right: 8px;
}

.vtk-lock {
  top: 8px;
  right: 52px;
}

/* The primary color shows through instead of the dark button backdrop */
.vtk-button.vtk-lock--on {
  background: rgb(var(--v-theme-primary));
}

.vtk-rotate-left {
  bottom: 8px;
  left: 8px;
}

.vtk-rotate-right {
  bottom: 8px;
  right: 8px;
}
</style>
