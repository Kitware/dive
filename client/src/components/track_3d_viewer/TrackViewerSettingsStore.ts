import { ref, Ref } from 'vue';

export default class TrackViewerSettingsStore {
  cameraParallelProjection: Ref<boolean>;

  onlyShowSelectedTrack: Ref<boolean>;

  detectionGlyphSize: Ref<number>;

  cubeAxesBounds: Ref<{
    xrange: [number, number];
    yrange: [number, number];
    zrange: [number, number];
  }>;

  adjustCubeAxesBoundsManually: Ref<boolean>;

  /** The vtk axes box; the floor grid and its axes are drawn either way. */
  showAxesBox: Ref<boolean>;

  /** Turn the view around the selected track's current detection. */
  lockToSelectedTrack: Ref<boolean>;

  constructor() {
    this.cameraParallelProjection = ref(false);
    this.onlyShowSelectedTrack = ref(false);
    // Radius as a percentage of the scene's extent, so it suits any units
    this.detectionGlyphSize = ref(2);

    this.cubeAxesBounds = ref({
      xrange: [-1, 1],
      yrange: [-1, 1],
      zrange: [-1, 1],
    });
    this.adjustCubeAxesBoundsManually = ref(false);
    this.showAxesBox = ref(false);
    this.lockToSelectedTrack = ref(false);
  }
}
