/**
 * Interactive Service Manager for Desktop
 *
 * Manages ONE persistent Python subprocess (viame.core.interactive_service) that
 * hosts both interactive segmentation (point/SAM, text query, stereo point
 * segmentation) and interactive stereo (enable, transfer, measure, dense
 * disparity). Merging them into a single process lets stereo point-segmentation
 * reuse the same stereo backend that interactive-stereo mode loads, instead of
 * loading the stereo model twice.
 *
 * The process is spawned lazily on first use of either feature, and each
 * feature's models load lazily on first relevant request (segmentation on the
 * first predict, stereo on the first enable), so nothing heavy loads
 * unnecessarily. Separate, unmodified VIAME config files drive each feature.
 */

import fs from 'fs-extra';
import type {
  SegmentationPolygon, TextQueryResponse, VlmAskRequest, VlmAskResponse, VlmDetectRequest,
} from 'dive-common/apispec';
import OS from 'os';
import { spawn, ChildProcess } from 'child_process';
import npath from 'path';
import readline from 'readline';
import { EventEmitter } from 'events';
import { Settings } from 'platform/desktop/constants';
import { DEFAULT_STEREO_MATCH_METHOD } from 'dive-common/use/stereo/stereoMatcher';
import type { StereoMatchMethod } from 'dive-common/use/stereo/stereoMatcher';
import { close as closeProcess, observeChild, processTreeOptions } from './processManager';
import { resolveStereoConfig, resolveStereoConfigWithFallback } from './stereoConfig';
import linux from './linux';
import win32 from './windows';
import {
  SegmentationStereoSegmentRequest,
  SegmentationStereoSegmentResponse,
  SegmentationPredictRequest,
  SegmentationPredictResponse,
  SegmentationPolygonKeypointsResponse,
} from './segmentation';
import {
  StereoCalibration,
  StereoSetFrameRequest,
  StereoSetFrameResponse,
  StereoTransferLineRequest,
  StereoTransferLineResponse,
  StereoMeasureLineRequest,
  StereoMeasureLineResponse,
  StereoAggregateLengthsRequest,
  StereoAggregateLengthsResponse,
  StereoTransferPointsRequest,
  StereoTransferPointsResponse,
  StereoStatusResponse,
  StereoMeasurement,
} from './stereo';

/** Error headline shown to users when the interactive service fails to load. */
export const INTERACTIVE_LOAD_ERROR_MESSAGE = 'Unable to load the interactive service.';

function getCurrentPlatform() {
  return OS.platform() === 'win32' ? win32 : linux;
}

interface InteractiveLoadErrorContext {
  reason: string;
  viamePath?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  stderrLines?: string[];
  cause?: string;
}

export function formatInteractiveLoadError(context: InteractiveLoadErrorContext): string {
  const parts: string[] = [INTERACTIVE_LOAD_ERROR_MESSAGE, context.reason];
  if (context.cause) {
    parts.push(`Cause: ${context.cause}`);
  }
  if (context.exitCode != null || context.signal) {
    const details: string[] = [];
    if (context.exitCode != null) details.push(`exit code ${context.exitCode}`);
    if (context.signal) details.push(`signal ${context.signal}`);
    parts.push(`Process ended (${details.join(', ')}).`);
  }
  if (context.viamePath) {
    parts.push(`VIAME path: ${context.viamePath}`);
  }
  const stderr = context.stderrLines?.filter((line) => line.trim()).slice(-8);
  if (stderr?.length) {
    parts.push('Recent service output:');
    parts.push(...stderr.map((line) => `  ${line}`));
  }
  parts.push('Verify VIAME is installed and the path is set correctly in Settings.');
  return parts.join('\n');
}

function formatStereoEnableError(
  error: string,
  options: { calibrationFile?: string; viamePath?: string },
): string {
  const parts = [error];
  if (options.calibrationFile) {
    parts.push(`Calibration file: ${options.calibrationFile}`);
  }
  if (options.viamePath) {
    parts.push(`VIAME path: ${options.viamePath}`);
  }
  return parts.join('\n');
}

