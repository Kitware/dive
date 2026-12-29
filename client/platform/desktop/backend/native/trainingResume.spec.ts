import { spawn } from 'child_process';
import os from 'os';
import npath from 'path';
import fs from 'fs-extra';
import type { DesktopJob, RunTraining, Settings } from 'platform/desktop/constants';
import { train } from './viame';

vi.mock('child_process', async () => ({
  ...await vi.importActual<typeof import('child_process')>('child_process'),
  spawn: vi.fn(),
}));

let workDir: string;

/** The working directory an interrupted run left behind. */
beforeEach(() => {
  workDir = fs.mkdtempSync(npath.join(os.tmpdir(), 'dive-resume-'));
  ['input_folder_list.txt', 'input_truth_list.txt', 'deep_training/checkpoint.pth'].forEach(
    (name) => fs.outputFileSync(npath.join(workDir, name), ''),
  );
  const stream = { on: vi.fn() };
  vi.mocked(spawn).mockReset().mockReturnValue({
    pid: 1, stdout: stream, stderr: stream, exitCode: null, signalCode: null, on: vi.fn(), once: vi.fn(),
  } as never);
});

afterEach(() => fs.removeSync(workDir));

/** Resume after a run that took `seconds`, and return the new command and manifest. */
async function resume(seconds: number, args: Partial<RunTraining> = {}) {
  const manifestPath = npath.join(workDir, 'dive_job_manifest.json');
  const startTime = new Date('2026-01-01T00:00:00Z');
  fs.writeJsonSync(manifestPath, {
    key: 'interrupted', args, startTime, endTime: new Date(startTime.getTime() + seconds * 1000),
  });
  await train({ viamePath: '/viame' } as Settings, {
    ...args,
    resumeWorkingDir: workDir,
    trainingConfig: 'train.conf',
    pipelineName: 'fish',
    datasetIds: [],
  } as unknown as RunTraining, vi.fn(), async () => true, {
    viameExe: 'viame', setupScriptAbs: 'setup', shell: true,
  });
  // The manifest is written without holding up the job
  const manifest = await vi.waitFor(() => {
    const current = fs.readJsonSync(manifestPath) as DesktopJob;
    expect(current.key).not.toBe('interrupted');
    return current;
  });
  return { command: vi.mocked(spawn).mock.calls[0][0], args: manifest.args as RunTraining };
}

it('clears the interrupted run\'s stop files before a resumed trainer starts', async () => {
  const trainDir = npath.join(workDir, 'deep_training');
  fs.writeFileSync(npath.join(trainDir, 'stop_training_supported'), '');
  fs.writeFileSync(npath.join(trainDir, 'stop_training'), 'stop\n');
  const { command } = await resume(60);
  expect(fs.readdirSync(trainDir)).toEqual(['checkpoint.pth']);
  expect(command).toContain('--continue');
  expect(command).not.toContain('--timeout');
});

it('gives a resumed run the time its earlier runs left over', async () => {
  const { command, args } = await resume(1800, { timeLimitHours: 2, secondsTrainedBefore: 600 });
  expect(command).toContain('--timeout 4800');
  expect(args).toMatchObject({ timeLimitHours: 2, secondsTrainedBefore: 2400 });
});

it('never turns a used up limit into no limit', async () => {
  const { command } = await resume(7200, { timeLimitHours: 1 });
  expect(command).toMatch(/--timeout 1$/);
});
