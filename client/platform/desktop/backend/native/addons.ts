import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import fs from 'fs-extra';
import { parse } from 'csv-parse';
import type { Settings } from 'platform/desktop/constants';
import type {
  AddonCatalog, AddonInstallRequest, AddonJob, ViameAddon,
} from 'platform/desktop/addons';
import { observeChild } from './processManager';
import { runElevatedInstaller } from './addonsElevation';
import addonRunner from './addonRunner';

const CSV_NAME = 'download_viame_addons.csv';
/** The catalog VIAME maintains; the copy in the installation's bin folder is the fallback. */
export const CATALOG_URL = 'https://raw.githubusercontent.com/VIAME/VIAME/main/cmake/download_viame_addons.csv';
const CATALOG_TIMEOUT_MS = 10000;
/** The Add-Ons page polls while a job runs; do not ask GitHub on every poll. */
const CATALOG_REFRESH_MS = 60000;
let latest: { text: string; csvPath: string; fetched: number } | null = null;
let catalogDirectory: string | undefined;
let job: AddonJob | null = null;
let starting = false;
let cancelDuringStart = false;
let cancelFile: string | undefined;

/** The runner watches this request even while network reads or installation are blocked. */
export async function cancelAddon(): Promise<AddonJob | null> {
  if (starting) cancelDuringStart = true;
  const current = job;
  if (!current?.running) return current ? { ...current } : null;
  if (!cancelFile) return { ...current };
  try { await fs.writeFile(cancelFile, 'cancel'); } catch (error) {
    if (current.running) throw error;
    return { ...current };
  }
  current.cancelRequested = true;
  return { ...current };
}

/** The final CSV column is relative to configs/pipelines, as in VIAME add-ons. */
export function markerPath(installDir: string, marker: string): string {
  const normalized = marker.replace(/\\/g, '/');
  if (path.posix.isAbsolute(normalized) || /^[a-z]:/i.test(normalized)
      || normalized.split('/').includes('..')) throw new Error(`Invalid add-on marker: ${marker}`);
  return path.join(installDir, 'configs', 'pipelines', normalized);
}

export async function parseAddonCatalog(text: string, platform = process.platform): Promise<ViameAddon[]> {
  const rows = await new Promise<string[][]>((resolve, reject) => {
    parse(text, { trim: true, skip_empty_lines: true, relax_column_count: true }, (error, records) => {
      if (error) reject(error); else resolve(records);
    });
  });
  const names = new Set<string>();
  return rows.filter((row) => row.length >= 6)
    .filter((row) => row[4].trim() !== 'ALL-EXCEPT-DIVE'
      && !(row[4].trim() === 'LINUX-ONLY' && platform !== 'linux')
      && !(row[4].trim() === 'WINDOWS-ONLY' && platform !== 'win32'))
    .map((row): ViameAddon => {
      const [name, url, description, md5, , dependencies, marker = ''] = row.map((field) => field.trim());
      if (!name || names.has(name.toLowerCase())) throw new Error(`Invalid or duplicate add-on name: ${name}`);
      names.add(name.toLowerCase());
      return {
        name,
        url,
        description,
        md5: md5.toLowerCase(),
        marker,
        requires: dependencies.split(',').map((item) => item.trim()).filter(Boolean),
        status: 'unknown',
      };
    });
}

/** Archives DIVE installed, by add-on name. Written by the add-on runner. */
type InstallRecords = Record<string, { md5: string; size: number; mtime: number } | undefined>;

export function installRecordsPath(installDir: string): string {
  return path.join(installDir, 'configs', 'dive_addons.json');
}

async function readInstallRecords(installDir: string): Promise<InstallRecords> {
  try {
    return (await fs.readJSON(installRecordsPath(installDir))) || {};
  } catch {
    return {};
  }
}

/**
 * Check on every request, including add-ons installed outside DIVE. Only the
 * latest catalog can reveal updates: a bundled one may be older than the add-on.
 */
