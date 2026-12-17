/**
 * Frame extraction service for native video playback.
 * Extracts frames on-demand using FFmpeg without requiring
 * full video transcoding.
 */
import { spawn } from 'child_process';
import { getBinaryPath, spawnResult } from './utils';

const ffmpegPath = getBinaryPath('ffmpeg-ffprobe-static/ffmpeg');
const ffprobePath = getBinaryPath('ffmpeg-ffprobe-static/ffprobe');

/**
 * Decoded frames are cached by decode batch, shared across all videos, within
 * one memory budget. When it is exceeded, the least recently used batches are
 * dropped whole, so frames from videos no longer being viewed age out as
 * other frames are decoded.
 */
interface CachedBatch {
  videoPath: string;
  keys: string[];
}

// ~800 frames of 1080p JPEG at the quality used below.
const DEFAULT_CACHE_BYTES = 256 * 1024 * 1024;
let cacheBudgetBytes = DEFAULT_CACHE_BYTES;
const cachedFrames: Map<string, { data: Buffer; batch: CachedBatch }> = new Map();
// A Set iterates in insertion order; re-inserting a batch marks it most recent.
const cachedBatches: Set<CachedBatch> = new Set();
let cachedBytes = 0;

interface VideoInfo {
  fps: number;
  duration: number;
  width: number;
  height: number;
  frameCount: number;
}

/**
 * Get video information using ffprobe
 */
async function getVideoInfo(videoPath: string): Promise<VideoInfo> {
  const args = [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    videoPath,
  ];

  const result = await spawnResult(ffprobePath, args);
  if (result.error || result.output === null) {
    throw new Error(`Failed to probe video: ${result.error || 'Unknown error'}`);
  }

  const info = JSON.parse(result.output);
  const videoStream = info.streams?.find((s: { codec_type: string }) => s.codec_type === 'video');

  if (!videoStream) {
    throw new Error('No video stream found');
  }

  // Parse frame rate (e.g., "30000/1001" or "30/1")
  const fpsStr = videoStream.avg_frame_rate || videoStream.r_frame_rate || '30/1';
  const [num, den] = fpsStr.split('/').map(Number);
  const fps = den ? num / den : num;

  const duration = parseFloat(info.format?.duration || videoStream.duration || '0');
  // Prefer the container's frame count; duration * fps often overshoots the
  // last real frame, which would make the viewer ask for frames that don't exist.
  const nbFrames = parseInt(videoStream.nb_frames, 10);
  const frameCount = nbFrames > 0 ? nbFrames : Math.floor(duration * fps);

  return {
    fps,
    duration,
    width: videoStream.width || 0,
    height: videoStream.height || 0,
    frameCount,
  };
}

function touchBatch(batch: CachedBatch) {
  cachedBatches.delete(batch);
  cachedBatches.add(batch);
}

function dropBatch(batch: CachedBatch) {
  // Emptying keys lets a batch that is still decoding start over cleanly.
  batch.keys.splice(0).forEach((key) => {
    cachedBytes -= cachedFrames.get(key)?.data.length ?? 0;
    cachedFrames.delete(key);
  });
  cachedBatches.delete(batch);
}

function cacheFrame(batch: CachedBatch, key: string, data: Buffer) {
  if (cachedFrames.has(key)) return;
  cachedFrames.set(key, { data, batch });
  batch.keys.push(key);
  cachedBytes += data.length;
  touchBatch(batch);
  // Evict least recently used batches, never the one being filled.
  // eslint-disable-next-line no-restricted-syntax
  for (const oldest of cachedBatches) {
    if (cachedBytes <= cacheBudgetBytes) break;
    if (oldest !== batch) dropBatch(oldest);
  }
}

/** Raised when ffmpeg succeeds but the timestamp is past the last decodable frame. */
class FrameNotFoundError extends Error {}

/**
 * Starting ffmpeg and opening the file costs far more than decoding a frame
 * (~150ms vs a few ms at 1080p), so a cache miss decodes this many consecutive
 * frames in one process and caches them all.
 */
const BATCH_SIZE = 48;

/** Name of the error a caller gets after aborting its request. */
const CANCELED = 'FrameRequestCanceled';

function canceledError() {
  const err = new Error('Frame request canceled');
  err.name = CANCELED;
  return err;
}

interface PendingFrame {
  promise: Promise<Buffer>;
  resolve: (data: Buffer) => void;
  reject: (err: Error) => void;
  /** Callers still waiting for this frame (aborted requests are subtracted). */
  waiters: number;
}

// Frames a queued or running batch will produce; requests for them wait on it.
const pendingFrames: Map<string, PendingFrame> = new Map();

