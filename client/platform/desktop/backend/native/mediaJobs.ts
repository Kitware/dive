import npath from 'path';
import fs from 'fs-extra';

import {
  Settings, DesktopJob,
  ConversionArgs,
  DesktopJobUpdater,
  FFProbeFrameResults,
  JsonConfig,
} from 'platform/desktop/constants';
import { spawnJob } from 'platform/desktop/backend/native/processManager';

import {
  jobFileEchoMiddleware, spawnResult, createWorkingDirectory, getBinaryPath, finishJob, throwIfJobCancelled,
} from './utils';
// TODO:  Check to Refactor this
import {
  getTranscodedMultiCamType,
} from './multiCamUtils';

const DiveJobManifestName = 'dive_job_manifest.json';
const VideoArgs = [
  '-c:v', 'libx264',
  '-preset', 'slow',
  // https://github.com/Kitware/dive/issues/855
  '-crf', '22',
  // https://askubuntu.com/questions/1315697/could-not-find-tag-for-codec-pcm-s16le-in-stream-1-codec-not-currently-support
  '-c:a', 'aac',
  /**
   * References:
   * https://github.com/Kitware/dive/pull/602 (Anamorphic Video Support)
   * https://video.stackexchange.com/questions/20871/how-do-i-convert-anamorphic-hdv-video-to-normal-h-264-video-with-ffmpeg-how-to
   */
  '-vf', 'scale=round(iw*sar/2)*2:round(ih/2)*2,setsar=1',
];

const ffmpegPath = getBinaryPath('ffmpeg-ffprobe-static/ffmpeg');
const ffprobePath = getBinaryPath('ffmpeg-ffprobe-static/ffprobe');

interface FFProbeResults {
  streams?: [{
    avg_frame_rate?: string;
    r_frame_rate?: string;
    codec_type?: string;
    codec_name?: string;
    sample_aspect_ratio?: string;
    width?: number;
    height?: number;
  }];
  format?: {
    duration?: string;
  };
}

interface CheckMediaResults {
  websafe: boolean;
  originalFpsString: string;
  originalFps: number;
  videoDimensions: { width: number; height: number };
  /** Container duration in seconds; absent for still images. */
  videoDuration?: number;
}

function frameRateStringFromProbeStream(stream: {
  avg_frame_rate?: string;
  r_frame_rate?: string;
}): string {
  const parseable = (s: string | undefined): s is string => {
    if (!s || s === '0/0') return false;
    const parts = s.split('/').map((v) => Number.parseInt(v, 10));
    return (
      parts.length === 2
      && !Number.isNaN(parts[0])
      && !Number.isNaN(parts[1])
      && parts[1] !== 0
    );
  };
  if (parseable(stream.avg_frame_rate)) {
    return stream.avg_frame_rate;
  }
  if (parseable(stream.r_frame_rate)) {
    return stream.r_frame_rate;
  }
  throw Error(
    'FFProbe found no usable frame rate (avg_frame_rate / r_frame_rate)',
  );
}

async function checkFrameMisalignment(file: string): Promise<boolean> {
  const args = [
    '-select_streams',
    'v:0',
    file,
    '-hide_banner',
    '-read_intervals',
    '%+5',
    '-show_entries',
    'frame=best_effort_timestamp_time',
    '-print_format',
    'json',
    '-v',
    'quiet',
  ];
  const result = await spawnResult(ffprobePath, args);
  if (result.error || result.output === null) {
    throw result.error || 'Error using ffprobe';
  }
  const returnText = result.output;
  const ffprobeJSON: FFProbeFrameResults = JSON.parse(returnText);

  if (ffprobeJSON && ffprobeJSON.frames?.length) {
    let previousTimestamp = -1;
    for (let i = 0; i < ffprobeJSON.frames.length; i += 1) {
      const frame = ffprobeJSON.frames[i];
      if (frame.best_effort_timestamp_time) {
        if (previousTimestamp === frame.best_effort_timestamp_time) {
          return true;
        }
        previousTimestamp = frame.best_effort_timestamp_time;
      }
    }
  }
  return false;
}

async function realignVideoAndAudio(file: string, workDir: string): Promise<string> {
  const alignedFile = npath.join(workDir, 'temprealign.mp4');
  const args = [
    '-i', file,
    '-ss', '0',
    '-c:v', 'libx264',
    '-preset', 'slow',
    '-crf', '18',
    '-c:a', 'copy',
    alignedFile,
    '-v', 'quiet',
  ];
  const result = await spawnResult(ffmpegPath, args);
  if (result.error || result.output === null) {
    throw result.error || 'Error using ffmepg';
  }
  return alignedFile;
}

async function checkAndFixFrameAlignment(file: string, workDir: string): Promise<string> {
  if (!await checkFrameMisalignment(file)) {
    return file;
  }
  return realignVideoAndAudio(file, workDir);
}

