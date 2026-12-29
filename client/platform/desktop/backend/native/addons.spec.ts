import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { spawn } from 'child_process';
import type { Settings } from 'platform/desktop/constants';
import { runElevatedInstaller } from './addonsElevation';
import {
  CATALOG_URL, cancelAddon, forgetLatestCatalog, getAddons, installAddon, markerPath, progressOutput,
  readAddonCatalog, installRecordsPath,
} from './addons';

vi.mock('./addonsElevation', () => ({ runElevatedInstaller: vi.fn() }));
vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('./processManager', () => ({ observeChild: (child: unknown) => child }));

const originalPlatform = process.platform;
let root: string;
let settings: Settings;
let child: EventEmitter & { stdout: PassThrough; stderr: PassThrough };
const csv = [
  'FISH, https://example.test/fish.zip, "Fish, model", abc, ALL-PLATFORMS, "PYTORCH, ONNX", models/fish.pt',
  'OLD, https://example.test/old.zip, Legacy pack, def, ALL-PLATFORMS, PYTORCH,',
  'LINUX, https://example.test/linux.zip, Linux pack, ghi, LINUX-ONLY, ONNX, models/linux.pt',
  'WINDOWS, https://example.test/win.zip, Windows pack, jkl, WINDOWS-ONLY, ONNX, models/win.pt',
  'VIAME, https://example.test/viame.zip, VIAME-only pack, mno, ALL-EXCEPT-DIVE, ONNX, models/viame.pt',
].join('\n');

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive addons '));
  settings = { viamePath: root, readonlyMode: false } as Settings;
  await fs.outputFile(path.join(root, 'bin/download_viame_addons.csv'), csv);
  await fs.outputFile(path.join(root, 'configs/add_ons.py'), '# installer');
  child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  vi.mocked(spawn).mockReturnValue(child as never);
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
});
afterEach(async () => {
  child.emit('close', 0);
  Object.defineProperty(process, 'platform', { value: originalPlatform });
  forgetLatestCatalog();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  await fs.remove(root);
});
const online = (body: string, ok = true) => vi.mocked(fetch).mockResolvedValue({ ok, text: async () => body } as Response);

it('reads the shared CSV with quoted descriptions and dependency lists', async () => {
  const addons = await readAddonCatalog(root, 'linux');
  expect(addons.map((a) => a.name)).toEqual(['FISH', 'OLD', 'LINUX']);
  expect(addons[0]).toMatchObject({ description: 'Fish, model', requires: ['PYTORCH', 'ONNX'], status: 'not installed' });
  expect(addons[1].status).toBe('unknown');
  expect((await readAddonCatalog(root, 'win32')).map((a) => a.name)).toEqual(['FISH', 'OLD', 'WINDOWS']);
});

it('lists the latest catalog from GitHub and hands that copy to the installer', async () => {
  online(`${csv}\nNEW, https://example.test/new.zip, Newest pack, pqr, ALL-PLATFORMS, ONNX, models/new.pt`);
  const catalog = await getAddons(settings);
  expect(fetch).toHaveBeenCalledWith(CATALOG_URL, expect.objectContaining({ cache: 'no-store' }));
  expect(catalog).toMatchObject({ catalogSource: 'online', catalogNotice: undefined });
  expect(catalog.addons.map((a) => a.name)).toContain('NEW');
  await fs.outputFile(path.join(root, 'configs/pipelines/models/new.pt'), 'model');
  expect((await getAddons(settings)).addons.find((a) => a.name === 'NEW')?.status).toBe('installed');
  // The page polls while a job runs; GitHub is not asked again for a while.
  expect(fetch).toHaveBeenCalledTimes(1);
  await installAddon(settings, { name: 'NEW' });
  const args = vi.mocked(spawn).mock.calls[0][1] as string[];
  const csvPath = args[args.indexOf('--csv') + 1];
  expect(csvPath).not.toBe(path.join(root, 'bin/download_viame_addons.csv'));
  expect(await fs.readFile(csvPath, 'utf8')).toContain('NEW, https://example.test/new.zip');
});

