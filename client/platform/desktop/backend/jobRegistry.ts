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
import { buildTrainingExitManifest, DiveJobManifestName } from './native/utils';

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

function recordJobCancel(job: DesktopJob) {
  const existing = records.get(job.key);
  if (existing) {
    existing.job = {
      ...existing.job, cancelledJob: true, exitCode: -1, endTime: new Date(),
    };
  }
}

function listJobRecords(): JobRecord[] {
  return Array.from(records.values());
}

/** Record the end of a job in its manifest, keeping a cancel written earlier. */
function finalizeManifest(update: DesktopJobUpdate): Promise<void> {
  const manifestPath = npath.join(update.workingDir, DiveJobManifestName);
  const job: DesktopJob = { ...update };
  delete (job as Partial<DesktopJobUpdate>).body;
  const write = (manifestWrites.get(manifestPath) ?? Promise.resolve())
    .then(async () => {
      const existing = await fs.readJson(manifestPath).catch(() => undefined);
      const finalJob = buildTrainingExitManifest(job, job.exitCode, job.endTime as Date, existing);
      await fs.writeFile(manifestPath, JSON.stringify(finalJob, null, 2));
    })
    .catch((err) => console.error(`Could not finalize ${manifestPath}`, err));
  manifestWrites.set(manifestPath, write);
  write.then(() => {
    if (manifestWrites.get(manifestPath) === write) manifestWrites.delete(manifestPath);
  });
  return write;
}

/** The updater every job launch reports through. */
function jobUpdater(sender: WebContents): DesktopJobUpdater {
  return (update: DesktopJobUpdate) => {
    recordJobUpdate(update);
    if (update.endTime && update.workingDir
      && !SelfFinalizingJobTypes.includes(update.jobType)) {
      finalizeManifest(update);
    }
    if (!sender.isDestroyed()) {
      sender.send('job-update', update);
    }
  };
}

function clearJobRecords() {
  records.clear();
}

export {
  clearJobRecords,
  finalizeManifest,
  jobUpdater,
  listJobRecords,
  recordJobCancel,
  recordJobUpdate,
};
