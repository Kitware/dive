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

// Each batch is a separate ffmpeg process; cap how many run at once so a
// burst of seeks/prefetches cannot saturate the CPU.
const MAX_CONCURRENT_EXTRACTIONS = 4;
let activeExtractions = 0;
const extractionQueue: (() => void)[] = [];

async function withExtractionSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeExtractions >= MAX_CONCURRENT_EXTRACTIONS) {
    await new Promise<void>((resolve) => { extractionQueue.push(resolve); });
  }
  activeExtractions += 1;
  try {
    return await task();
  } finally {
    activeExtractions -= 1;
    extractionQueue.shift()?.();
  }
}

/**
 * Starting ffmpeg and opening the file costs far more than decoding a frame
 * (~150ms vs a few ms at 1080p), so a cache miss decodes this many consecutive
 * frames in one process and caches them all.
 */
const BATCH_SIZE = 48;

interface PendingFrame {
  promise: Promise<Buffer>;
  resolve: (data: Buffer) => void;
  reject: (err: Error) => void;
}

// Frames a running batch will produce; requests for them wait on the batch.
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
  return { promise, resolve, reject };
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
 * Decode `count` consecutive frames starting at `startFrame` in one ffmpeg run.
 * Every frame is cached as it arrives and handed to anyone waiting on it.
 */
function runFrameBatch(
  videoPath: string,
  startFrame: number,
  count: number,
  fps: number,
): Promise<void> {
  const batch: CachedBatch = { videoPath, keys: [] };
  const timestamps = Array.from({ length: count }, (_, k) => (startFrame + k) / fps);
  timestamps.forEach((timestamp) => {
    pendingFrames.set(frameKey(videoPath, timestamp), createPendingFrame());
  });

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
  const settle = (err: Error) => {
    timestamps.slice(produced).forEach((timestamp) => {
      const key = frameKey(videoPath, timestamp);
      pendingFrames.get(key)?.reject(err);
      pendingFrames.delete(key);
    });
  };

  return withExtractionSlot(() => new Promise<void>((resolve) => {
    const ffmpeg = spawn(ffmpegPath, args);
    let failed: Error | null = null;
    let finished = false;
    const finish = (err: Error) => {
      if (finished) return;
      finished = true;
      settle(err);
      resolve();
    };
    const split = createJpegSplitter((image) => {
      if (produced >= count) return;
      const timestamp = timestamps[produced];
      produced += 1;
      const key = frameKey(videoPath, timestamp);
      cacheFrame(batch, key, image);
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
  }));
}

/**
 * Extract a single frame from a video at the specified frame number
 * Returns the frame as a JPEG buffer
 */
async function extractFrame(
  videoPath: string,
  frameNumber: number,
  fps: number,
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

  const pending = pendingFrames.get(key);
  if (pending) return pending.promise;

  // Decode forward from here, stopping before frames already cached or on the way.
  let count = 1;
  while (count < BATCH_SIZE) {
    const next = frameKey(videoPath, (frameNumber + count) / fps);
    if (cachedFrames.has(next) || pendingFrames.has(next)) break;
    count += 1;
  }
  runFrameBatch(videoPath, frameNumber, count, fps);
  return pendingFrames.get(key)!.promise;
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
  setCacheBudget,
  extractFrame,
  getVideoInfo,
  clearCache,
};
export type { VideoInfo };