it('falls back to the bundled catalog when GitHub is unreachable or does not return a catalog', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  expect(await getAddons(settings)).toMatchObject({ catalogSource: 'bundled', catalogNotice: expect.stringContaining('bundled') });
  online('<html>Not Found</html>', false);
  expect((await getAddons(settings)).catalogSource).toBe('bundled');
  online('<html>Service unavailable</html>');
  expect((await getAddons(settings)).catalogSource).toBe('bundled');
  expect((await getAddons(settings)).addons.map((a) => a.name)).toEqual(['FISH', 'OLD', 'LINUX']);
});

it('reports a missing catalog only when GitHub is unreachable and the installation has none', async () => {
  await fs.remove(path.join(root, 'bin/download_viame_addons.csv'));
  await expect(getAddons(settings)).rejects.toThrow('No add-on catalog is available');
  online(csv);
  expect((await getAddons(settings)).catalogSource).toBe('online');
});

it('notices externally installed and removed marker files on each refresh', async () => {
  expect((await getAddons(settings)).addons[0].status).toBe('not installed');
  const marker = path.join(root, 'configs/pipelines/models/fish.pt');
  await fs.outputFile(marker, 'model');
  expect((await getAddons(settings)).addons[0].status).toBe('installed');
  await fs.remove(marker);
  expect((await getAddons(settings)).addons[0].status).toBe('not installed');
});

it.each(['../outside', '/outside', 'C:\\outside', '..\\outside'])('rejects marker paths outside pipelines: %s', (marker) => {
  expect(() => markerPath(root, marker)).toThrow('Invalid add-on marker');
});

it('lists packs when the VIAME installer is unavailable', async () => {
  await fs.remove(path.join(root, 'configs/add_ons.py'));
  expect((await getAddons(settings)).installerAvailable).toBe(false);
  await expect(installAddon(settings, { name: 'FISH' })).rejects.toThrow('Update VIAME');
  expect(spawn).not.toHaveBeenCalled();
});

it('delegates installation with separate argv, preserving paths with spaces', async () => {
  const archive = path.join(root, 'my pack $(literal).zip');
  await fs.writeFile(archive, 'archive');
  await installAddon(settings, { name: 'FISH', archive });
  const [, args, options] = vi.mocked(spawn).mock.calls[0];
  expect(args).toEqual(['-u', expect.stringContaining('runner.py'), path.join(root, 'configs/add_ons.py'), '--install-dir', root,
    '--csv', path.join(root, 'bin/download_viame_addons.csv'), 'install', 'FISH', '--force', '--from-file', archive]);
  expect(options).toMatchObject({ shell: false, cwd: root });
  child.stdout.write('Installed model\n');
  child.emit('close', 0);
  expect((await getAddons(settings)).job).toMatchObject({ running: false, log: 'Installed model\n' });
});

it('notifies the caller only when an installation succeeds', async () => {
  const installed = vi.fn();
  await installAddon(settings, { name: 'FISH' }, installed);
  child.emit('close', 1);
  await Promise.resolve();
  expect(installed).not.toHaveBeenCalled();
  await installAddon(settings, { name: 'FISH' }, installed);
  child.emit('close', 0);
  await vi.waitFor(() => expect(installed).toHaveBeenCalledTimes(1));
});

it('logs a failing install callback without failing the install', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const error = new Error('reload failed');
  await installAddon(settings, { name: 'FISH' }, () => { throw error; });
  child.emit('close', 0);
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('FISH'), error));
  const { job } = await getAddons(settings);
  expect(job?.phase).toBe('complete');
  expect(job?.error).toBeUndefined();
});

it('rejects simultaneous installs and reports errors without losing the log', async () => {
  const results = await Promise.allSettled([installAddon(settings, { name: 'FISH' }), installAddon(settings, { name: 'OLD' })]);
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
  child.stderr.write('checksum mismatch');
  child.emit('close', 1);
  expect((await getAddons(settings)).job).toMatchObject({ running: false, log: 'checksum mismatch\n', error: expect.stringContaining('failed') });
  await installAddon(settings, { name: 'OLD' });
  child.emit('error', new Error('Python unavailable'));
  expect((await getAddons(settings)).job?.error).toBe('Python unavailable');
});

it('replaces an existing pack without complaint and blocks read-only installs', async () => {
  await fs.outputFile(path.join(root, 'configs/pipelines/models/fish.pt'), 'existing');
  await expect(installAddon({ ...settings, readonlyMode: true }, { name: 'FISH' })).rejects.toThrow('read-only');
  await expect(installAddon(settings, { name: '--all' })).rejects.toThrow('Unknown add-on');
  await expect(installAddon(settings, { name: 'VIAME' })).rejects.toThrow('Unknown add-on');
  expect(spawn).not.toHaveBeenCalled();
  await installAddon(settings, { name: 'FISH' });
  expect(vi.mocked(spawn).mock.calls[0][1]).toContain('--force');
});

