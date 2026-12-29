import os from 'os';
import npath from 'path';
import fs from 'fs-extra';
import {
  requestTrainingStop, secondsTrained, trainingStopState, trainingTimeout,
} from './trainingStop';

let workingDir: string;
beforeEach(() => { workingDir = fs.mkdtempSync(npath.join(os.tmpdir(), 'dive-stop-')); });
afterEach(() => fs.removeSync(workingDir));

it('reports support and a stop request from the trainer\'s directory', async () => {
  const job = { jobType: 'training' as const, workingDir };
  expect(await trainingStopState(job)).toEqual({ supported: false, requested: false });
  fs.outputFileSync(npath.join(workingDir, 'deep_training', 'stop_training_supported'), '');
  expect(await trainingStopState(job)).toEqual({ supported: true, requested: false });
  await requestTrainingStop(job);
  expect(await trainingStopState(job)).toEqual({ supported: true, requested: true });
});

it('leaves jobs that are not training alone', async () => {
  const job = { jobType: 'pipeline' as const, workingDir };
  await requestTrainingStop(job);
  expect(fs.readdirSync(workingDir)).toEqual([]);
  expect(await trainingStopState(job)).toEqual({ supported: false, requested: false });
});

it('counts a run with no recorded end up to when its files last changed', async () => {
  const startTime = new Date('2026-01-01T00:00:00Z');
  const lastWrite = new Date(startTime.getTime() + 90_000);
  const manifest = npath.join(workingDir, 'dive_job_manifest.json');
  fs.writeJsonSync(manifest, { startTime, args: { secondsTrainedBefore: 10 } });
  fs.utimesSync(manifest, lastWrite, lastWrite);
  expect(await secondsTrained(workingDir)).toBe(100);
});

it.each([
  [undefined, 0, undefined],
  [0, 0, undefined],
  [-1, 0, undefined],
  [Infinity, 0, undefined],
  [0.0001, 0, 1],
  [2, 0, 7200],
  [2, 3600, 3600],
  [2, 9000, 1],
])('limit of %s hours after %s seconds is a timeout of %s', (hours, before, expected) => {
  expect(trainingTimeout(hours, before)).toBe(expected);
});
