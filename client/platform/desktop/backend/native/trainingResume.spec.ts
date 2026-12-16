import { spawn } from 'child_process';
import os from 'os';
import npath from 'path';
import fs from 'fs-extra';
import type { RunTraining, Settings } from 'platform/desktop/constants';
import { train } from './viame';

vi.mock('child_process', async () => ({
  ...await vi.importActual<typeof import('child_process')>('child_process'),
  spawn: vi.fn(),
}));

it('clears the interrupted run\'s stop files before a resumed trainer starts', async () => {
  const workDir = fs.mkdtempSync(npath.join(os.tmpdir(), 'dive-resume-'));
  const trainDir = npath.join(workDir, 'deep_training');
  fs.mkdirSync(trainDir);
  fs.writeFileSync(npath.join(trainDir, 'stop_training_supported'), '');
  fs.writeFileSync(npath.join(trainDir, 'stop_training'), 'stop\n');
  fs.writeFileSync(npath.join(trainDir, 'checkpoint.pth'), '');
  const existsSync = vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);
  const stream = { on: vi.fn() };
  vi.mocked(spawn).mockReturnValue({
    pid: 1, stdout: stream, stderr: stream, exitCode: null, signalCode: null, on: vi.fn(), once: vi.fn(),
  } as never);
  try {
    await train({ viamePath: '/viame' } as Settings, {
      resumeWorkingDir: workDir,
      trainingConfig: 'train.conf',
      pipelineName: 'fish',
      datasetIds: [],
    } as unknown as RunTraining, vi.fn(), async () => true, {
      viameExe: 'viame', setupScriptAbs: 'setup', shell: true,
    });
    expect(spawn).toHaveBeenCalled();
    existsSync.mockRestore();
    expect(fs.readdirSync(trainDir)).toEqual(['checkpoint.pth']);
  } finally {
    vi.restoreAllMocks();
    fs.removeSync(workDir);
  }
});