/** Loose shape of a JSON response line from the Python service. */
interface ServiceResponse {
  id: string;
  success?: boolean;
  error?: string;
  type?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

interface PendingRequest {
  resolve: (response: ServiceResponse) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

/**
 * Add-on provided pipeline configs. Which of them exist decides the models
 * the service loads: the point segmenter (SAM2, else SAM3, else the core
 * fallback) and whether a text-query model is available.
 */
const INTERACTIVE_MODEL_CONFIGS = [
  'interactive_segmenter_sam2.conf',
  'interactive_segmenter_sam3.conf',
  'interactive_sam3_segmenter.conf',
];

/**
 * Identifies an installation's add-on provided interactive configs. The
 * modification time is included because updating a pack rewrites its configs
 * under the same names.
 */
export function installedInteractiveModels(viamePath: string): string {
  const pipelines = npath.join(viamePath, 'configs', 'pipelines');
  const configs = INTERACTIVE_MODEL_CONFIGS
    .map((name) => ({ name, path: npath.join(pipelines, name) }))
    .filter((config) => fs.existsSync(config.path))
    .map((config) => `${config.name}@${fs.statSync(config.path).mtimeMs}`);
  return [npath.resolve(viamePath), ...configs].join('\n');
}

export class InteractiveServiceManager extends EventEmitter {
  private process: ChildProcess | null = null;

  private readline: readline.Interface | null = null;

  private pendingRequests: Map<string, PendingRequest> = new Map();

  private isStarting = false;

  private startPromise: Promise<void> | null = null;

  /** In-flight shutdown, so requests wait for it instead of using the dying process. */
  private shutdownPromise: Promise<void> | null = null;

  /** installedInteractiveModels() as of the running process's launch. */
  private launchedModels: string | null = null;

  private requestCounter = 0;

  /** Whether interactive stereo has been enabled in the running process. */
  private stereoEnabled = false;

  /** Whether the segmentation backend + model have been initialized (warmed). */
  private segInitialized = false;

  // Generous timeout: the first request of each feature lazily loads its model.
  private readonly requestTimeoutMs = 300000;

  /** Is the shared process running? */
  isReady(): boolean {
    return this.process !== null && this.process.exitCode === null && !this.shutdownPromise;
  }

  /** Is interactive stereo currently enabled? */
  isEnabled(): boolean {
    return this.stereoEnabled && this.isReady();
  }

  /** Has the segmentation backend/model been initialized (warmed up)? */
  isSegmentationReady(): boolean {
    return this.segInitialized && this.isReady();
  }

  private generateRequestId(): string {
    this.requestCounter += 1;
    return `req_${Date.now()}_${this.requestCounter}`;
  }

  /**
   * Ensure the shared Python process is running. Idempotent and de-duplicates
   * concurrent callers. Spawning loads plugins (the slow, feature-agnostic step)
   * but no models; models load lazily on first relevant request.
   */
  async ensureStarted(settings: Settings): Promise<void> {
    if (this.isReady()) {
      return;
    }
    if (this.isStarting && this.startPromise) {
      await this.startPromise;
      return;
    }
    this.isStarting = true;
    this.startPromise = this.doStart(settings);
    try {
      await this.startPromise;
    } finally {
      this.isStarting = false;
    }
  }

