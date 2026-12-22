/**
 * Main-process record of this session's jobs.
 *
 * The renderer's job history and queues live in memory, so a window reload
 * loses them while the job processes keep running. The renderer restores from
 * here, which keeps running jobs visible and the GPU queue occupied.
 */
import type { WebContents } from 'electron';
import fs from 'fs-extra';
import npath from 'path';

import {
  DesktopJob, DesktopJobUpdate, DesktopJobUpdater, JobLogLineLimit, JobRecord,
} from 'platform/desktop/constants';
import {
  buildTrainingExitManifest, DiveJobManifestName, markJobCancelled, writeJobManifest,
} from './native/utils';

/** Job types that already write their own final manifest. */
const SelfFinalizingJobTypes = ['training', 'scoring'];

const records = new Map<string, JobRecord>();
const manifestWrites = new Map<string, Promise<void>>();

function recordJobUpdate(update: DesktopJobUpdate) {
  const { body, ...job } = update;
  const existing = records.get(update.key);
  if (!existing) {
    records.set(update.key, {
      job,
      logs: (body || []).slice(-JobLogLineLimit),
      totalLogLength: (body || []).length,
    });
    return;
  }
  if (existing.job.cancelledJob) {
    return;
  }
  // Later updates repeat the job's start state, so an end already recorded stays.
  existing.job = {
    ...existing.job,
    ...job,
    // A pipeline may launch an output conversion under its original queue key.
    jobType: existing.job.jobType,
    args: existing.job.args,
    exitCode: job.exitCode ?? existing.job.exitCode,
    endTime: job.endTime ?? existing.job.endTime,
  };
  if (body) {
    existing.logs.push(...body);
    existing.logs.splice(0, existing.logs.length - JobLogLineLimit);
    existing.totalLogLength += body.length;
  }
}

/**
 * Record a cancel, and return the pid of the process the job is running now.
 * The caller's copy can be out of date when a job runs several in turn.
 */
function recordJobCancel(job: DesktopJob): number {
  markJobCancelled(job.key);
  const existing = records.get(job.key);
  if (existing) {
    existing.job = {
      ...existing.job, cancelledJob: true, exitCode: -1, endTime: new Date(),
    };
  }
  return existing?.job.pid ?? job.pid;
}

function listJobRecords(): JobRecord[] {
  return Array.from(records.values());
}

/** Record the end of a job in its manifest, keeping a cancel written earlier. */
function finalizeManifest(update: DesktopJobUpdate): Promise<void> {
  const manifestPath = npath.join(update.workingDir, DiveJobManifestName);
  const write = (manifestWrites.get(manifestPath) ?? Promise.resolve())
    .then(async () => {
      const existing = await fs.readJson(manifestPath).catch(() => undefined);
      // The manifest describes the run as launched. A pipeline's output conversion
      // ends under the pipeline's key but reports its own command and arguments.
      const finalJob = buildTrainingExitManifest({ ...update, ...existing }, update.exitCode, update.endTime as Date, existing);
      delete (finalJob as Partial<DesktopJobUpdate>).body;
      await writeJobManifest(update.workingDir, finalJob);
    })
    .catch((err) => console.error(`Could not finalize ${manifestPath}`, err));
  manifestWrites.set(manifestPath, write);
  write.then(() => {
    if (manifestWrites.get(manifestPath) === write) manifestWrites.delete(manifestPath);
  });
  return write;
}

/** Record an update; every job launch has to report through here. */
function trackJobUpdate(update: DesktopJobUpdate) {
  recordJobUpdate(update);
  if (update.endTime && update.workingDir
    && !SelfFinalizingJobTypes.includes(update.jobType)) {
    finalizeManifest(update);
  }
}

/** An updater that tracks the job and forwards its updates to the window. */
function jobUpdater(sender: WebContents): DesktopJobUpdater {
  return (update: DesktopJobUpdate) => {
    trackJobUpdate(update);
    if (!sender.isDestroyed()) {
      sender.send('job-update', update);
    }
  };
}

function clearJobRecords() {
  records.clear();
}

/** Drop a finished job the user deleted from history, so a reload doesn't restore it. */
function forgetJobRecord(key: string) {
  records.delete(key);
}

export {
  clearJobRecords,
  finalizeManifest,
  forgetJobRecord,
  jobUpdater,
  listJobRecords,
  recordJobCancel,
  recordJobUpdate,
  trackJobUpdate,
};
