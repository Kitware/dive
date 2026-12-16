import { spawn } from 'child_process';
import fs from 'fs-extra';
import type { RunTraining, Settings } from 'platform/desktop/constants';
import { train } from './viame';

vi.mock('child_process', async () => ({
  ...await vi.importActual<typeof import('child_process')>('child_process'),
  spawn: vi.fn(),
}));

it('passes the monitor mailbox through the environment when launching training', async () => {
  vi.spyOn(fs, 'existsSync').mockReturnValue(true);
  vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);
  const stream = { on: vi.fn() };
  vi.mocked(spawn).mockReturnValue({
    pid: 1, stdout: stream, stderr: stream, exitCode: null, signalCode: null, on: vi.fn(), once: vi.fn(),
  } as never);
  const email = 'reports+weekly@example.org';
  try {
    await train({ viamePath: '/viame' } as Settings, {
      resumeWorkingDir: '/training',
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
  } finally {
    vi.restoreAllMocks();
  }
});