  private async doStart(settings: Settings): Promise<void> {
    // Clean up any defunct process first, or wait out one that is stopping.
    await this.shutdown();

    const platform = getCurrentPlatform();
    const isValid = await platform.validateViamePath(settings);
    if (isValid !== true) {
      throw new Error(formatInteractiveLoadError({
        reason: isValid,
        viamePath: settings.viamePath,
      }));
    }

    return new Promise((resolve, reject) => {
      const viameConstants = platform.getViameConstants(settings);
      const pythonExe = platform.getViamePythonExe(settings);
      const pipelines = npath.join(settings.viamePath, 'configs', 'pipelines');
      // SAM2 does the point segmentation when it is installed, else SAM3; the
      // default config is whichever add-on was installed last, and a VIAME
      // install rewrites it with the core placeholder. SAM3 may be there only
      // for text queries, found through the text-query sibling config.
      const segConfig = ['interactive_segmenter_sam2.conf', 'interactive_segmenter_sam3.conf']
        .map((name) => npath.join(pipelines, name))
        .find((candidate) => fs.existsSync(candidate))
        ?? npath.join(pipelines, 'interactive_segmenter_default.conf');
      const stereoConfig = npath.join(pipelines, 'interactive_stereo_default.conf');
      this.launchedModels = installedInteractiveModels(settings.viamePath);

      // -s: ignore the per-user site-packages dir so a stray package in
      // ~/.local (e.g. a conflicting "coverage" that breaks numba import and
      // prevents ocv_watershed from registering) can't shadow VIAME's. We can't
      // use -I/-E here: those also discard PYTHONPATH, which setup_viame.sh uses
      // to expose the viame module in from-source/system-python builds. The
      // process cwd is forced to viamePath (below), which has no shadowing
      // modules, so the cwd entry on sys.path is harmless.
      const pyCommand = [
        `"${pythonExe}" -s -m viame.core.interactive_service`,
        `--segmentation-config "${segConfig}"`,
        `--stereo-config "${stereoConfig}"`,
      ].join(' ');

      // stdout carries the service's JSON-lines protocol, so keep the setup
      // script off it: setup_viame.bat has no `@echo off`, and cmd would echo
      // every one of its SET/REM lines into the response stream.
      const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const command = `${viameConstants.setupScriptAbs} >${nullDevice} && ${pyCommand}`;

      // eslint-disable-next-line no-console
      console.log('[Interactive] Starting interactive service...');
      // eslint-disable-next-line no-console
      console.log(`[Interactive] Command: ${command}`);

      const stderrLines: string[] = [];
      const maxStderrLines = 20;

      const child = observeChild(spawn(command, processTreeOptions({
        shell: viameConstants.shell,
        cwd: settings.viamePath,
        stdio: ['pipe', 'pipe', 'pipe'],
      })));
      this.process = child;

      if (child.stdout) {
        this.readline = readline.createInterface({
          input: child.stdout,
          crlfDelay: Infinity,
        });
        this.readline.on('line', (line) => this.handleResponse(line));
      }

      let startupTimeout: NodeJS.Timeout | null = null;
      // Per launch, unlike isStarting: a late event from this process must not
      // fail the start of the one that replaced it.
      let startupSettled = false;

      if (child.stderr) {
        child.stderr.on('data', (data: Buffer) => {
          const message = data.toString().trim();
          if (message) {
            // eslint-disable-next-line no-console
            console.log(`[Interactive] ${message}`);
            stderrLines.push(message);
            if (stderrLines.length > maxStderrLines) {
              stderrLines.shift();
            }
            // Ready once plugins are loaded and the stdin loop is live (before
            // any model loads — those happen lazily on first request).
            if (message.includes('Service started, waiting for requests')) {
              if (startupTimeout) {
                clearTimeout(startupTimeout);
                startupTimeout = null;
              }
              startupSettled = true;
              resolve();
            }
          }
        });
      }

      const rejectStartup = (context: InteractiveLoadErrorContext) => {
        if (startupSettled) {
          return;
        }
        startupSettled = true;
        if (startupTimeout) {
          clearTimeout(startupTimeout);
          startupTimeout = null;
        }
        this.shutdown().finally(() => reject(new Error(formatInteractiveLoadError({
          ...context,
          viamePath: context.viamePath ?? settings.viamePath,
          stderrLines: context.stderrLines ?? stderrLines,
        }))));
      };

      child.on('exit', (code, signal) => {
        // eslint-disable-next-line no-console
        console.log(`[Interactive] Process exited with code ${code}, signal ${signal}`);
        this.cleanup(child);
        rejectStartup({
          reason: 'The service process exited before it became ready.',
          exitCode: code,
          signal,
        });
      });

      child.on('error', (err) => {
        console.error('[Interactive] Process error:', err);
        this.cleanup(child);
        rejectStartup({
          reason: 'Failed to start the service process.',
          cause: err.message,
        });
      });

      // Startup covers plugin loading only (~tens of seconds), not models.
      startupTimeout = setTimeout(() => {
        rejectStartup({
          reason: 'The service did not become ready within 5 minutes.',
        });
      }, 300000);
    });
  }

