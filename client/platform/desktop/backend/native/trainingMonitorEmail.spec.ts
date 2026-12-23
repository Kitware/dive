import { spawn } from 'child_process';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import type { RunTraining, Settings } from 'platform/desktop/constants';
import { train } from './viame';

vi.mock('child_process', async () => ({
  ...await vi.importActual<typeof import('child_process')>('child_process'),
  spawn: vi.fn(),
}));

it('passes the monitor mailbox through the environment when launching training', async () => {
  const workingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-monitor-email-'));
  await fs.writeJson(path.join(workingDir, 'dive_job_manifest.json'), { args: {}, startTime: new Date() });
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  const stream = { on: vi.fn() };
  vi.mocked(spawn).mockReturnValue({
    pid: 1, stdout: stream, stderr: stream, exitCode: null, signalCode: null, on: vi.fn(), once: vi.fn(),
  } as never);
  const email = 'reports+weekly@example.org';
  try {
    await train({ viamePath: '/viame' } as Settings, {
      resumeWorkingDir: workingDir,
      trainingConfig: 'train.conf',
      pipelineName: 'fish',
      datasetIds: [],
      monitorEmail: email,
    } as unknown as RunTraining, vi.fn(), async () => true, {
      viameExe: 'viame', setupScriptAbs: 'setup', shell: true,
    });
    const [command, , options] = vi.mocked(spawn).mock.calls[0];
    expect(command).toContain('--monitor-email');
    expect(command).not.toContain(email);
    expect(options).toMatchObject({ env: { DIVE_TRAIN_MONITOR_EMAIL: email } });
    // The manifest is written in the background; let it land before the folder goes.
    await vi.waitFor(async () => {
      expect(await fs.readJson(path.join(workingDir, 'dive_job_manifest.json'))).toMatchObject({ title: 'fish' });
    });
  } finally {
    vi.restoreAllMocks();
    await fs.remove(workingDir);
  }
});