function frameKey(videoPath: string, timestamp: number) {
  return `${videoPath}\0${timestamp}`;
}

function createPendingFrame(): PendingFrame {
  let resolve!: (data: Buffer) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<Buffer>((res, rej) => { resolve = res; reject = rej; });
  // Batches decode frames nobody may ask for; don't let their rejection go unhandled.
  promise.catch(() => undefined);
  return {
    promise, resolve, reject, waiters: 0,
  };
}

interface DecodeBatch {
  keys: string[];
  start: () => void;
  stop: () => void;
  /** Reject every frame not produced yet. */
  settle: (err: Error) => void;
}

// Each batch is a separate ffmpeg process; cap how many run at once so a
// burst of seeks/prefetches cannot saturate the CPU.
const MAX_CONCURRENT_EXTRACTIONS = 4;
const queuedBatches: DecodeBatch[] = [];
const runningBatches: Set<DecodeBatch> = new Set();

function hasWaiters(batch: DecodeBatch) {
  return batch.keys.some((key) => (pendingFrames.get(key)?.waiters ?? 0) > 0);
}

/**
 * Start queued batches, newest first: when scrubbing, the viewer only shows
 * the latest position, so it shouldn't wait behind positions passed on the
 * way. Batches whose requests were all abandoned are skipped, and running
 * ones nobody waits on are stopped while newer work is waiting for a slot.
 */
function schedule() {
  if (runningBatches.size >= MAX_CONCURRENT_EXTRACTIONS && queuedBatches.some(hasWaiters)) {
    runningBatches.forEach((batch) => {
      if (!hasWaiters(batch)) batch.stop();
    });
  }
  while (runningBatches.size < MAX_CONCURRENT_EXTRACTIONS && queuedBatches.length) {
    const next = queuedBatches.pop() as DecodeBatch;
    if (hasWaiters(next)) {
      next.start();
    } else {
      next.settle(canceledError());
    }
  }
}

/**
 * Splits a stream of concatenated baseline JPEGs (ffmpeg image2pipe/mjpeg)
 * into whole images. Marker segments are skipped by their length; inside the
 * entropy-coded scan, 0xFF is always followed by 0x00 (stuffing) or a restart
 * marker, so the first other marker there is the image's EOI.
 */
function createJpegSplitter(onImage: (image: Buffer) => void) {
  let buffer = Buffer.alloc(0);
  let pos = 0; // parse position in buffer for the current image
  let inScan = false;

  function reset() {
    buffer = buffer.subarray(pos);
    pos = 0;
    inScan = false;
  }

  return (chunk: Buffer) => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    for (;;) {
      if (pos === 0) {
        if (buffer.length < 2) return;
        if (buffer[0] !== 0xFF || buffer[1] !== 0xD8) {
          throw new Error('Unexpected data in frame stream');
        }
        pos = 2;
      }
      if (!inScan) {
        // Walk marker segments until the start of scan.
        if (pos + 4 > buffer.length) return;
        if (buffer[pos] !== 0xFF) throw new Error('Malformed JPEG in frame stream');
        const marker = buffer[pos + 1];
        const length = buffer.readUInt16BE(pos + 2);
        if (pos + 2 + length > buffer.length) return;
        pos += 2 + length;
        if (marker === 0xDA) inScan = true;
      } else {
        let end = -1;
        while (pos + 1 < buffer.length) {
          if (buffer[pos] === 0xFF) {
            const next = buffer[pos + 1];
            if (next === 0xD9) {
              end = pos + 2;
              break;
            }
            // Stuffed byte, restart marker, or fill byte: still inside the scan.
            pos += (next === 0xFF) ? 1 : 2;
          } else {
            pos += 1;
          }
        }
        if (end < 0) return;
        onImage(Buffer.from(buffer.subarray(0, end)));
        pos = end;
        reset();
      }
    }
  };
}

/**
 * Queue `count` consecutive frames starting at `startFrame` for decoding in
 * one ffmpeg run. Every frame is cached as it arrives and handed to anyone
 * waiting on it.
 */
