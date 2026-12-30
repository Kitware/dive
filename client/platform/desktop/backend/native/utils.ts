import { ChildProcess, spawn } from 'child_process';
import fs from 'fs-extra';
import moment from 'moment';
import path from 'path';
import os from 'os';

import { observeChild, whenProcessEnds } from 'platform/desktop/backend/native/processManager';
import {
  DesktopJob, DesktopJobUpdater, JsonConfig, Settings, JobsFolderName,
} from 'platform/desktop/constants';
import { assertWindowsPathLength } from 'platform/desktop/pathLength';

const ProgressRedrawIntervalMs = 1_000;
const PartialLineFlushMs = 1_000;
const MaxPartialLineChars = 64 * 1024;

/** What a terminal would show for a line holding carriage-return redraws. */
const lastRedraw = (line: string) => line.split('\r').filter((a) => a).pop() ?? '';

/**
 * Turn output chunks into whole lines. A chunk boundary can fall mid-line, and
 * progress bars redraw one line with carriage returns: each redraw would
 * otherwise be its own entry and push real output out of the line limit.
 * Redraws are passed on at most once per `ProgressRedrawIntervalMs`.
 */
function createLineSplitter(now: () => number = Date.now) {
  let pending = '';
  let lastProgress = Number.NEGATIVE_INFINITY;

  const flush = (): string[] => {
    const line = lastRedraw(pending);
    pending = '';
    return line ? [line] : [];
  };

  const push = (text: string): string[] => {
    const parts = (pending + text).split('\n');
    pending = parts.pop() ?? '';
    const lines = parts.map(lastRedraw).filter((a) => a);
    // A trailing \r may be the first half of a \r\n split across chunks.
    const redrawEnd = pending.lastIndexOf('\r', pending.length - 2);
    if (redrawEnd >= 0) {
      const redraw = lastRedraw(pending.slice(0, redrawEnd));
      pending = pending.slice(redrawEnd + 1);
      if (redraw && now() - lastProgress >= ProgressRedrawIntervalMs) {
        lastProgress = now();
        lines.push(redraw);
      }
    }
    if (pending.length > MaxPartialLineChars) {
      lines.push(...flush());
    }
    return lines;
  };

  return { push, flush };
}

function getBinaryPath(name: string) {
  const platform = process.env.npm_config_platform || os.platform();
  const filename = platform === 'win32' ? `${name}.exe` : name;
  const base = path.basename(filename);
  // Only set when running under Electron.
  const { resourcesPath } = process as { resourcesPath?: string };
  const candidates = [
    ...(resourcesPath
      ? [
        path.join(resourcesPath, 'ffmpeg-ffprobe-static', base),
        path.join(resourcesPath, filename),
      ]
      : []),
    path.resolve(process.cwd(), 'node_modules', filename),
    path.resolve(__dirname, '..', '..', 'node_modules', filename),
    path.resolve(__dirname, '..', 'node_modules', filename),
  ];
  const existing = candidates.find((candidate) => fs.existsSync(candidate));
  return existing || candidates[0];
}

const pendingLogWrites = new Map<string, Promise<void>>();

/**
 * Append to a job log in call order. A failed write (disk full, job folder
 * removed) is reported and does not stop the job.
 */
function appendJobLog(logfile: string, text: string): Promise<void> {
  const previous = pendingLogWrites.get(logfile) ?? Promise.resolve();
  const next = previous
    .then(() => fs.appendFile(logfile, text))
    .catch((err) => console.error(`Could not write job log ${logfile}`, err));
  pendingLogWrites.set(logfile, next);
  next.then(() => {
    if (pendingLogWrites.get(logfile) === next) {
      pendingLogWrites.delete(logfile);
    }
  });
  return next;
}

const cancelledJobKeys = new Set<string>();

function markJobCancelled(key: string) {
  cancelledJobKeys.add(key);
}

/**
 * Stop a job that runs several processes from starting its next step after a
 * cancel. A cancel that lands between two of them has no process to stop.
 */
function throwIfJobCancelled(key: string) {
  if (cancelledJobKeys.has(key)) {
    throw new Error('The job was cancelled.');
  }
}

/** Unfinished output lines of running jobs, reported early by `flushJobOutput`. */
const outputFlushers = new WeakMap<DesktopJob, Set<() => void>>();

/** Report held-back partial lines now, so they precede the job's end. */
function flushJobOutput(jobBase: DesktopJob) {
  outputFlushers.get(jobBase)?.forEach((flush) => flush());
}

/**
 * Run `onEnd` with the exit code once the job process has finished, and make
 * sure the job always reports an end even if `onEnd` throws.
 */