async function checkMedia(file: string): Promise<CheckMediaResults> {
  const args = [
    '-print_format',
    'json',
    '-v',
    'quiet',
    '-show_format',
    '-show_streams',
    file,
  ];
  const result = await spawnResult(ffprobePath, args);
  if (result.error || result.output === null) {
    throw result.error || 'Error using ffprobe';
  }
  const returnText = result.output;
  const ffprobeJSON: FFProbeResults = JSON.parse(returnText);

  if (ffprobeJSON && ffprobeJSON.streams?.length) {
    const videoStream = ffprobeJSON.streams.filter((el) => el.codec_type === 'video');
    if (videoStream.length === 0) {
      throw Error('FFProbe found no video stream');
    }

    const originalFpsString = frameRateStringFromProbeStream(videoStream[0]);
    const [dividend, divisor] = originalFpsString.split('/').map((v) => Number.parseInt(v, 10));
    const originalFps = dividend / divisor;
    const websafe = videoStream
      .filter((el) => el.codec_name === 'h264')
      .filter((el) => el.sample_aspect_ratio === '1:1');
    const videoDimensions = {
      width: videoStream[0].width || 0,
      height: videoStream[0].height || 0,
    };
    const misAligned = await checkFrameMisalignment(file);
    const duration = Number.parseFloat(ffprobeJSON.format?.duration ?? '');

    return {
      websafe: !!websafe.length && !misAligned,
      originalFps,
      originalFpsString,
      videoDimensions,
      ...(Number.isFinite(duration) ? { videoDuration: duration } : {}),
    };
  }
  throw Error(`FFProbe did not return a valid value for ${file}`);
}

async function convertMedia(
  settings: Settings,
  args: ConversionArgs,
  updater: DesktopJobUpdater,
  onComplete?: (jobKey: string, meta: JsonConfig) => void | Promise<void>,
  onFail?: (jobKey: string, meta: JsonConfig, errorMessage: string) => void | Promise<void>,
  setTranscodingKey = false,
  mediaIndex = 0,
  key = '',
  baseWorkDir = '',
): Promise<DesktopJob> {
  // Image conversion needs to utilize the baseWorkDir, init or vids create their own directory
  const jobWorkDir = baseWorkDir || await createWorkingDirectory(settings, [args.meta], 'conversion');
  const joblog = npath.join(jobWorkDir, 'runlog.txt');
  const ffmpegArgs: string[] = [];

  let multiType = '';
  if (args.meta.type === 'multi' && mediaIndex < args.mediaList.length) {
    multiType = getTranscodedMultiCamType(args.mediaList[mediaIndex][1], args.meta);
  }
  ffmpegArgs.push('-i', args.mediaList[mediaIndex][0]);
  if ((args.meta.type === 'video' || multiType === 'video') && mediaIndex < args.mediaList.length) {
    ffmpegArgs.push(...VideoArgs);
  } else {
    // Image conversions write exactly one frame to a literal filename. Without
    // -update the image2 muxer logs "does not contain an image sequence
    // pattern" for every frame; it still writes the file, so this is noise
    // rather than a failure, but it buries real errors in the job log.
    ffmpegArgs.push('-update', '1', '-frames:v', '1');
  }
  ffmpegArgs.push(args.mediaList[mediaIndex][1]);

  const job = spawnJob(ffmpegPath, ffmpegArgs, { shell: false });
  if (job.pid === undefined) {
    throw new Error('Failed to start conversion process');
  }
  let jobKey = `convert_${job.pid}_${jobWorkDir}`;
  if (key.length) {
    jobKey = key;
  }
  const jobBase: DesktopJob = {
    key: jobKey,
    pid: job.pid,
    command: [ffmpegPath, ...ffmpegArgs].join(' '),
    args,
    title: `converting ${args.meta.name}`,
    jobType: 'conversion',
    workingDir: jobWorkDir,
    datasetIds: [args.meta.id],
    exitCode: job.exitCode,
    startTime: new Date(),
  };
  if (setTranscodingKey) {
    // eslint-disable-next-line no-param-reassign
    args.meta.transcodingJobKey = jobBase.key;
  }
  // A conversion continuing another job shares that job's folder and manifest.
  if (!key) {
    fs.writeFile(npath.join(jobWorkDir, DiveJobManifestName), JSON.stringify(jobBase, null, 2));
  }
  // Emit an initial update immediately so UI reflects "converting" before ffmpeg writes logs.
  updater({
    ...jobBase,
    body: ['Conversion job started'],
  });

  job.stdout.on('data', jobFileEchoMiddleware(jobBase, updater, joblog));
  job.stderr.on('data', jobFileEchoMiddleware(jobBase, updater, joblog));

  finishJob(job, jobBase, updater, joblog, async (code) => {
    if (code !== 0) {
      await onFail?.(jobKey, args.meta, `Transcoding job failed with exit code ${code}`);
      updater({
        ...jobBase,
        body: [''],
        exitCode: code,
        endTime: new Date(),
      });
    } else {
      try {
        if (args.meta.type === 'video' || multiType === 'video') {
          const updatedFile = await checkAndFixFrameAlignment(
            args.mediaList[mediaIndex][1],
            jobWorkDir,
          );
          if (updatedFile !== args.mediaList[mediaIndex][1]) {
            // eslint-disable-next-line no-param-reassign
            args.meta.transcodedMisalign = true;
            //We need to copy over and replace the media File to the properly updated file.
            await fs.move(updatedFile, args.mediaList[mediaIndex][1], { overwrite: true });
          }
        }

        throwIfJobCancelled(jobKey);
        if (mediaIndex === args.mediaList.length - 1) {
          await onComplete?.(jobKey, args.meta);
          updater({
            ...jobBase,
            body: [''],
            exitCode: code,
            endTime: new Date(),
          });
        } else {
          updater({
            ...jobBase,
            body: [`Conversion ${mediaIndex + 1} of ${args.mediaList.length} Complete`],
          });
          await convertMedia(settings, args, updater, onComplete, onFail, setTranscodingKey, mediaIndex + 1, jobKey, jobWorkDir);
        }
      } catch (err) {
        await onFail?.(jobKey, args.meta, `Transcoding failed: ${err instanceof Error ? err.message : String(err)}`);
        throw err;
      }
    }
  });
  return jobBase;
}

export {
  checkMedia,
  convertMedia,
};
