import { spawn } from 'child_process';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

import {
  close, observeChild, processTreeOptions, whenProcessEnds,
} from './processManager';
import { appendJobLog, finishJob } from './utils';

const posix = process.platform !== 'win32';
const sh = (script: string) => observeChild(spawn(script, processTreeOptions({ shell: '/bin/bash' })));

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.runIf(posix)('processManager', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-pm-'));
  });
  afterEach(async () => {
    await fs.remove(dir);
  });

  it('ends a job when its process exits even if a descendant holds the output open', async () => {
    const pidFile = path.join(dir, 'orphan.pid');
    const child = sh(`sleep 30 & echo $! > ${pidFile}; exit 3`);
    child.stdout?.resume();
    const start = Date.now();
    const result = await whenProcessEnds(child, 200);
    expect(result.code).toBe(3);
    expect(Date.now() - start).toBeLessThan(5_000);
    const orphan = Number((await fs.readFile(pidFile, 'utf-8')).trim());
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(isAlive(orphan)).toBe(false);
  });

  it('waits for the output to be read when nothing holds it open', async () => {
    const child = sh('echo hello');
    let output = '';
    child.stdout?.on('data', (chunk) => { output += chunk.toString(); });
    const result = await whenProcessEnds(child, 10_000);
    expect(result.code).toBe(0);
    expect(output).toBe('hello\n');
  });

  it('ends a job whose process exited before anyone was listening', async () => {
    const child = sh('exit 4');
    child.stdout?.resume();
    await new Promise((resolve) => { child.once('close', resolve); });
    const result = await whenProcessEnds(child);
    expect(result.code).toBe(4);
  });

  it('close kills the whole process tree, not only the shell', async () => {
    const pidFile = path.join(dir, 'child.pid');
    const child = sh(`sleep 30 & echo $! > ${pidFile}; wait`);
    child.stdout?.resume();
    await vi.waitFor(() => expect(fs.existsSync(pidFile)).toBe(true));
    const grandchild = Number((await fs.readFile(pidFile, 'utf-8')).trim());
    await close(child, 1_000);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(isAlive(grandchild)).toBe(false);
  });

  it('close escalates to SIGKILL when SIGTERM is ignored', async () => {
    const child = sh('trap "" TERM; sleep 30 & wait');
    child.stdout?.resume();
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    const start = Date.now();
    await close(child, 300);
    expect(Date.now() - start).toBeLessThan(3_000);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect(isAlive(child.pid as number)).toBe(false);
  });

  it('finishJob reports a failed end when the end handler throws', async () => {
    const updater = vi.fn();
    const logfile = path.join(dir, 'runlog.txt');
    const child = sh('exit 0');
    await finishJob(child, { key: 'k' } as never, updater, logfile, async () => {
      throw new Error('ingest exploded');
    });
    const last = updater.mock.calls[updater.mock.calls.length - 1][0];
    expect(last.exitCode).toBe(1);
    expect(last.endTime).toBeInstanceOf(Date);
    expect(await fs.readFile(logfile, 'utf-8')).toContain('ingest exploded');
  });

  it('appendJobLog keeps call order and survives a missing folder', async () => {
    const logfile = path.join(dir, 'runlog.txt');
    await Promise.all(Array.from({ length: 50 }, (_, i) => appendJobLog(logfile, `${i}\n`)));
    expect(await fs.readFile(logfile, 'utf-8')).toBe(Array.from({ length: 50 }, (_, i) => `${i}\n`).join(''));
    await expect(appendJobLog(path.join(dir, 'missing', 'runlog.txt'), 'x')).resolves.toBeUndefined();
  });
});