function finishJob(
  child: ChildProcess,
  jobBase: DesktopJob,
  updater: DesktopJobUpdater,
  logfile: string | undefined,
  onEnd: (code: number | null) => Promise<void> | void,
): Promise<void> {
  const fail = async (message: string) => {
    if (logfile) {
      await appendJobLog(logfile, `\n${message}\n`);
    }
    updater({
      ...jobBase, body: [message], exitCode: 1, endTime: new Date(),
    });
  };
  return whenProcessEnds(child)
    .then(async ({ code, error }) => {
      flushJobOutput(jobBase);
      if (error) {
        await fail(`Failed to run the job: ${error.message}`);
        return;
      }
      await onEnd(code);
    })
    .catch((err) => {
      console.error(err);
      return fail(`Job finalization failed: ${err instanceof Error ? err.message : String(err)}`);
    });
}

/**
 * Middleware to echo to stdout and write to file
 */
function jobFileEchoMiddleware(
  jobBase: DesktopJob,
  updater: DesktopJobUpdater,
  logfile?: string,
) {
  const splitter = createLineSplitter();
  let partialLineTimer: ReturnType<typeof setTimeout> | undefined;
  const report = (body: string[]) => {
    if (body.length) {
      updater({ ...jobBase, body });
    }
  };
  const flush = () => {
    clearTimeout(partialLineTimer);
    report(splitter.flush());
  };
  const flushers = outputFlushers.get(jobBase) ?? new Set();
  outputFlushers.set(jobBase, flushers.add(flush));
  return (chunk: Buffer) => {
    const text = chunk.toString('utf-8');
    process.stdout.write(text);
    // No way in windows to display and log stdout at same time without 3rd party tools
    if (logfile) {
      appendJobLog(logfile, text);
    }
    report(splitter.push(text));
    // Show an unterminated line (a prompt, the last line before exit) once output pauses.
    clearTimeout(partialLineTimer);
    partialLineTimer = setTimeout(flush, PartialLineFlushMs);
    partialLineTimer.unref?.();
  };
}

function spawnResult(command: string, args: string[] = []):
Promise<{ output: null | string; exitCode: number | null; error: string}> {
  return new Promise((resolve) => {
    const proc = observeChild(spawn(command, args));
    let output = '';
    let error = '';
    proc.stdout.on('data', (chunk) => {
      output = output.concat(chunk.toString('utf-8'));
    });

    proc.stderr.on('data', (chunk) => {
      error = error.concat(chunk.toString('utf-8'));
    });

    proc.on('exit', (exitCode) => {
      resolve({
        output,
        exitCode,
        error,
      });
    });
    proc.on('error', (err) => {
      resolve({
        output: null,
        exitCode: -1,
        error: err.message,
      });
    });
  });
}

/**
 * Collapse whitespace, dots and separators into underscores so a value is safe
 * (and pleasant) to embed in a job folder name. Applied to every interpolated
 * component: pipeline display names carry spaces ("utility align cameras 3
 * cam"), which made for awkward-to-type, quoting-hostile paths.
 */
// eslint won't recognize \. as valid escape
// eslint-disable-next-line no-useless-escape
const pathSafeSegment = (segment: string) => segment.replace(/[\.\s/]+/g, '_');

/**
 * Create job run working directory
 */
async function createWorkingDirectory(settings: Settings, jsonConfigList: JsonConfig[], pipeline: string) {
  if (jsonConfigList.length === 0) {
    throw new Error('At least 1 jsonConfig item must be provided');
  }
  const jobFolderPath = path.join(settings.dataPath, JobsFolderName);
  const safeDatasetName = pathSafeSegment(jsonConfigList[0].id);
  const safePipeline = pathSafeSegment(pipeline);
  const runFolderName = moment().format(`[${safeDatasetName}_${safePipeline}]_MM-DD-yy_hh-mm-ss.SSS`);
  const runFolderPath = path.join(jobFolderPath, runFolderName);
  // Nested outputs (detector_output.csv, groundtruth_*.csv, runlog.txt) sit
  // under the run folder; check a representative file path before mkdir.
  assertWindowsPathLength(
    path.join(runFolderPath, 'detector_output.csv'),
    'Job working directory',
  );
  if (!fs.existsSync(jobFolderPath)) {
    await fs.mkdir(jobFolderPath);
  }
  await fs.mkdir(runFolderPath);
  return runFolderPath;
}

async function createCustomWorkingDirectory(settings: Settings, prefix: string, pipeline: string) {
  const jobFolderPath = path.join(settings.dataPath, JobsFolderName);
  // Formating prefix if for any reason the prefix is input by the user in the futur
  const safePrefix = pathSafeSegment(prefix);
  const safePipeline = pathSafeSegment(pipeline);
  const runFolderName = moment().format(`[${safePrefix}_${safePipeline}]_MM-DD-yy_hh-mm-ss.SSS`);
  const runFolderPath = path.join(jobFolderPath, runFolderName);
  assertWindowsPathLength(
    path.join(runFolderPath, 'detector_output.csv'),
    'Job working directory',
  );
  if (!fs.existsSync(jobFolderPath)) {
    await fs.mkdir(jobFolderPath);
  }
  await fs.mkdir(runFolderPath);
  return runFolderPath;
}

