import { execFile } from 'child_process';
import path from 'path';
import { promisify } from 'util';
import type { ViameConstants } from './viame';
import { spawnJob } from './processManager';

/** Track the VIAME runner itself so its Windows Job Object owns the index workers. */
export default async function spawnIndexTool(install: string, platform: ViameConstants, args: string[], cwd: string) {
  const runner = path.join(install, 'bin', platform.viameExe);
  if (process.platform === 'win32') {
    // Run setup separately. cmd.exe cannot replace itself with the runner, so
    // keeping a shell around the index command would give DIVE the shell's PID.
    // Python emits ASCII JSON, preserving Unicode and multiline environment values.
    const { stdout } = await promisify(execFile)(process.env.ComSpec || 'cmd.exe', [
      '/d', '/v:off', '/c', 'call .\\setup_viame.bat >nul && python.exe -I -S -c "import json,os; print(json.dumps(dict(os.environ)))"',
    ], { cwd: install, windowsHide: true, windowsVerbatimArguments: true });
    return spawnJob(runner, ['index', ...args], { cwd, env: JSON.parse(stdout), windowsHide: true });
  }
  // Pass user arguments positionally so bash only interprets the setup command.
  return spawnJob('/bin/bash', [
    '-c', `${platform.setupScriptAbs} && exec "$@"`, 'viame-index', runner, 'index', ...args,
  ], { cwd });
}
