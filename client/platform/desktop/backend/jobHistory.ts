/**
 * Job history from earlier sessions.
 *
 * Every job writes `dive_job_manifest.json` into its working directory under
 * `DIVE_Jobs`. The in-memory job registry only knows this session's jobs, so
 * jobs from before the app was last closed are read back from those manifests.
 * Deleting a job from history removes its working directory.
 */
import fs from 'fs-extra';
import npath from 'path';

import { DesktopJob, JobsFolderName, Settings } from 'platform/desktop/constants';
import { forgetJobRecord, listJobRecords } from './jobRegistry';
import { DiveJobManifestName } from './native/utils';
import { isChildRunning } from './native/processManager';

/**
 * The job a manifest describes, as found in `workingDir`. A manifest without
 * an end time belongs to a job that was still running when the app closed, so
 * it is reported as interrupted, ending when its files last changed.
 */
function jobFromManifest(manifest: DesktopJob, workingDir: string, lastModified: Date): DesktopJob {
  // The jobs folder may have been relocated since the manifest was written.
  const job: DesktopJob = { ...manifest, workingDir };
  if (job.endTime === undefined || job.endTime === null) {
    job.endTime = lastModified;
    job.interrupted = true;
    if (job.exitCode === null || job.exitCode === undefined) job.exitCode = -1;
  }
  return job;
}

async function lastModified(workingDir: string): Promise<Date> {
  const stats = await Promise.all(['runlog.txt', DiveJobManifestName].map(
    (name) => fs.stat(npath.join(workingDir, name)).catch(() => undefined),
  ));
  const times = stats.filter((s) => s !== undefined).map((s) => s.mtime.getTime());
  return new Date(times.length ? Math.max(...times) : 0);
}

/** Jobs in the jobs folder that this session isn't tracking, newest first. */
async function listJobHistory(settings: Settings): Promise<DesktopJob[]> {
  const jobsDir = npath.join(settings.dataPath, JobsFolderName);
  if (!(await fs.pathExists(jobsDir))) return [];
  const sessionKeys = new Set(listJobRecords().map(({ job }) => job.key));
  const entries = await fs.readdir(jobsDir);
  const jobs = await Promise.all(entries.map(async (entry) => {
    const workingDir = npath.join(jobsDir, entry);
    try {
      const manifest = await fs.readJson(npath.join(workingDir, DiveJobManifestName)) as DesktopJob;
      if (!manifest || typeof manifest.key !== 'string' || sessionKeys.has(manifest.key)) return undefined;
      return jobFromManifest(manifest, workingDir, await lastModified(workingDir));
    } catch {
      // Not a job directory, or its manifest is unreadable.
      return undefined;
    }
  }));
  return jobs.filter((job): job is DesktopJob => job !== undefined).sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime(),
  );
}

/**
 * Delete finished jobs: their working directories and this session's records
 * of them. Running jobs, and directories outside the jobs folder, are refused.
 */
async function deleteJobHistory(settings: Settings, jobs: Pick<DesktopJob, 'key' | 'workingDir'>[]):
Promise<void> {
  const jobsDir = npath.resolve(settings.dataPath, JobsFolderName);
  const sessionJobs = new Map(listJobRecords().map(({ job }) => [job.key, job]));
  jobs.forEach(({ key, workingDir }) => {
    const sessionJob = sessionJobs.get(key);
    if (sessionJob && (sessionJob.endTime === undefined || isChildRunning(sessionJob.pid))) {
      throw new Error(`Job ${sessionJob.title || key} is still running`);
    }
    if (workingDir && npath.dirname(npath.resolve(workingDir)) !== jobsDir) {
      throw new Error(`${workingDir} is not a job working directory`);
    }
  });
  await Promise.all(jobs.map(async ({ key, workingDir }) => {
    if (workingDir) await fs.remove(npath.resolve(workingDir));
    forgetJobRecord(key);
  }));
}

export {
  deleteJobHistory,
  jobFromManifest,
  listJobHistory,
};