/* same as os.path.splitext */
function splitExt(input: string): [string, string] {
  const ext = path.extname(input);
  return [path.basename(input, ext), ext];
}

const DiveJobManifestName = 'dive_job_manifest.json';

/** Tells apart two writes of the same file in flight at once. */
let atomicWriteCount = 0;

/**
 * Write a file so that the path either still holds its previous contents or
 * holds the complete new contents, never a partial write. The data goes to a
 * temporary name in the same directory first; a full disk or a crash leaves
 * at most a stray .tmp file, and the live file is untouched. The temporary
 * name ends in .tmp so no *.json discovery picks it up.
 *
 * Pass a function to stream the contents: it gets the temporary path to write.
 */
async function writeFileAtomic(
  absPath: string,
  contents: string | ((tempPath: string) => Promise<void>),
) {
  atomicWriteCount += 1;
  const tempPath = path.join(
    path.dirname(absPath),
    `.${path.basename(absPath)}.${process.pid}.${atomicWriteCount}.tmp`,
  );
  try {
    if (typeof contents === 'string') {
      await fs.writeFile(tempPath, contents);
    } else {
      await contents(tempPath);
    }
    const fd = await fs.open(tempPath, 'r+');
    try {
      // Push the data to the device before the rename makes it the live file,
      // so a power loss right after a save cannot leave an empty file behind.
      // Some network filesystems reject fsync; the write itself still happened.
      await fs.fsync(fd).catch(() => undefined);
    } finally {
      await fs.close(fd);
    }
    await fs.rename(tempPath, absPath);
  } catch (err) {
    await fs.remove(tempPath).catch(() => undefined);
    throw err;
  }
}

/**
 * Write a job's manifest atomically, so job history and resume never read it half-written
 * while the job starts, is cancelled or ends.
 */
function writeJobManifest(workingDir: string, job: DesktopJob): Promise<void> {
  return writeFileAtomic(path.join(workingDir, DiveJobManifestName), JSON.stringify(job, null, 2));
}

/** When a job last wrote its log or manifest: about when it ended, if it recorded no end. */
async function jobLastModified(workingDir: string): Promise<Date> {
  const stats = await Promise.all(['runlog.txt', DiveJobManifestName].map(
    (name) => fs.stat(path.join(workingDir, name)).catch(() => undefined),
  ));
  const times = stats.filter((s) => s !== undefined).map((s) => s.mtime.getTime());
  return new Date(times.length ? Math.max(...times) : 0);
}

async function updateJobManifestOnCancel(workingDir: string): Promise<void> {
  const manifestPath = path.join(workingDir, DiveJobManifestName);
  if (!fs.existsSync(manifestPath)) {
    // Manifest doesn't exist, nothing to update
    return;
  }
  try {
    const manifestContent = await fs.readJson(manifestPath);
    manifestContent.cancelledJob = true;
    manifestContent.exitCode = -1;
    manifestContent.endTime = new Date();
    await writeJobManifest(workingDir, manifestContent);
  } catch (err) {
    console.error(`Failed to update job manifest at ${manifestPath}:`, err);
  }
}

async function appendCancelMessageToLog(workingDir: string): Promise<void> {
  const logPath = path.join(workingDir, 'runlog.txt');
  const cancelMessage = `\n[${moment().format('YYYY-MM-DD HH:mm:ss')}] Job cancelled by user\n`;
  try {
    await fs.appendFile(logPath, cancelMessage);
  } catch (err) {
    console.error(`Failed to append cancellation message to log at ${logPath}:`, err);
  }
}

async function updateJobFilesOnCancel(workingDir: string): Promise<void> {
  await Promise.all([
    updateJobManifestOnCancel(workingDir),
    appendCancelMessageToLog(workingDir),
  ]);
}

/**
 * Build the final training job manifest after process exit. Cancel writes
 * cancelledJob to disk before killing the child; the exit handler must not
 * overwrite that with the raw process code (signal kills often report null).
 */
function buildTrainingExitManifest(
  jobBase: DesktopJob,
  processExitCode: number | null,
  endTime: Date,
  existing: Partial<DesktopJob> | null | undefined,
): DesktopJob {
  if (existing?.cancelledJob) {
    return {
      ...jobBase,
      cancelledJob: true,
      exitCode: existing.exitCode ?? -1,
      endTime: existing.endTime ? new Date(existing.endTime) : endTime,
    };
  }
  return {
    ...jobBase,
    exitCode: processExitCode,
    endTime,
  };
}

export {
  getBinaryPath,
  appendJobLog,
  finishJob,
  flushJobOutput,
  markJobCancelled,
  throwIfJobCancelled,
  jobFileEchoMiddleware,
  createWorkingDirectory,
  createCustomWorkingDirectory,
  spawnResult,
  splitExt,
  updateJobFilesOnCancel,
  buildTrainingExitManifest,
  createLineSplitter,
  DiveJobManifestName,
  jobLastModified,
  writeFileAtomic,
  writeJobManifest,
};
