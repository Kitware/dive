<script lang="ts">
import {
  defineComponent, onBeforeUnmount, PropType, ref, watch,
} from 'vue';
import { ImageEnhancementOutputs } from 'vue-media-annotator/use/useImageEnhancements';
import { StitchedSide, stitchedFrame } from 'vue-media-annotator/stitchedStereo';
import { Flick, SetTimeFunc } from '../../use/useTimeObserver';
import { injectCameraInitializer } from './useMediaController';
import { createNativeFrameRenderer, nativeVideoSourceFrame, nativeVideoMaxFrame } from './nativeVideoFrames';

/**
 * NativeVideoAnnotator renders video frames extracted on-demand via FFmpeg.
 * This allows playback of arbitrary video formats without transcoding,
 * saving disk space at the cost of potentially slower playback performance.
 *
 * The component uses a canvas element to display frames, which are fetched
 * from the backend frame extraction API.
 */
export default defineComponent({
  name: 'NativeVideoAnnotator',
  props: {
    // Path to the original video file (not a URL)
    nativeVideoPath: {
      type: String,
      required: true,
    },
    frameRate: {
      type: Number,
      required: true,
    },
    updateTime: {
      type: Function as PropType<SetTimeFunc>,
      required: true,
    },
    originalFps: {
      type: Number as PropType<number | null>,
      default: null,
    },
    camera: {
      type: String as PropType<string>,
      default: 'singleCam',
    },
    /** Show only this half of each frame (stitched stereo). */
    stitchedSide: {
      type: String as PropType<StitchedSide | null>,
      default: null,
    },
    imageEnhancementOutputs: {
      type: Object as PropType<ImageEnhancementOutputs>,
      default: () => ({
        brightness: { slope: 1, intercept: 0 },
        contrast: { slope: 1, intercept: 0.5 },
        saturation: { values: 1 },
        sharpen: { kernelMatrix: '0 -1 0 -1 5 -1 0 -1 0', divisor: 1 },
      }),
    },
    isDefaultImage: {
      type: Boolean,
      default: true,
    },
  },
  setup(props) {
    const cameraInitializer = injectCameraInitializer();
    const {
      state: data,
      geoViewer,
      cursorHandler,
      imageCursor,
      container,
      initializeViewer,
      mediaController,
    } = cameraInitializer(props.camera, 'video', {
      seek,
      pause,
      play,
      setVolume,
      setSpeed,
    });

    // Canvas for dimension tracking
    const frameCanvas = document.createElement('canvas');

    // Video info loaded from backend
    const videoInfo = ref<{
      fps: number;
      duration: number;
      width: number;
      height: number;
      frameCount: number;
    } | null>(null);

    // Playback state
    const isPlaying = ref(false);
    let playbackInterval: number | null = null;
    let playbackPending = false;

    // Frame loading
    const frameCache = new Map<number, HTMLImageElement>();
    // Loads already requested (seek or prefetch) are shared, not re-requested.
    interface PendingLoad {
      promise: Promise<HTMLImageElement>;
      cancel(): void;
    }
    const pendingFrames = new Map<number, PendingLoad>();

    /** A load abandoned because a newer seek made it irrelevant. */
    class FrameLoadCanceled extends Error {}

    const MAX_CACHE_SIZE = 50;
    // While playing, request this many frames ahead. The backend decodes in
    // batches and a new batch costs ~200ms to start, so looking well ahead
    // starts the next batch before playback reaches it.
    const PLAYBACK_LOOKAHEAD = 12;
    // While paused, frames on each side of the current one to keep ready.
    const PREFETCH_RANGE = 3;

    // API base URL (fetched from IPC)
    let baseApiUrl = '';

    /**
     * Get the API base URL from the backend server.
     * The renderer is context-isolated, so IPC goes through the preload bridge.
     */
    async function getApiBaseUrl(): Promise<string> {
      if (baseApiUrl) return baseApiUrl;
      if (!window.diveDesktop) {
        throw new Error('NativeVideoAnnotator requires the desktop app');
      }
      const addr = await window.diveDesktop.invoke<{ address: string; port: number }>('server-info');
      const host = addr.address.includes(':') && !addr.address.startsWith('[')
        ? `[${addr.address}]` : addr.address;
      baseApiUrl = `http://${host}:${addr.port}/api`;
      return baseApiUrl;
    }

    /**
     * Load video info from the backend
     */
    async function loadVideoInfo() {
      try {
        const apiUrl = await getApiBaseUrl();
        const response = await fetch(
          `${apiUrl}/video-info?path=${encodeURIComponent(props.nativeVideoPath)}`,
        );
        if (!response.ok) {
          throw new Error(`Failed to load video info: ${response.statusText}`);
        }
        videoInfo.value = await response.json();
      } catch (err) {
        console.error('Failed to load video info:', err);
        throw err;
      }
    }

    /**
     * Get the URL for a specific frame
     */
    function getFrameUrl(frameNumber: number): string {
      const fps = videoInfo.value?.fps || props.originalFps || props.frameRate;
      const sourceFrame = nativeVideoSourceFrame(frameNumber, props.frameRate, fps);
      return `${baseApiUrl}/frame?path=${encodeURIComponent(props.nativeVideoPath)}&frame=${sourceFrame}&fps=${fps}`;
    }

    /**
     * Load a frame image and optionally cache it
     */
    function loadFrame(frameNumber: number): Promise<HTMLImageElement> {
      // Check cache first
      const cached = frameCache.get(frameNumber);
      if (cached) {
        return Promise.resolve(cached);
      }
      const pending = pendingFrames.get(frameNumber);
      if (pending) {
        return pending.promise;
      }

      let canceled = false;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = getFrameUrl(frameNumber);
      // decode() resolves once the image is loaded *and* decoded (off the main
      // thread), so drawing a large frame later doesn't stall playback.
      const request = img.decode().then(() => {
        // Add to cache
        if (frameCache.size >= MAX_CACHE_SIZE) {
          // Remove oldest entry
          const firstKey = frameCache.keys().next().value;
          if (firstKey !== undefined) {
            frameCache.delete(firstKey);
          }
        }
        frameCache.set(frameNumber, img);
        return img;
      }, () => {
        if (canceled) throw new FrameLoadCanceled(`Canceled frame ${frameNumber}`);
        throw new Error(`Failed to load frame ${frameNumber}`);
      }).finally(() => {
        if (pendingFrames.get(frameNumber)?.promise === request) {
          pendingFrames.delete(frameNumber);
        }
      });
      pendingFrames.set(frameNumber, {
        promise: request,
        cancel: () => {
          canceled = true;
          // Clearing src aborts the HTTP request, freeing one of the browser's
          // few connections to the backend for frames that still matter.
          img.src = '';
          pendingFrames.delete(frameNumber);
        },
      });
      return request;
    }

    /** Abandon loads outside the window around `frame` (e.g. positions scrubbed past). */
    function cancelLoadsAwayFrom(frame: number) {
      Array.from(pendingFrames.entries()).forEach(([pendingFrame, { cancel }]) => {
        if (pendingFrame < frame - PREFETCH_RANGE || pendingFrame > frame + PLAYBACK_LOOKAHEAD) {
          cancel();
        }
      });
    }

    /**
     * Render a frame to the quad feature
     */
    const frameRenderer = createNativeFrameRenderer(loadFrame, (img) => {
      if (frameCanvas.width !== img.width || frameCanvas.height !== img.height) {
        frameCanvas.width = img.width;
        frameCanvas.height = img.height;
      }
      if (quadFeature) {
        const frame = stitchedFrame(props.stitchedSide, img.width, img.height);
        quadFeature.data([{
          ul: { x: 0, y: 0 },
          lr: { x: frame.width, y: frame.height },
          image: img,
          ...(frame.crop ? { crop: frame.crop } : {}),
        }]).draw();
      }
    });

    /** 'drawn', 'stale' (a newer request superseded it), or 'failed'. */
    type RenderResult = 'drawn' | 'stale' | 'failed';

    async function renderFrame(frameNumber: number): Promise<RenderResult> {
      try {
        return await frameRenderer.render(frameNumber) ? 'drawn' : 'stale';
      } catch (err) {
        if (err instanceof FrameLoadCanceled) return 'stale';
        console.error(`Failed to render frame ${frameNumber}:`, err);
        return 'failed';
      }
    }

    /**
     * Prefetch frames around the current frame for smoother navigation,
     * or ahead of it during playback.
     */
    function prefetchFrames(centerFrame: number, range: number = PREFETCH_RANGE) {
      const first = isPlaying.value ? 1 : -range;
      const last = isPlaying.value ? PLAYBACK_LOOKAHEAD : range;
      for (let i = first; i <= last; i += 1) {
        const frame = centerFrame + i;
        if (frame >= 0 && frame <= data.maxFrame && !frameCache.has(frame)) {
          // Load in background, don't await
          loadFrame(frame).catch(() => {});
        }
      }
    }

    /**
     * Seek to a specific frame
     */
    async function seek(frame: number): Promise<RenderResult> {
      const requestedFrame = Math.round(frame);
      if (requestedFrame < 0 || requestedFrame > data.maxFrame) {
        return 'failed';
      }

      cancelLoadsAwayFrom(requestedFrame);
      // Keep the annotations and displayed image on the same frame while loading.
      const result = await renderFrame(requestedFrame);
      if (result !== 'drawn') return result;
      data.frame = requestedFrame;
      data.currentTime = requestedFrame / props.frameRate;
      data.flick = Math.round(data.currentTime * Flick);
      data.syncedFrame = requestedFrame;

      prefetchFrames(requestedFrame);

      props.updateTime(data);
      return result;
    }

    /**
     * Pause playback
     */
    function pause() {
      frameRenderer.invalidate();
      isPlaying.value = false;
      if (playbackInterval !== null) {
        clearInterval(playbackInterval);
        playbackInterval = null;
      }
      data.playing = false;
      props.updateTime(data);
    }

    /**
     * Start playback at the annotation frame rate. If a frame isn't ready in
     * time, that tick is skipped rather than queued, so playback slows down
     * instead of falling behind.
     */
    async function play() {
      if (isPlaying.value) return;

      isPlaying.value = true;
      data.playing = true;
      props.updateTime(data);

      const targetInterval = 1000 / props.frameRate;
      prefetchFrames(data.frame);

      playbackInterval = window.setInterval(async () => {
        if (!isPlaying.value || playbackPending) return;

        const nextFrame = data.frame + 1;
        if (nextFrame > data.maxFrame) {
          pause();
          return;
        }

        playbackPending = true;
        try {
          // A frame that can't be decoded (e.g. past the real end of the file)
          // would otherwise be retried every tick forever; stop instead.
          if (await seek(nextFrame) === 'failed') {
            console.warn(`Native playback stopped: frame ${nextFrame} could not be loaded`);
            pause();
          }
        } finally {
          playbackPending = false;
        }
      }, targetInterval);
    }

    function setVolume(level: number) {
      // No audio support for native video playback
      data.volume = level;
    }

    function setSpeed(level: number) {
      // Speed control not implemented for native playback
      data.speed = level;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let quadFeatureLayer = undefined as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let quadFeature = undefined as any;

    watch(
      () => props.isDefaultImage,
      (newVal) => {
        if (quadFeatureLayer !== undefined) {
          if (newVal) {
            quadFeatureLayer.node().css('filter', '');
          } else {
            quadFeatureLayer.node().css('filter', 'url(#imageEhancements)');
          }
        }
      },
      { deep: true },
    );

    /**
     * Initialize the viewer once video info is loaded
     */
    async function initialize() {
      await getApiBaseUrl();
      await loadVideoInfo();

      if (!videoInfo.value) {
        throw new Error('Failed to load video info');
      }

      const { width, height, frameCount } = videoInfo.value;

      // Set canvas size
      frameCanvas.width = width;
      frameCanvas.height = height;

      // Calculate max frame
      const fps = videoInfo.value.fps || props.originalFps || props.frameRate;
      data.maxFrame = nativeVideoMaxFrame(frameCount, props.frameRate, fps);
      data.duration = frameCount / fps;

      // Initialize geojs viewer
      const frame = stitchedFrame(props.stitchedSide, width, height);
      initializeViewer(frame.width, frame.height);

      // Create quad feature layer for rendering frames
      quadFeatureLayer = geoViewer.value.createLayer('feature', {
        features: ['quad'],
        autoshareRenderer: false,
        renderer: 'canvas',
      });

      quadFeature = quadFeatureLayer.createFeature('quad');
      quadFeature
        .data([
          {
            ul: { x: 0, y: 0 },
            lr: { x: frame.width, y: frame.height },
            image: frameCanvas,
            ...(frame.crop ? { crop: frame.crop } : {}),
          },
        ])
        .draw();

      // Load and render first frame
      await seek(0);

      if (!props.isDefaultImage) {
        quadFeatureLayer.node().css('filter', 'url(#imageEhancements)');
      }

      data.ready = true;
      data.volume = 0;
      data.speed = 1;
    }

    // Initialize on mount
    initialize().catch((err) => {
      console.error('Failed to initialize NativeVideoAnnotator:', err);
    });

    onBeforeUnmount(() => {
      pause();
      frameRenderer.dispose();
      frameCache.clear();
      Array.from(pendingFrames.values()).forEach(({ cancel }) => cancel());
    });

    return {
      data,
      imageCursorRef: imageCursor,
      containerRef: container,
      cursorHandler,
      mediaController,
    };
  },
});
</script>

<template>
  <div class="video-annotator native-video-annotator" :style="{ cursor: data.cursor }">
    <svg width="0" height="0" style="position: absolute; top: -1px; left: -1px">
      <defs>
        <filter id="imageEhancements">
          <feComponentTransfer id="feBrightness">
            <feFuncR
              type="linear"
              :slope="imageEnhancementOutputs.brightness.slope"
              :intercept="imageEnhancementOutputs.brightness.intercept"
            />
            <feFuncG
              type="linear"
              :slope="imageEnhancementOutputs.brightness.slope"
              :intercept="imageEnhancementOutputs.brightness.intercept"
            />
            <feFuncB
              type="linear"
              :slope="imageEnhancementOutputs.brightness.slope"
              :intercept="imageEnhancementOutputs.brightness.intercept"
            />
          </feComponentTransfer>
          <!-- Contrast -->
          <feComponentTransfer id="feContrast">
            <feFuncR
              type="linear"
              :slope="imageEnhancementOutputs.contrast.slope"
              :intercept="imageEnhancementOutputs.contrast.intercept"
            />
            <feFuncG
              type="linear"
              :slope="imageEnhancementOutputs.contrast.slope"
              :intercept="imageEnhancementOutputs.contrast.intercept"
            />
            <feFuncB
              type="linear"
              :slope="imageEnhancementOutputs.contrast.slope"
              :intercept="imageEnhancementOutputs.contrast.intercept"
            />
          </feComponentTransfer>
          <!-- Saturation -->
          <feColorMatrix
            id="feSaturate"
            type="saturate"
            :values="imageEnhancementOutputs.saturation.values.toString()"
          />
          <!-- Sharpening -->
          <feConvolveMatrix
            id="feSharpen"
            order="3"
            :divisor="imageEnhancementOutputs.sharpen.divisor"
            :kernelMatrix="imageEnhancementOutputs.sharpen.kernelMatrix"
            edgeMode="duplicate"
          />
          <feComposite in2="SourceGraphic" operator="in" />
        </filter>
      </defs>
    </svg>
    <div ref="imageCursorRef" class="imageCursor">
      <v-icon> {{ data.imageCursor }} </v-icon>
    </div>
    <div
      ref="containerRef"
      class="playback-container"
      @mousemove="cursorHandler.handleMouseMove"
      @mouseleave="cursorHandler.handleMouseLeave"
      @mouseover="cursorHandler.handleMouseEnter"
    />
    <slot name="control" />
    <slot v-if="data.ready" />
  </div>
</template>

<style lang="scss" scoped>
@import "./annotator.scss";

.native-video-annotator {
  // Indicator that this is using native playback
  &::after {
    content: "Native";
    position: absolute;
    top: 4px;
    right: 4px;
    background: rgba(0, 0, 0, 0.6);
    color: #4caf50;
    padding: 2px 6px;
    border-radius: 3px;
    font-size: 10px;
    font-weight: bold;
    z-index: 100;
    pointer-events: none;
  }
}
</style>
