import { existsSync, promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import spawnIndexTool from './indexProcess';
import { close, whenProcessEnds } from './processManager';

const win = process.platform === 'win32';
let install: string;
let cwd: string;

beforeEach(async () => {
  install = await fs.mkdtemp(path.join(os.tmpdir(), 'dive index '));
  cwd = path.join(install, 'search index');
  await fs.mkdir(cwd);
  const bin = path.join(install, 'bin');
  await fs.mkdir(bin);
  const runner = path.join(bin, win ? 'viame.exe' : 'viame');
  // Use Node as an observable runner: its first argument is the "index" script.
  await fs.link(process.execPath, runner).catch(() => fs.copyFile(process.execPath, runner));
  await fs.writeFile(path.join(install, win ? 'setup_viame.bat' : 'setup_viame.sh'), win
    ? '@echo off\r\nset "INDEX_TEST_ENV=from setup"\r\n'
    : 'export INDEX_TEST_ENV="from setup"\n');
});
afterEach(async () => { await fs.rm(install, { recursive: true, force: true }); });

function launch(args: string[]) {
  return spawnIndexTool(install, {
    setupScriptAbs: `. "${path.join(install, 'setup_viame.sh')}"`, viameExe: win ? 'viame.exe' : 'viame', shell: win || '/bin/bash',
  }, args, cwd);
}

it('tracks the runner PID and preserves the setup environment and index arguments', async () => {
  await fs.writeFile(path.join(cwd, 'index'), `
    console.log(JSON.stringify([process.pid, process.env.INDEX_TEST_ENV, ...process.argv.slice(2)]));
    process.exitCode = 7;
  `);
  const args = ['add', '-v', 'fish & kelp $1 ①.mp4', '--', '-s', 'key=with spaces'];
  const child = await launch(args);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  expect((await whenProcessEnds(child)).code).toBe(7);
  expect(JSON.parse(output)).toEqual([child.pid, 'from setup', ...args]);
});

it('cancels the index runner and its worker', async () => {
  await fs.writeFile(path.join(cwd, 'index'), `
    const worker = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
    require('node:fs').writeFileSync('worker.pid', String(worker.pid));
  `);
  const child = await launch(['add']);
  const ended = whenProcessEnds(child);
  const pidFile = path.join(cwd, 'worker.pid');
  try {
    await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 5000 });
    const pid = Number(await fs.readFile(pidFile, 'utf8'));
    await close(child);
    await ended;
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow());
  } finally {
    if (child.exitCode === null && child.signalCode === null) await close(child);
  }
}, 15000);
