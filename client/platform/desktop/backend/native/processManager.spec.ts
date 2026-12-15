import { spawn } from 'child_process';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';

import {
  close, closeAll, isChildRunning, observeChild, processTreeOptions, spawnJob, whenProcessEnds,
} from './processManager';
import { appendJobLog, finishJob, jobFileEchoMiddleware } from './utils';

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

  /** A worker that takes a moment to save when stopped with `signal`. */
  async function writeWorker(signal: string) {
    const out = path.join(dir, 'out');
    const worker = path.join(dir, 'worker.sh');
    await fs.writeFile(worker, `#!/bin/bash
trap 'sleep 0.3; echo saved >> "${out}"; exit 0' ${signal}
echo started >> "${out}"
while true; do sleep 0.05; done
`, { mode: 0o755 });
    return { out, worker };
  }
  const started = (out: string) => vi.waitFor(() => expect(fs.existsSync(out)).toBe(true), { timeout: 5_000 });

  it('close lets a descendant finish after the process leading the group exits', async () => {
    const { out, worker } = await writeWorker('TERM');
    const child = sh(`"${worker}" && true`);
    child.stdout?.resume();
    await started(out);
    await close(child, 5_000);
    expect(await fs.readFile(out, 'utf-8')).toBe('started\nsaved\n');
  });

  it('close leaves a process to stop its own worker', async () => {
    // Like the VIAME trainers: the worker handles only the SIGINT its parent sends.
    const { out, worker } = await writeWorker('INT');
    const parent = path.join(dir, 'parent.js');
    await fs.writeFile(parent, `
      const worker = require('child_process').spawn(${JSON.stringify(worker)}, { stdio: 'ignore' });
      process.on('SIGTERM', () => worker.kill('SIGINT'));
      worker.on('exit', () => process.exit(0));
    `);
    const child = spawnJob(process.execPath, [parent], {});
    child.stdout.resume();
    await started(out);
    await close(child, 5_000);
    expect(await fs.readFile(out, 'utf-8')).toBe('started\nsaved\n');
  });

  it('does not cut the close grace period short when the output drain ends', async () => {
    const { out, worker } = await writeWorker('TERM');
    const child = sh(`"${worker}" && true`);
    child.stdout?.resume();
    await started(out);
    const ended = whenProcessEnds(child, 50);
    await close(child, 5_000);
    await ended;
    expect(await fs.readFile(out, 'utf-8')).toBe('started\nsaved\n');
  });

  it('closeAll stops descendants of a process that already exited', async () => {
    const pidFile = path.join(dir, 'left.pid');
    const child = sh(`sleep 30 & echo $! > ${pidFile}; exit 0`);
    child.stdout?.resume();
    await new Promise((resolve) => { child.once('exit', resolve); });
    const left = Number((await fs.readFile(pidFile, 'utf-8')).trim());
    expect(isAlive(left)).toBe(true);
    await closeAll();
    await vi.waitFor(() => expect(isAlive(left)).toBe(false));
  });

  it('closeAll also stops a job that starts while it is closing the others', async () => {
    const first = sh('sleep 30');
    let second: ReturnType<typeof sh> | undefined;
    first.once('exit', () => { second = sh('sleep 30'); });
    await closeAll();
    expect(second?.pid).toBeDefined();
    await vi.waitFor(() => expect(isAlive(second?.pid as number)).toBe(false));
  });

  it('reports a stopped job as running until it is gone', async () => {
    const { out, worker } = await writeWorker('TERM');
    const child = sh(`"${worker}" && true`);
    await started(out);
    const closed = close(child, 5_000);
    expect(isChildRunning(child.pid as number)).toBe(true);
    await closed;
    expect(isChildRunning(child.pid as number)).toBe(false);
  });

  it('finishJob reports an unterminated last line before the end', async () => {
    const updates: string[] = [];
    const updater = vi.fn((u) => updates.push(u.endTime ? 'end' : u.body.join()));
    const child = sh('printf "ERROR: no such model" >&2; exit 2');
    const job = { key: 'k' } as never;
    child.stdout?.on('data', jobFileEchoMiddleware(job, updater));
    child.stderr?.on('data', jobFileEchoMiddleware(job, updater));
    await finishJob(child, job, updater, undefined, (code) => {
      updater({ exitCode: code, endTime: new Date(), body: [] });
    });
    expect(updates).toEqual(['ERROR: no such model', 'end']);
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