it('reads split progress records and keeps download and install progress separate', async () => {
  await installAddon(settings, { name: 'FISH' });
  child.stdout.write('VIAME_ADDON_PROG');
  child.stdout.write('RESS {"phase":"download","done":25,"total":100}\n');
  expect((await getAddons(settings)).job).toMatchObject({ phase: 'download', downloadProgress: 25, log: '' });
  child.stdout.write('VIAME_ADDON_PROGRESS {"phase":"verify"}\nVIAME_ADDON_PROGRESS {"phase":"install","done":40,"total":100}\n');
  expect((await getAddons(settings)).job).toMatchObject({ phase: 'install', installProgress: 40 });
  child.emit('close', 0);
  expect((await getAddons(settings)).job).toMatchObject({ phase: 'complete', downloadProgress: 100, installProgress: 100 });
});

it('keeps older installer progress indeterminate and surfaces download errors', async () => {
  await installAddon(settings, { name: 'FISH' });
  child.stdout.write('Downloading FISH\n');
  expect((await getAddons(settings)).job?.downloadProgress).toBeUndefined();
  child.stderr.write('error: FISH: HTTP Error 403: Forbidden\n');
  child.emit('close', 1);
  expect((await getAddons(settings)).job?.error).toContain('HTTP Error 403: Forbidden');
});

it('reports an unwritable installation without starting the installer on Unix', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  vi.spyOn(fs, 'mkdtemp').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
  await expect(installAddon(settings, { name: 'FISH' })).rejects.toThrow('Permission denied');
  expect(spawn).not.toHaveBeenCalled();
});

it('requests Windows elevation for an unwritable installation and reports canceled permission', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.spyOn(fs, 'mkdtemp').mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
  vi.mocked(runElevatedInstaller).mockResolvedValueOnce(1223);
  await installAddon(settings, { name: 'FISH' });
  expect(runElevatedInstaller).toHaveBeenCalledOnce();
  expect(spawn).not.toHaveBeenCalled();
  expect((await getAddons(settings)).job?.error).toContain('permission was canceled');
});

it('retries a Windows permission failure through UAC without hiding a second failure', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.mocked(runElevatedInstaller).mockImplementationOnce(async (_python, _args, _cwd, append) => {
    append(Buffer.from('error: HTTP Error 403: Forbidden\n'));
    return 1;
  });
  await installAddon(settings, { name: 'FISH' });
  child.stderr.write('PermissionError: [WinError 5] Access is denied\n');
  child.emit('close', 1);
  expect(runElevatedInstaller).toHaveBeenCalledOnce();
  expect((await getAddons(settings)).job).toMatchObject({ running: false, elevated: true, error: expect.stringContaining('Installation failed (exit 1). error: HTTP Error 403') });
});

it('requests cancellation and waits for process exit before marking canceled', async () => {
  await fs.outputFile(path.join(root, 'configs/add_ons.py'), '# VIAME_ADDON_CANCEL_FILE');
  expect(await installAddon(settings, { name: 'FISH' })).toMatchObject({ canCancel: true });
  const options = vi.mocked(spawn).mock.calls[0][2];
  const file = options?.env?.VIAME_ADDON_CANCEL_FILE as string;
  expect(await fs.pathExists(file)).toBe(false);
  expect(await cancelAddon()).toMatchObject({ running: true, cancelRequested: true });
  expect(await fs.pathExists(file)).toBe(true);
  await expect(installAddon(settings, { name: 'OLD' })).rejects.toThrow('already running');
  child.emit('close', 130);
  expect((await getAddons(settings)).job).toMatchObject({ running: false, cancelled: true });
  expect((await getAddons(settings)).job?.error).toBeUndefined();
  await vi.waitFor(async () => expect(await fs.pathExists(path.dirname(file))).toBe(false));
});