function queueFrameBatch(
  videoPath: string,
  startFrame: number,
  count: number,
  fps: number,
) {
  const cacheEntry: CachedBatch = { videoPath, keys: [] };
  const timestamps = Array.from({ length: count }, (_, k) => (startFrame + k) / fps);
  const keys = timestamps.map((timestamp) => frameKey(videoPath, timestamp));
  keys.forEach((key) => pendingFrames.set(key, createPendingFrame()));

  // -ss BEFORE -i seeks to the nearest keyframe and then decodes forward to the
  // exact timestamp (ffmpeg's default accurate_seek), so it stays frame-accurate
  // while only decoding from that keyframe. Passthrough keeps one output image
  // per decoded frame, so the k-th image is source frame startFrame + k.
  const args = [
    '-nostdin',
    '-ss', timestamps[0].toFixed(6),
    '-i', videoPath,
    '-an', '-sn',
    '-fps_mode', 'passthrough',
    '-frames:v', String(count),
    '-f', 'image2pipe',
    '-vcodec', 'mjpeg',
    '-q:v', '2',
    '-',
  ];

  let produced = 0;
  let stopProcess: () => void = () => undefined;

  const batch: DecodeBatch = {
    keys,
    settle(err: Error) {
      keys.slice(produced).forEach((key) => {
        pendingFrames.get(key)?.reject(err);
        pendingFrames.delete(key);
      });
    },
    stop() {
      stopProcess();
    },
    start() {
      runningBatches.add(batch);
      const ffmpeg = spawn(ffmpegPath, args);
      let failed: Error | null = null;
      let finished = false;
      stopProcess = () => {
        if (!failed) failed = canceledError();
        ffmpeg.kill();
      };
      const finish = (err: Error) => {
        if (finished) return;
        finished = true;
        runningBatches.delete(batch);
        batch.settle(err);
        schedule();
      };
      const split = createJpegSplitter((image) => {
        if (produced >= count) return;
        const key = keys[produced];
        produced += 1;
        cacheFrame(cacheEntry, key, image);
        pendingFrames.get(key)?.resolve(image);
        pendingFrames.delete(key);
      });

      ffmpeg.stdout.on('data', (chunk: Buffer) => {
        if (failed) return;
        try {
          split(chunk);
        } catch (err) {
          failed = err as Error;
          ffmpeg.kill();
        }
      });

      ffmpeg.stderr.on('data', () => {
        // Ignore stderr output (progress info)
      });

      ffmpeg.on('close', (code) => {
        if (failed) {
          finish(failed);
        } else if (code === 0) {
          // ffmpeg stops early, without error, when it runs past the last frame.
          finish(new FrameNotFoundError(`No frame at ${timestamps[produced]?.toFixed(6)}s in ${videoPath}`));
        } else {
          finish(new Error(`FFmpeg exited with code ${code}`));
        }
      });

      // e.g. the binary is missing; 'close' is not guaranteed to follow.
      ffmpeg.on('error', (err) => {
        finish(err);
      });
    },
  };
  queuedBatches.push(batch);
}

/** Wait for a pending frame, counting this caller as a waiter until it aborts. */
function waitForFrame(pending: PendingFrame, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) return Promise.reject(canceledError());
  // eslint-disable-next-line no-param-reassign
  pending.waiters += 1;
  if (!signal) return pending.promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      // eslint-disable-next-line no-param-reassign
      pending.waiters -= 1;
      reject(canceledError());
      schedule();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    pending.promise.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort);
    });
  });
}

/**
 * Extract a single frame from a video at the specified frame number
 * Returns the frame as a JPEG buffer
 */
async function extractFrame(
  videoPath: string,
  frameNumber: number,
  fps: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  // Keyed by time, not frame number: a file can be opened in datasets with
  // different annotation rates.
  const timestamp = frameNumber / fps;
  const key = frameKey(videoPath, timestamp);
  const cached = cachedFrames.get(key);
  if (cached) {
    touchBatch(cached.batch);
    return cached.data;
  }

  if (!pendingFrames.has(key)) {
    // Decode forward from here, stopping before frames already cached or on the way.
    let count = 1;
    while (count < BATCH_SIZE) {
      const next = frameKey(videoPath, (frameNumber + count) / fps);
      if (cachedFrames.has(next) || pendingFrames.has(next)) break;
      count += 1;
    }
    queueFrameBatch(videoPath, frameNumber, count, fps);
  }
  // Count this caller before scheduling, so its batch isn't skipped as abandoned.
  const frame = waitForFrame(pendingFrames.get(key) as PendingFrame, signal);
  schedule();
  return frame;
}

function isCanceled(err: unknown) {
  return err instanceof Error && err.name === CANCELED;
}

/**
 * Drop cached frames for one video, or for all videos.
 */
function clearCache(videoPath?: string) {
  Array.from(cachedBatches)
    .filter((batch) => videoPath === undefined || batch.videoPath === videoPath)
    .forEach(dropBatch);
}

/** Change the cache's memory budget (for tests); resets to the default without an argument. */
function setCacheBudget(bytes = DEFAULT_CACHE_BYTES) {
  cacheBudgetBytes = bytes;
}

export {
  FrameNotFoundError,
  isCanceled,
  setCacheBudget,
  extractFrame,
  getVideoInfo,
  clearCache,
};
export type { VideoInfo };