  /** Route an incoming JSON line to its pending request, or emit async events. */
  private handleResponse(line: string): void {
    const text = line.trim();
    if (!text) {
      return;
    }
    // Anything that is not a JSON object is stray output (a library printing
    // to stdout, say) rather than a malformed response: log it as plain text.
    if (!text.startsWith('{')) {
      // eslint-disable-next-line no-console
      console.log(`[Interactive] ${text}`);
      return;
    }
    let response: ServiceResponse;
    try {
      response = JSON.parse(text) as ServiceResponse;
    } catch (err) {
      console.error('[Interactive] Failed to parse response:', line, err);
      return;
    }
    const pending = this.pendingRequests.get(response.id);
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingRequests.delete(response.id);
      pending.resolve(response);
    } else if (response.type === 'disparity_ready') {
      this.emit('disparity_ready', response);
    } else if (response.type === 'disparity_error') {
      this.emit('disparity_error', response);
    } else {
      console.warn(`[Interactive] Received response for unknown request: ${response.id}`);
    }
  }

  /** Write a command to the process and resolve with the matching response. */
  private sendRequest(payload: Record<string, unknown>, timeoutLabel: string): Promise<ServiceResponse> {
    if (!this.isReady() || !this.process?.stdin) {
      return Promise.reject(new Error('Interactive service is not running'));
    }
    const id = this.generateRequestId();
    const fullRequest = { ...payload, id };
    return new Promise<ServiceResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`${timeoutLabel} request timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timeout });

      const requestLine = `${JSON.stringify(fullRequest)}\n`;
      this.process!.stdin!.write(requestLine, (err) => {
        if (err) {
          clearTimeout(timeout);
          this.pendingRequests.delete(id);
          reject(err);
        }
      });
    });
  }

  // ----------------------------------------------------- segmentation API

  /**
   * Start the shared process and initialize + warm up the segmentation models.
   * Called when the user enters point-segmentation mode, so SAM loads on mode
   * entry rather than on the first click. Idempotent.
   */
  async initialize(settings: Settings): Promise<void> {
    await this.ensureStarted(settings);
    if (!this.segInitialized) {
      const response = await this.sendRequest({ command: 'init_segmentation' }, 'Segmentation init');
      if (!response.success) {
        throw new Error(response.error || 'Failed to initialize segmentation');
      }
      this.segInitialized = true;
    }
  }

  /** Head/tail of a polygon, derived as VIAME's keypoint pipelines derive them. */
  async polygonKeypoints(polygon: [number, number][], polygons?: SegmentationPolygon[]): Promise<SegmentationPolygonKeypointsResponse> {
    const response = await this.sendRequest({
      command: 'polygon_keypoints',
      ...(polygons && (polygons.length > 1 || polygons[0]?.holes.length)
        ? { polygons } : { polygon }),
    }, 'Polygon keypoints');
    return response as unknown as SegmentationPolygonKeypointsResponse;
  }

  async predict(request: SegmentationPredictRequest): Promise<SegmentationPredictResponse> {
    if (!request.imagePath) {
      throw new Error('imagePath is required for segmentation prediction');
    }
    const response = await this.sendRequest({
      command: 'predict',
      image_path: request.imagePath,
      points: request.points,
      point_labels: request.pointLabels,
      mask_input: request.maskInput,
      multimask_output: request.multimaskOutput ?? false,
      frame_time: request.frameTime,
      line: request.line,
      box: request.box,
    }, 'Segmentation predict');
    return response as unknown as SegmentationPredictResponse;
  }

  async stereoSegment(
    request: SegmentationStereoSegmentRequest,
  ): Promise<SegmentationStereoSegmentResponse> {
    const r = await this.sendRequest({
      command: 'stereo_segment',
      polygon: request.polygon,
      polygons: request.polygons,
      source_camera: request.sourceCamera,
      points: request.points,
      point_labels: request.pointLabels,
      source_image_path: request.sourceImagePath,
      other_image_path: request.otherImagePath,
      calibration_file: request.calibrationFile,
      frame_time: request.frameTime,
    }, 'Segmentation stereo_segment');
    return {
      id: r.id,
      success: r.success ?? false,
      error: r.error,
      polygon: r.polygon,
      polygons: r.polygons as SegmentationPolygon[] | undefined,
      bounds: r.bounds,
      score: r.score,
      seedPoints: r.seed_points as [number, number][] | undefined,
      seedLabels: r.seed_labels as number[] | undefined,
      generateLine: r.generate_line as boolean | undefined,
      lineSource: r.line_source as [[number, number], [number, number]] | undefined,
      lineOther: r.line_other as [[number, number], [number, number]] | undefined,
      measurement: r.measurement as StereoMeasurement | undefined,
    };
  }

  async setImage(imagePath: string): Promise<void> {
    await this.sendRequest({ command: 'set_image', image_path: imagePath }, 'set_image');
  }

  async clearImage(): Promise<void> {
    if (!this.isReady()) {
      return;
    }
    await this.sendRequest({ command: 'clear_image' }, 'clear_image');
  }

  /**
   * Release segmentation resources without killing the shared process.
   * Stereo may still be enabled in the same backend.
   */
  async shutdownSegmentation(): Promise<{ success: boolean }> {
    if (!this.isReady()) {
      this.segInitialized = false;
      return { success: true };
    }
    try {
      await this.clearImage();
    } catch {
      // Best-effort teardown; still mark segmentation as not ready.
    }
    this.segInitialized = false;
    return { success: true };
  }

  async textQuery(request: {
    imagePath: string;
    text: string;
    boxThreshold?: number;
    maxDetections?: number;
    boxes?: [number, number, number, number][];
    points?: [number, number][];
    pointLabels?: number[];
    frameTime?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }): Promise<any> {
    return this.sendRequest({
      command: 'text_query',
      image_path: request.imagePath,
      text: request.text,
      box_threshold: request.boxThreshold ?? 0.3,
      max_detections: request.maxDetections ?? 10,
      boxes: request.boxes,
      points: request.points,
      point_labels: request.pointLabels,
      frame_time: request.frameTime,
    }, 'Text query');
  }

  async vlmDetect(request: VlmDetectRequest): Promise<TextQueryResponse> {
    const response = await this.sendRequest({
      command: 'vlm_detect',
      model: request.model,
      think: request.think,
      image_path: request.imagePath,
      frame_time: request.frameTime,
      text: request.text,
      max_detections: request.maxDetections,
    }, 'VLM detect');
    return response as unknown as TextQueryResponse;
  }

  async vlmAsk(request: VlmAskRequest): Promise<VlmAskResponse> {
    const response = await this.sendRequest({
      command: 'vlm_ask',
      model: request.model,
      think: request.think,
      question: request.question,
      images: request.images.map((image) => ({
        image_path: image.imagePath,
        frame_time: image.frameTime,
        box: image.box,
      })),
      history: request.history,
    }, 'VLM ask');
    return {
      success: response.success ?? false,
      error: response.error,
      answer: response.answer,
    };
  }

  async refineDetections(request: {
    imagePath: string;
    detections: {
      box: [number, number, number, number];
      polygon?: [number, number][];
      score: number;
      label: string;
    }[];
    points?: [number, number][];
    pointLabels?: number[];
    refineMasks?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  }): Promise<any> {
    return this.sendRequest({
      command: 'refine',
      image_path: request.imagePath,
      detections: request.detections,
      points: request.points,
      point_labels: request.pointLabels,
      refine_masks: request.refineMasks ?? true,
    }, 'Refine');
  }

  // ----------------------------------------------------------- stereo API

  async enable(
    settings: Settings,
    calibration?: StereoCalibration,
    calibrationFile?: string,
    matchMethod: StereoMatchMethod = DEFAULT_STEREO_MATCH_METHOD,
    allowFallback = false,
  ): Promise<{
    success: boolean;
    error?: string;
    launchFailed?: boolean;
    matchMethod?: StereoMatchMethod;
    fellBack?: boolean;
  }> {
    const resolved = allowFallback
      ? resolveStereoConfigWithFallback(settings.viamePath, matchMethod)
      : (() => {
        const strict = resolveStereoConfig(settings.viamePath, matchMethod);
        return strict.error !== undefined
          ? { error: strict.error }
          : { config: strict.config, method: matchMethod, fellBack: false as const };
      })();
    if ('error' in resolved) {
      return { success: false, error: resolved.error };
    }
    try {
      await this.ensureStarted(settings);
    } catch (err) {
      // The service process couldn't even start (missing interpreter, import
      // failure, etc.). This is an infrastructure error, distinct from a benign
      // per-dataset enable failure (e.g. missing calibration), so flag it so the
      // caller always surfaces it rather than degrading silently.
      return {
        success: false,
        launchFailed: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
    try {
      const response = await this.sendRequest({
        command: 'enable',
        config: resolved.config,
        calibration,
        calibration_file: calibrationFile,
      }, 'Stereo enable');
      if (response.success) {
        this.stereoEnabled = true;
        return {
          success: true,
          matchMethod: resolved.method,
          fellBack: resolved.fellBack,
        };
      }
      return {
        success: false,
        error: formatStereoEnableError(
          response.error || 'Failed to enable stereo service',
          { calibrationFile, viamePath: settings.viamePath },
        ),
      };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Disable interactive stereo. Unlike the old standalone manager this does NOT
   * kill the process (segmentation may still be in use); it just tells the
   * backend to disable and marks stereo disabled.
   */
  async disable(): Promise<{ success: boolean }> {
    if (!this.stereoEnabled || !this.isReady()) {
      this.stereoEnabled = false;
      return { success: true };
    }
    try {
      await this.sendRequest({ command: 'disable' }, 'Stereo disable');
    } catch {
      // ignore — disabling is best-effort
    }
    this.stereoEnabled = false;
    return { success: true };
  }

  async setCalibration(calibration: StereoCalibration): Promise<void> {
    await this.sendRequest({ command: 'set_calibration', calibration }, 'set_calibration');
  }

  async setFrame(request: StereoSetFrameRequest): Promise<StereoSetFrameResponse> {
    if (!this.isEnabled()) {
      return {
        id: '', success: false, error: 'Stereo service is not enabled', disparityReady: false,
      };
    }
    const r = await this.sendRequest({
      command: 'set_frame',
      left_image_path: request.leftImagePath,
      right_image_path: request.rightImagePath,
      frame_time: request.frameTime,
    }, 'set_frame');
    return {
      id: r.id,
      success: r.success ?? false,
      error: r.error,
      disparityReady: r.disparity_ready || false,
      message: r.message,
    };
  }

  async getStatus(): Promise<StereoStatusResponse> {
    if (!this.isReady()) {
      return {
        id: '', success: true, enabled: false, disparityReady: false, hasCalibration: false,
      };
    }
    const r = await this.sendRequest({ command: 'get_status' }, 'get_status');
    return {
      id: r.id,
      success: r.success ?? false,
      enabled: r.enabled || false,
      disparityReady: r.disparity_ready || false,
      computing: r.computing,
      currentLeftPath: r.current_left_path,
      currentRightPath: r.current_right_path,
      hasCalibration: r.has_calibration || false,
    };
  }

  async transferLine(request: StereoTransferLineRequest): Promise<StereoTransferLineResponse> {
    if (!this.isEnabled()) {
      return { id: '', success: false, error: 'Stereo service is not enabled' };
    }
    const r = await this.sendRequest({ command: 'transfer_line', line: request.line }, 'transfer_line');
    return {
      id: r.id,
      success: r.success ?? false,
      error: r.error,
      transferredLine: r.transferred_line,
      originalLine: r.original_line,
      length: r.length,
      measurement: r.measurement,
      depthInfo: r.depth_info ? {
        depthPoint1: r.depth_info.depth_point1,
        depthPoint2: r.depth_info.depth_point2,
        disparityPoint1: r.depth_info.disparity_point1,
        disparityPoint2: r.depth_info.disparity_point2,
      } : undefined,
    };
  }

  async transferPoints(request: StereoTransferPointsRequest): Promise<StereoTransferPointsResponse> {
    if (!this.isEnabled()) {
      return { id: '', success: false, error: 'Stereo service is not enabled' };
    }
    const r = await this.sendRequest({
      command: 'transfer_points',
      points: request.points,
      source_camera: request.sourceCamera,
      strict: request.strict,
      left_image_path: request.leftImagePath,
      right_image_path: request.rightImagePath,
      frame_time: request.frameTime,
    }, 'transfer_points');
    return {
      id: r.id,
      success: r.success ?? false,
      error: r.error,
      transferredPoints: r.transferred_points,
      originalPoints: r.original_points,
      disparityValues: r.disparity_values,
      validMatches: r.valid_matches,
    };
  }

  async measureLine(request: StereoMeasureLineRequest): Promise<StereoMeasureLineResponse> {
    if (!this.isEnabled()) {
      return { id: '', success: false, error: 'Stereo service is not enabled' };
    }
    const r = await this.sendRequest({
      command: 'measure_line',
      left_line: request.leftLine,
      right_line: request.rightLine,
      left_image_path: request.leftImagePath,
      right_image_path: request.rightImagePath,
      frame_time: request.frameTime,
    }, 'measure_line');
    return {
      id: r.id,
      success: r.success ?? false,
      error: r.error,
      warning: r.warning,
      length: r.length,
      measurement: r.measurement,
    };
  }

  async aggregateLengths(request: StereoAggregateLengthsRequest): Promise<StereoAggregateLengthsResponse> {
    if (!this.isEnabled()) {
      return { id: '', success: false, error: 'Stereo service is not enabled' };
    }
    const r = await this.sendRequest({
      command: 'aggregate_lengths',
      lengths: request.lengths,
      method: request.method || 'average',
    }, 'aggregate_lengths');
    return {
      id: r.id, success: r.success ?? false, error: r.error, avgLength: r.avg_length,
    };
  }

  // ------------------------------------------------------------ lifecycle

  /** Forget the loaded models, telling listeners if interactive stereo was on. */
  private markModelsUnloaded(): void {
    const stereoWasEnabled = this.stereoEnabled;
    this.stereoEnabled = false;
    this.segInitialized = false;
    if (stereoWasEnabled) {
      this.emit('stereo_stopped');
    }
  }

  /** Drop the state of `child`, unless another process has already replaced it. */
  private cleanup(child: ChildProcess): void {
    if (this.process !== child) {
      return;
    }
    this.pendingRequests.forEach((pending) => {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Interactive service terminated'));
    });
    this.pendingRequests.clear();

    if (this.readline) {
      this.readline.close();
      this.readline = null;
    }

    this.process = null;
    this.markModelsUnloaded();
    this.emit('shutdown');
  }

  /**
   * Stop the service when the SAM add-ons installed in the configured VIAME no
   * longer match the ones it was launched with. The configs are chosen at
   * launch, so a process started on the core fallback would otherwise keep
   * using it after a SAM add-on is installed. It is not restarted here: the
   * next segmentation request starts it again on the new configs, and
   * 'stereo_stopped' tells the viewer that stereo has to be enabled again.
   */
  async reloadIfModelsChanged(settings: Settings): Promise<boolean> {
    if (this.isStarting && this.startPromise) {
      await this.startPromise.catch(() => { /* A failed start leaves nothing to reload. */ });
    }
    if (!this.process || this.launchedModels === null) {
      return false;
    }
    if (installedInteractiveModels(settings.viamePath) === this.launchedModels) {
      return false;
    }
    // eslint-disable-next-line no-console
    console.log('[Interactive] Installed add-ons changed; the service will reload on next use.');
    await this.shutdown();
    return true;
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      await this.shutdownPromise;
      return;
    }
    const child = this.process;
    if (!child) {
      return;
    }
    // eslint-disable-next-line no-console
    console.log('[Interactive] Shutting down interactive service...');
    this.shutdownPromise = new Promise<void>((resolve) => {
      const timeoutId = setTimeout(() => {
        // eslint-disable-next-line no-console
        console.log('[Interactive] Force killing interactive service...');
        closeProcess(child);
        this.cleanup(child);
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timeoutId);
        this.cleanup(child);
        resolve();
      });
      if (child.stdin?.writable) {
        child.stdin.write(`${JSON.stringify({ id: this.generateRequestId(), command: 'shutdown' })}\n`);
      }
    });
    this.markModelsUnloaded();
    try {
      await this.shutdownPromise;
    } finally {
      this.shutdownPromise = null;
    }
  }
}

// Singleton instance shared by all IPC handlers.
let serviceManager: InteractiveServiceManager | null = null;

export function getInteractiveServiceManager(): InteractiveServiceManager {
  if (!serviceManager) {
    serviceManager = new InteractiveServiceManager();
  }
  return serviceManager;
}

/** Stop a running service whose models were superseded by an add-on install. */
export async function reloadInteractiveServiceIfModelsChanged(settings: Settings): Promise<boolean> {
  return serviceManager ? serviceManager.reloadIfModelsChanged(settings) : false;
}

export async function shutdownInteractiveService(): Promise<void> {
  if (serviceManager) {
    await serviceManager.shutdown();
    serviceManager = null;
  }
}