it('preserves rollback errors after cancellation and does not report a late request as canceled', async () => {
  await fs.outputFile(path.join(root, 'configs/add_ons.py'), '# VIAME_ADDON_CANCEL_FILE');
  await installAddon(settings, { name: 'FISH' });
  await cancelAddon();
  child.stderr.write('Installation rollback incomplete; backups retained\n');
  child.emit('close', 1);
  expect((await getAddons(settings)).job?.error).toContain('rollback incomplete');
  expect((await getAddons(settings)).job?.cancelled).toBeUndefined();
  await installAddon(settings, { name: 'FISH' });
  await cancelAddon();
  child.emit('close', 0);
  expect((await getAddons(settings)).job).toMatchObject({ phase: 'complete', running: false });
  expect((await getAddons(settings)).job?.cancelled).toBeUndefined();
});

it('supports hard cancellation with an older installer', async () => {
  expect(await installAddon(settings, { name: 'FISH' })).toMatchObject({ canCancel: true });
  await cancelAddon();
  const file = vi.mocked(spawn).mock.calls[0][2]?.env?.VIAME_ADDON_CANCEL_FILE as string;
  expect(await fs.pathExists(file)).toBe(true);
  child.emit('close', 130);
  expect((await getAddons(settings)).job).toMatchObject({ running: false, cancelled: true });
});

it('honors cancellation while preparing the installer without spawning it', async () => {
  const installing = installAddon(settings, { name: 'FISH' });
  await cancelAddon();
  expect(await installing).toMatchObject({ running: false, cancelled: true });
  expect(spawn).not.toHaveBeenCalled();
});

it('passes cancellation through Windows elevation', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  await fs.outputFile(path.join(root, 'configs/add_ons.py'), '# VIAME_ADDON_CANCEL_FILE');
  vi.spyOn(fs, 'mkdtemp').mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
  let finish: (code: number) => void = () => {};
  vi.mocked(runElevatedInstaller).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await installAddon(settings, { name: 'FISH' });
  const file = vi.mocked(runElevatedInstaller).mock.calls[0][4] as string;
  await cancelAddon();
  expect(await fs.pathExists(file)).toBe(true);
  finish(130);
  await vi.waitFor(async () => expect((await getAddons(settings)).job).toMatchObject({ cancelled: true, running: false }));
});

it('keeps the download source on the same log line as the add-on name', () => {
  const state = { log: '' } as Parameters<typeof progressOutput>[0];
  const output = progressOutput(state);
  output.append(Buffer.from('Downloading FISH\n  from https://example.test/fish.zip\nInstalling FISH\n  from the archive\n'));
  expect(state.log).toBe('Downloading FISH from https://example.test/fish.zip\nInstalling FISH\n  from the archive\n');
});

it('reports an update only when the latest catalog lists a different archive than DIVE installed', async () => {
  const marker = path.join(root, 'configs/pipelines/models/fish.pt');
  await fs.outputFile(marker, 'model');
  const status = async () => (await getAddons(settings)).addons[0].status;
  const { size, mtimeMs } = await fs.stat(marker);
  const record = { md5: 'abc', size, mtime: Math.floor(mtimeMs / 1000) };
  online(csv);
  expect(await status()).toBe('installed');
  await fs.outputJSON(installRecordsPath(root), { FISH: record });
  expect(await status()).toBe('installed');
  await fs.outputJSON(installRecordsPath(root), { FISH: { ...record, md5: 'older' } });
  expect(await status()).toBe('update available');
  // Reinstalled by another tool: the record no longer describes the files.
  await fs.outputFile(marker, 'replaced model');
  expect(await status()).toBe('installed');
  await fs.outputFile(installRecordsPath(root), 'not json');
  expect(await status()).toBe('installed');
});

it('does not report updates from the bundled catalog', async () => {
  const marker = path.join(root, 'configs/pipelines/models/fish.pt');
  await fs.outputFile(marker, 'model');
  const { size, mtimeMs } = await fs.stat(marker);
  await fs.outputJSON(installRecordsPath(root), { FISH: { md5: 'newer', size, mtime: Math.floor(mtimeMs / 1000) } });
  expect((await getAddons(settings)).addons[0].status).toBe('installed');
});

it('tells the runner which archive to record', async () => {
  await installAddon(settings, { name: 'FISH' });
  const runner = (vi.mocked(spawn).mock.calls[0][1] as string[])[1];
  expect(await fs.readJSON(path.join(path.dirname(runner), 'record.json'))).toEqual({
    file: installRecordsPath(root), name: 'FISH', md5: 'abc', marker: markerPath(root, 'models/fish.pt'),
  });
});
