/**
 * Frame extraction service for native video playback.
 * Extracts frames on-demand using FFmpeg without requiring
 * full video transcoding.
 */
import { spawn } from 'child_process';
import { getBinaryPath, spawnResult } from './utils';

const ffmpegPath = getBinaryPath('ffmpeg-ffprobe-static/ffmpeg');
const ffprobePath = getBinaryPath('ffmpeg-ffprobe-static/ffprobe');

// LRU cache for extracted frames
interface CachedFrame {
  data: Buffer;
  timestamp: number;
}

interface FrameCache {
  frames: Map<number, CachedFrame>;
  maxSize: number;
}

const frameCaches: Map<string, FrameCache> = new Map();
// Max frames per video: room for a few decode batches (~320KB each at 1080p).
const MAX_CACHE_SIZE = 150;
const CACHE_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes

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

/**
 * Get or create a frame cache for a video
 */
function getFrameCache(videoPath: string): FrameCache {
  let cache = frameCaches.get(videoPath);
  if (!cache) {
    cache = {
      frames: new Map(),
      maxSize: MAX_CACHE_SIZE,
    };
    frameCaches.set(videoPath, cache);
  }
  return cache;
}

/**
 * Evict old entries from the cache
 */
function evictOldEntries(cache: FrameCache) {
  const now = Date.now();
  const entries = Array.from(cache.frames.entries());

  // Remove expired entries
  entries.forEach(([frame, cached]) => {
    if (now - cached.timestamp > CACHE_EXPIRY_MS) {
      cache.frames.delete(frame);
    }
  });

  // If still over capacity, remove oldest entries
  if (cache.frames.size > cache.maxSize) {
    const sortedEntries = entries
      .filter(([frame]) => cache.frames.has(frame))
      .sort((a, b) => a[1].timestamp - b[1].timestamp);

    const toRemove = sortedEntries.slice(0, cache.frames.size - cache.maxSize);
    toRemove.forEach(([frame]) => cache.frames.delete(frame));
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
  cache: FrameCache,
): Promise<void> {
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
      evictOldEntries(cache);
      settle(err);
      resolve();
    };
    const split = createJpegSplitter((image) => {
      if (produced >= count) return;
      const timestamp = timestamps[produced];
      produced += 1;
      cache.frames.set(timestamp, { data: image, timestamp: Date.now() });
      const key = frameKey(videoPath, timestamp);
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
  const cache = getFrameCache(videoPath);

  // Check cache first
  // A file can be opened in datasets with different annotation rates.
  const timestamp = frameNumber / fps;
  const cached = cache.frames.get(timestamp);
  if (cached) {
    cached.timestamp = Date.now(); // Update access time
    return cached.data;
  }

  const pending = pendingFrames.get(frameKey(videoPath, timestamp));
  if (pending) return pending.promise;

  // Decode forward from here, stopping before frames already cached or on the way.
  let count = 1;
  while (count < BATCH_SIZE) {
    const next = (frameNumber + count) / fps;
    if (cache.frames.has(next) || pendingFrames.has(frameKey(videoPath, next))) break;
    count += 1;
  }
  runFrameBatch(videoPath, frameNumber, count, fps, cache);
  return pendingFrames.get(frameKey(videoPath, timestamp))!.promise;
}

/**
 * Process frames in batches with limited concurrency
 */
async function processBatches(
  batches: number[][],
  videoPath: string,
  fps: number,
): Promise<void> {
  if (batches.length === 0) return;
  const [batch, ...remaining] = batches;
  await Promise.all(batch.map((frame) => extractFrame(videoPath, frame, fps).catch(() => null)));
  await processBatches(remaining, videoPath, fps);
}

/**
 * Pre-extract multiple frames around a given frame (for smoother playback)
 */
async function prefetchFrames(
  videoPath: string,
  centerFrame: number,
  fps: number,
  range: number = 5,
): Promise<void> {
  const cache = getFrameCache(videoPath);
  const framesToFetch: number[] = [];

  // Determine which frames to prefetch (not already cached)
  for (let i = -range; i <= range; i += 1) {
    const frame = centerFrame + i;
    if (frame >= 0 && !cache.frames.has(frame / fps)) {
      framesToFetch.push(frame);
    }
  }

  // Fetch in parallel (limited concurrency)
  const concurrency = 3;
  const batches: number[][] = [];
  for (let i = 0; i < framesToFetch.length; i += concurrency) {
    batches.push(framesToFetch.slice(i, i + concurrency));
  }
  await processBatches(batches, videoPath, fps);
}

/**
 * Clear the frame cache for a specific video
 */
function clearCache(videoPath?: string) {
  if (videoPath) {
    frameCaches.delete(videoPath);
  } else {
    frameCaches.clear();
  }
}

/**
 * Get cache statistics
 */
function getCacheStats(videoPath: string): { cachedFrames: number; maxSize: number } {
  const cache = frameCaches.get(videoPath);
  return {
    cachedFrames: cache?.frames.size || 0,
    maxSize: MAX_CACHE_SIZE,
  };
}

export {
  FrameNotFoundError,
  extractFrame,
  prefetchFrames,
  getVideoInfo,
  clearCache,
  getCacheStats,
};
export type { VideoInfo };
