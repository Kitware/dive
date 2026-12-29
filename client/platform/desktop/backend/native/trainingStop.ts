/**
 * Stopping a training run early while keeping its best model, and how much of
 * a run's time limit is left when it is resumed.
 *
 * VIAME trainers work in `deep_training` under the job's working directory.
 * They leave `stop_training_supported` there once they watch for a stop
 * request, and stop after the current step when `stop_training` appears. The
 * job then exits normally and is collected like any finished training.
 */
import fs from 'fs-extra';
import npath from 'path';

import type { DesktopJob, RunTraining, TrainingStopState } from 'platform/desktop/constants';
import { DiveJobManifestName, jobLastModified } from './utils';

const StopFileName = 'stop_training';
const StopSupportedFileName = 'stop_training_supported';

type TrainingJobRef = Pick<DesktopJob, 'jobType' | 'workingDir'>;

function trainDirectory(workingDir: string) {
  return npath.join(workingDir, 'deep_training');
}

async function requestTrainingStop(job: TrainingJobRef): Promise<void> {
  if (job.jobType !== 'training' || !job.workingDir) {
    return;
  }
  await fs.outputFile(npath.join(trainDirectory(job.workingDir), StopFileName), 'stop\n');
}

/** Read from disk, so it holds however often the Jobs page is reopened. */
async function trainingStopState(job: TrainingJobRef): Promise<TrainingStopState> {
  if (job.jobType !== 'training' || !job.workingDir) {
    return { supported: false, requested: false };
  }
  const [supported, requested] = await Promise.all([StopSupportedFileName, StopFileName].map(
    (name) => fs.pathExists(npath.join(trainDirectory(job.workingDir), name)),
  ));
  return { supported, requested };
}

/**
 * Forget an interrupted run's stop files before it is resumed. Its marker would
 * offer the stop button before the new trainer is watching, and the trainer
 * discards a request made that early.
 */
async function clearTrainingStop(workingDir: string): Promise<void> {
  await Promise.all([StopSupportedFileName, StopFileName].map(
    (name) => fs.remove(npath.join(trainDirectory(workingDir), name)),
  ));
}

/**
 * Seconds the runs so far have spent in `workingDir`, from the manifest of the
 * last one. A run cut short by the app closing has no recorded end, so it
 * counts up to when its files last changed.
 */
async function secondsTrained(workingDir: string): Promise<number> {
  const manifest = await fs.readJson(npath.join(workingDir, DiveJobManifestName)) as DesktopJob;
  const end = manifest.endTime ?? await jobLastModified(workingDir);
  const seconds = (new Date(end).getTime() - new Date(manifest.startTime).getTime()) / 1000;
  return ((manifest.args as RunTraining).secondsTrainedBefore ?? 0) + Math.max(0, seconds || 0);
}

/**
 * The trainer's `--timeout` in seconds, or undefined for no limit. A resumed run
 * gets what earlier runs left over. With nothing left it still gets a second,
 * since zero means no limit, and so finishes by packaging its best model.
 */
function trainingTimeout(limitHours: number | undefined, secondsTrainedBefore = 0): number | undefined {
  if (!limitHours || !Number.isFinite(limitHours) || limitHours < 0) {
    return undefined;
  }
  return Math.max(1, Math.round(limitHours * 3600 - secondsTrainedBefore));
}

export {
  clearTrainingStop,
  requestTrainingStop,
  secondsTrained,
  trainingStopState,
  trainingTimeout,
};