async function withInstallStatus(addons: ViameAddon[], installDir: string, latestKnown = false): Promise<ViameAddon[]> {
  const records = await readInstallRecords(installDir);
  return Promise.all(addons.map(async (addon): Promise<ViameAddon> => {
    if (!addon.marker) return addon;
    const marker = await fs.stat(markerPath(installDir, addon.marker)).catch(() => null);
    if (!marker) return { ...addon, status: 'not installed' };
    const record = records[addon.name];
    // A marker changed since DIVE's install came from elsewhere, so the recorded MD5 no longer describes it.
    const current = !!record && record.size === marker.size && record.mtime === Math.floor(marker.mtimeMs / 1000);
    const outdated = latestKnown && current && !!addon.md5 && record.md5 !== addon.md5;
    return { ...addon, status: outdated ? 'update available' : 'installed' };
  }));
}

/** The catalog bundled with the installation. */
export async function readAddonCatalog(installDir: string, platform = process.platform): Promise<ViameAddon[]> {
  const text = await fs.readFile(path.join(installDir, 'bin', CSV_NAME), 'utf8');
  return withInstallStatus(await parseAddonCatalog(text, platform), installDir);
}

async function downloadCatalog(): Promise<string | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), CATALOG_TIMEOUT_MS);
  try {
    const response = await fetch(CATALOG_URL, { signal: abort.signal, cache: 'no-store' });
    if (!response.ok) return null;
    const text = await response.text();
    // An error page or a truncated download must not replace the bundled list.
    return (await parseAddonCatalog(text, 'linux')).length > 0 ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The latest catalog from GitHub, kept on disk so the installer can read it.
 * A copy fetched earlier in this session stands in when GitHub is unreachable.
 */
async function latestCatalog(): Promise<{ text: string; csvPath: string } | null> {
  if (latest && Date.now() - latest.fetched < CATALOG_REFRESH_MS) return latest;
  const text = await downloadCatalog();
  if (text === null) return latest;
  try {
    if (!catalogDirectory) catalogDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-addon-catalog-'));
    const csvPath = path.join(catalogDirectory, CSV_NAME);
    await fs.writeFile(csvPath, text);
    latest = { text, csvPath, fetched: Date.now() };
  } catch {
    return latest;
  }
  return latest;
}

/** Drop the catalog fetched in this session (tests). */
export function forgetLatestCatalog() {
  latest = null;
}

interface LoadedCatalog {
  csvPath: string;
  addons: ViameAddon[];
  source: AddonCatalog['catalogSource'];
  notice?: string;
}

/** The latest catalog when GitHub answers, otherwise the one bundled with the installation. */
async function loadCatalog(installDir: string, platform = process.platform): Promise<LoadedCatalog> {
  const online = await latestCatalog();
  if (online) {
    return { csvPath: online.csvPath, addons: await withInstallStatus(await parseAddonCatalog(online.text, platform), installDir, true), source: 'online' };
  }
  const csvPath = path.join(installDir, 'bin', CSV_NAME);
  let text: string;
  try {
    text = await fs.readFile(csvPath, 'utf8');
  } catch {
    throw new Error(`No add-on catalog is available: GitHub could not be reached and this VIAME installation has no ${path.join('bin', CSV_NAME)}.`);
  }
  return {
    csvPath,
    addons: await withInstallStatus(await parseAddonCatalog(text, platform), installDir),
    source: 'bundled',
    notice: 'The latest catalog on GitHub could not be reached, so this is the catalog bundled with the VIAME installation.',
  };
}

async function getCatalog(settings: Settings): Promise<AddonCatalog & { csvPath: string }> {
  if (!settings.viamePath) throw new Error('Configure the VIAME installation in Settings first.');
  const installDir = path.resolve(settings.viamePath);
  const loaded = await loadCatalog(installDir);
  return {
    installDir,
    csvPath: loaded.csvPath,
    addons: loaded.addons,
    catalogSource: loaded.source,
    catalogNotice: loaded.notice,
    installerAvailable: await fs.pathExists(path.join(installDir, 'configs', 'add_ons.py')),
    readOnly: settings.readonlyMode,
    job: job ? { ...job } : null,
  };
}

export async function getAddons(settings: Settings): Promise<AddonCatalog> {
  const catalog: AddonCatalog & { csvPath?: string } = await getCatalog(settings);
  delete catalog.csvPath;
  return catalog;
}

const ELEVATION_REQUEST = 'Requesting administrator permission from Windows…\n';
const permissionFailure = (message: string) => /EACCES|EPERM|PermissionError|permission denied|access (?:is )?denied|WinError 5/i.test(message);

/** Probe actual writes, since Windows ACLs are not reliably represented by access(W_OK). */
async function checkWritable(installDir: string) {
  await Promise.all([installDir, path.join(installDir, 'configs', 'pipelines')].map(async (directory) => {
    if (!(await fs.pathExists(directory))) return;
    const probe = await fs.mkdtemp(path.join(directory, '.dive-write-check-'));
    await fs.remove(probe);
  }));
}

export function progressOutput(jobState: AddonJob) {
  const current = jobState;
  let pending = '';
  const line = (value: string) => {
    const prefix = 'VIAME_ADDON_PROGRESS ';
    if (value.startsWith(prefix)) {
      try {
        const event = JSON.parse(value.slice(prefix.length));
        if (['download', 'verify', 'install'].includes(event.phase)) {
          current.phase = event.phase;
          const percent = typeof event.done === 'number' && typeof event.total === 'number' && event.total > 0
            ? Math.max(0, Math.min(100, (100 * event.done) / event.total)) : undefined;
          if (event.phase === 'download') {
            current.downloadProgress = percent;
            current.downloadBytes = event.done;
            current.downloadTotalBytes = event.total;
          }
          if (event.phase === 'install') current.installProgress = percent;
          if (event.phase === 'verify' && !current.localArchive) current.downloadProgress = 100;
          return;
        }
      } catch { /* Retain malformed output in the log for diagnosis. */ }
    }
    // The installer prints the source URL on an indented line of its own. Keep
    // it on the "Downloading" line so the pair reads as one wrapping sentence.
    if (/^\s+from\s/.test(value) && /(?:^|\n)Downloading [^\n]*\n$/.test(current.log)) {
      current.log = `${current.log.slice(0, -1)} ${value.trim()}\n`.slice(-65536);
      return;
    }
    if (value.startsWith('Downloading ')) current.phase = 'download';
    if (value.startsWith('Installing ')) {
      current.phase = 'install';
      if (!current.localArchive) current.downloadProgress = 100;
    }
    current.log = (`${current.log + value}\n`).slice(-65536);
  };
  return {
    append(data: Buffer) {
      pending += data.toString();
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      lines.forEach(line);
      // Do not allow an installer that never writes a newline to grow memory indefinitely.
      if (pending.length > 65536) { line(pending.slice(-65536)); pending = ''; }
    },
    flush() { if (pending) line(pending); pending = ''; },
  };
}

/** Start one installation in the main process so navigating away does not stop it. */
export async function installAddon(
  settings: Settings,
  request: AddonInstallRequest,
  onInstalled?: () => unknown,
): Promise<AddonJob> {
  if (starting || job?.running) throw new Error('An add-on installation is already running.');
  if (settings.readonlyMode) throw new Error('Add-on installation is disabled in read-only mode.');
  if (!request || typeof request.name !== 'string' || !request.name
      || (request.archive !== undefined && typeof request.archive !== 'string')) throw new Error('Invalid add-on installation request.');
  starting = true;
  cancelDuringStart = false;
  let cleanupJob = () => {};
  try {
    const catalog = await getCatalog(settings);
    const addon = catalog.addons.find((item) => item.name === request.name);
    if (!addon || addon.name.startsWith('-')) throw new Error('Unknown add-on. Refresh the catalog and try again.');
    if (!catalog.installerAvailable) throw new Error('Update VIAME to a version that includes configs/add_ons.py.');
    // Files already in place are simply replaced; the installer backs each
    // one up and restores it if the install is interrupted.
    const args = [
      '-u', path.join(catalog.installDir, 'configs', 'add_ons.py'),
      '--install-dir', catalog.installDir, '--csv', catalog.csvPath,
      'install', addon.name, '--force',
    ];
    if (request.archive) {
      const archive = path.resolve(request.archive);
      if (!(await fs.stat(archive)).isFile()) throw new Error('Choose a downloaded ZIP file.');
      args.push('--from-file', archive);
    }
    const bundled = path.join(catalog.installDir, 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
    const fallback = process.platform === 'win32' ? 'python' : 'python3';
    const python = (await fs.pathExists(bundled)) ? bundled : fallback;
    let elevate = false;
    try { await checkWritable(catalog.installDir); } catch (error) {
      if (!permissionFailure(String(error))) throw error;
      if (process.platform !== 'win32') throw new Error('Permission denied: DIVE cannot write to this VIAME installation. Ask an administrator to grant write access or choose a writable installation in Settings.');
      elevate = true;
    }
    const current: AddonJob = {
      name: addon.name,
      installDir: catalog.installDir,
      running: true,
      log: '',
      phase: request.archive ? 'verify' : 'download',
      localArchive: !!request.archive,
      canCancel: true,
    };
    const cancelDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-addon-cancel-'));
    const requestFile = path.join(cancelDirectory, 'cancel');
    cancelFile = requestFile;
    job = current;
    const cleanup = () => {
      if (cancelFile === requestFile) cancelFile = undefined;
      if (cancelDirectory) fs.remove(cancelDirectory).catch(() => { /* A stale cancellation file cannot affect another job. */ });
    };
    cleanupJob = cleanup;
    const runner = path.join(cancelDirectory, 'runner.py');
    await fs.writeFile(runner, addonRunner);
    if (addon.marker && addon.md5) {
      // The installer refuses an archive that does not match this MD5, so success means it is what was installed.
      await fs.writeJSON(path.join(cancelDirectory, 'record.json'), {
        file: installRecordsPath(catalog.installDir),
        name: addon.name,
        md5: addon.md5,
        marker: markerPath(catalog.installDir, addon.marker),
      });
    }
    args.splice(1, 0, runner);
    if (cancelDuringStart) {
      current.running = false;
      current.cancelRequested = true;
      current.cancelled = true;
      cleanup();
      return { ...current };
    }
    const output = progressOutput(current);
    const failed = (error: Error) => { output.flush(); current.running = false; current.error = error.message; cleanup(); };
    const finish = (code: number | null) => {
      output.flush();
      current.running = false;
      cleanup();
      if (current.error) return;
      if (code === 130 && current.cancelRequested) {
        current.cancelled = true;
      } else if (code === 0) {
        current.phase = 'complete'; current.installProgress = 100;
        if (!current.localArchive) current.downloadProgress = 100;
        // Let the caller pick up what the pack added; never fail the install over it.
        if (onInstalled) {
          Promise.resolve().then(onInstalled).catch((error) => {
            console.warn(`[Add-ons] Follow-up after installing ${current.name} failed:`, error);
          });
        }
      } else if (!current.error) {
        if (code === 1223) current.error = 'Administrator permission was canceled. Try again and approve the Windows permission prompt.';
        else {
          const attemptLog = current.log.split(ELEVATION_REQUEST).pop() || '';
          const details = attemptLog.trim().split('\n').slice(-8).join('\n');
          current.error = permissionFailure(details)
            ? `Permission denied while installing this pack. Check write access to ${current.installDir}.\n${details}`
            : `Installation failed (exit ${code ?? 'unknown'}). ${details || 'The installer could not be started or did not report a reason.'}`;
        }
      }
    };
    const elevated = () => {
      current.elevated = true; current.phase = 'elevation'; current.running = true;
      current.log += ELEVATION_REQUEST;
      runElevatedInstaller(python, args, catalog.installDir, output.append, requestFile).then(finish, failed);
    };
    if (elevate) elevated();
    else {
      const child = observeChild(spawn(python, args, {
        cwd: catalog.installDir,
        shell: false,
        windowsHide: true,
        env: {
          ...process.env, PYTHONUNBUFFERED: '1', VIAME_ADDON_PROGRESS: '1', VIAME_ADDON_CANCEL_FILE: requestFile || '',
        },
      }));
      child.stdout?.on('data', output.append);
      child.stderr?.on('data', output.append);
      child.on('error', failed);
      child.on('close', (code) => {
        output.flush();
        if (code !== 0 && process.platform === 'win32' && !current.error && !current.cancelRequested && permissionFailure(current.log)
            && !/rollback incomplete/i.test(current.log)) elevated();
        else finish(code);
      });
    }
    return { ...current };
  } catch (error) {
    cleanupJob();
    if (job?.running) {
      job.running = false;
      job.error = (error as Error).message;
    }
    throw error;
  } finally {
    starting = false;
  }
}
