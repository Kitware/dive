/**
 * File access for the pipeline editor: read a pipe with its includes, save
 * edits in place (keeping the unedited original so it can be restored), save
 * an edited pipe as a new user pipeline, and list stages that can be added.
 */
/* eslint-disable no-await-in-loop, no-continue, no-restricted-syntax */
import crypto from 'crypto';
import npath from 'path';
import fs from 'fs-extra';
import type { Pipe } from 'dive-common/apispec';
import {
  buildEditorModel,
  extractProcessBody,
  hasTracker,
  parsePipe,
  PipeSource,
  relocatePipe,
  Relocation,
  TRACKER_INPUT_PORTS,
} from 'dive-common/pipelineEditor/pipeText';
import {
  flattenPipe, multiCameraFileName, toMultiCamera, userPipelineType,
} from 'dive-common/pipelineEditor/multiCamera';
import type {
  ConvertPipelineArgs, PipelineComponent, PipelineComponents, PipelineSourceBundle, SavePipelineCopyArgs,
} from 'dive-common/pipelineEditor/types';
import { PipelinesFolderName, Settings } from 'platform/desktop/constants';

const PipelineRelativeDir = 'configs/pipelines';
/** Dot-prefixed so the trained-pipeline scan skips it. */
const OriginalsFolderName = '.pipeline_editor_originals';
const InstallToken = '$ENV{VIAME_INSTALL}';

const builtinDir = (settings: Settings) => npath.resolve(settings.viamePath, PipelineRelativeDir);
const userDir = (settings: Settings) => npath.resolve(settings.dataPath, PipelinesFolderName);

function isInside(parent: string, child: string): boolean {
  const relative = npath.relative(parent, child);
  return !!relative && !relative.startsWith('..') && !npath.isAbsolute(relative);
}

const posix = (value: string) => value.replace(/\\/g, '/');

/** Absolute path of a pipeline, refusing anything outside the two pipeline folders. */
function resolvePipePath(settings: Settings, pipe: Pipe): { path: string; builtin: boolean } {
  // The user's own pipelines are listed by absolute path, shipped ones by file name.
  const builtin = !npath.isAbsolute(pipe.pipe);
  const path = builtin ? npath.resolve(builtinDir(settings), pipe.pipe) : npath.resolve(pipe.pipe);
  if (!isInside(builtin ? builtinDir(settings) : userDir(settings), path) || !path.endsWith('.pipe')) {
    throw new Error(`${pipe.pipe} is not an editable pipeline`);
  }
  return { path, builtin };
}

function resolveIncludePath(settings: Settings, fromFile: string, target: string): string | null {
  const expanded = target.split(InstallToken).join(posix(npath.resolve(settings.viamePath)));
  if (expanded.includes('$')) return null;
  return npath.resolve(npath.dirname(fromFile), expanded);
}

async function readSource(settings: Settings, path: string, text: string, seen: Set<string>): Promise<PipeSource> {
  const includes: PipeSource['includes'] = {};
  for (const include of parsePipe(text).includes) {
    const resolved = resolveIncludePath(settings, path, include.path);
    includes[include.path] = null;
    if (resolved && !seen.has(resolved)) {
      try {
        const childText = await fs.readFile(resolved, 'utf-8');
        includes[include.path] = await readSource(settings, resolved, childText, new Set([...seen, resolved]));
      } catch {
        // Left null: the editor reports the include as unreadable.
      }
    }
  }
  return { path, text, includes };
}

/**
 * Resolve the includes of pipe text as if it were saved at `path`. The editor
 * calls this after an edit adds an include, before anything is written.
 */
export async function resolvePipelineText(settings: Settings, pipe: Pipe, text: string): Promise<PipeSource> {
  const { path } = resolvePipePath(settings, pipe);
  return readSource(settings, path, text, new Set([path]));
}

const sha = (text: string) => crypto.createHash('sha1').update(text).digest('hex');

function originalPaths(settings: Settings, path: string) {
  const base = npath.join(userDir(settings), OriginalsFolderName, sha(npath.resolve(path)));
  return { original: `${base}.pipe`, state: `${base}.json` };
}

/**
 * The kept original, if it still describes the file. When the file no longer
 * matches what the editor last wrote (a reinstall or a hand edit replaced it),
 * the original is stale and is discarded rather than offered for restore.
 */
async function currentOriginal(settings: Settings, path: string, text: string): Promise<string | null> {
  const { original, state } = originalPaths(settings, path);
  try {
    const { savedHash, previousHash } = await fs.readJson(state);
    if ([savedHash, previousHash].includes(sha(text))) {
      const kept = await fs.readFile(original, 'utf-8');
      if (kept !== text) return kept;
    }
  } catch {
    return null;
  }
  await Promise.all([fs.remove(original), fs.remove(state)]);
  return null;
}

async function isWritable(path: string): Promise<boolean> {
  try {
    await fs.access(path, fs.constants.W_OK);
    await fs.access(npath.dirname(path), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

async function writeAtomic(path: string, text: string) {
  let target = path;
  let mode: number | undefined;
  try {
    // Write through a symlink rather than replacing it with a regular file.
    target = await fs.realpath(path);
    ({ mode } = await fs.stat(target));
  } catch {
    // A new file.
  }
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, text, 'utf-8');
    if (mode !== undefined) await fs.chmod(temp, mode);
    await fs.rename(temp, target);
  } catch (err) {
    await fs.remove(temp);
    throw err;
  }
}

export async function loadPipelineSource(settings: Settings, pipe: Pipe): Promise<PipelineSourceBundle> {
  const { path, builtin } = resolvePipePath(settings, pipe);
  const text = await fs.readFile(path, 'utf-8');
  return {
    path,
    source: await readSource(settings, path, text, new Set([path])),
    writable: await isWritable(path),
    hasOriginal: (await currentOriginal(settings, path, text)) !== null,
    builtin,
  };
}

/** Save edits over the pipeline's own file, keeping the first unedited version. */
export async function savePipelineSource(settings: Settings, pipe: Pipe, text: string): Promise<PipelineSourceBundle> {
  const { path } = resolvePipePath(settings, pipe);
  const previous = await fs.readFile(path, 'utf-8');
  const { original, state } = originalPaths(settings, path);
  const kept = (await currentOriginal(settings, path, previous)) ?? previous;
  if (kept === text) {
    // Edited back to the original: nothing left to restore.
    await writeAtomic(path, text);
    await Promise.all([fs.remove(original), fs.remove(state)]);
  } else {
    await fs.ensureDir(npath.dirname(original));
    if (kept === previous) {
      await fs.writeFile(original, kept, 'utf-8');
    }
    // Recorded before the pipe is replaced, with the hash of either outcome,
    // so a failed or interrupted replace still leaves the original restorable.
    await writeAtomic(state, JSON.stringify({ path, savedHash: sha(text), previousHash: sha(previous) }));
    await writeAtomic(path, text);
  }
  return loadPipelineSource(settings, pipe);
}

export async function restorePipelineSource(settings: Settings, pipe: Pipe): Promise<PipelineSourceBundle> {
  const { path } = resolvePipePath(settings, pipe);
  const kept = await currentOriginal(settings, path, await fs.readFile(path, 'utf-8'));
  if (kept === null) {
    throw new Error('No original is kept for this pipeline');
  }
  const { original, state } = originalPaths(settings, path);
  await writeAtomic(path, kept);
  await Promise.all([fs.remove(original), fs.remove(state)]);
  return loadPipelineSource(settings, pipe);
}

/** How pipe text read from `fromFile` must change to work from another folder. */
function relocationFrom(settings: Settings, fromFile: string): Relocation {
  const dir = npath.dirname(fromFile);
  const fixed = (value: string) => value.startsWith('$') || npath.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value);
  return {
    resolvePath: (value) => (fixed(value) ? value : posix(npath.resolve(dir, value))),
    resolveInclude: (target) => {
      if (fixed(target)) return target;
      const resolved = npath.resolve(dir, target);
      return isInside(builtinDir(settings), resolved)
        ? `${InstallToken}/${PipelineRelativeDir}/${posix(npath.relative(builtinDir(settings), resolved))}`
        : posix(resolved);
    },
  };
}

/**
 * Save edited pipe text as a new pipeline in the user's pipeline folder,
 * leaving the pipeline it was made from untouched. Model files are not
 * copied: the new pipe refers to them where they already are.
 */
export async function savePipelineCopy(settings: Settings, args: SavePipelineCopyArgs): Promise<Pipe> {
  const { path } = resolvePipePath(settings, args.pipe);
  const text = relocatePipe(args.text, relocationFrom(settings, path));
  const model = buildEditorModel(await readSource(settings, path, args.text, new Set([path])));
  return writeUserPipeline(settings, args.name, hasTracker(model) ? 'tracker.pipe' : 'detector.pipe', text);
}

/** Write pipe text as a new pipeline folder of the user's, refusing to replace one. */
async function writeUserPipeline(settings: Settings, rawName: string, fileName: string, text: string): Promise<Pipe> {
  const name = rawName.trim();
  if (!name || name.startsWith('.') || /[\\/:*?"<>|]/.test(name)) {
    throw new Error('Enter a name without path or special characters');
  }
  const folder = npath.join(userDir(settings), name);
  if (await fs.pathExists(folder)) {
    throw new Error(`A pipeline named "${name}" already exists`);
  }
  await fs.ensureDir(folder);
  await fs.writeFile(npath.join(folder, fileName), text, 'utf-8');
  const kind = fileName.match(/(detector|tracker)\.pipe$/)?.[1];
  return {
    name: kind ? `${name} ${kind}` : name,
    type: userPipelineType(fileName),
    pipe: npath.join(folder, fileName),
  };
}

/**
 * Save a stereo or multi-camera version of a single-camera pipeline as a new
 * pipeline of the user's. The result is one self-contained file: included
 * files are written into it, since each camera needs its own copy of every
 * stage they declare.
 */
export async function convertPipeline(settings: Settings, args: ConvertPipelineArgs): Promise<Pipe> {
  const { path } = resolvePipePath(settings, args.pipe);
  const source = await readSource(settings, path, args.text, new Set([path]));
  const flat = flattenPipe(source, (file) => relocationFrom(settings, file));
  const text = toMultiCamera(flat, {
    layout: args.layout,
    pairing: args.pairing,
    title: args.name.trim(),
    sourceName: args.pipe.name,
  });
  const tracks = parsePipe(flat).sections.some((section) => section.processType === 'write_object_track');
  return writeUserPipeline(settings, args.name, multiCameraFileName(args.layout, tracks), text);
}

function headerField(text: string, field: string): string {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^#\\s*${field}:`, 'i').test(line));
  if (start < 0) return '';
  const parts = [lines[start].replace(new RegExp(`^#\\s*${field}:\\s*`, 'i'), '')];
  for (let i = start + 1; i < lines.length; i += 1) {
    const continuation = lines[i].match(/^#\s+(\S.*)$/);
    if (!continuation || /^#\s*(=+|\w[\w ]*:)/.test(lines[i])) break;
    parts.push(continuation[1]);
  }
  return parts.join(' ').trim();
}

async function pipeFilesIn(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.pipe'))
      .map((entry) => npath.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

async function userPipeFiles(settings: Settings): Promise<string[]> {
  let folders: string[] = [];
  try {
    folders = (await fs.readdir(userDir(settings))).filter((name) => !name.startsWith('.'));
  } catch {
    return [];
  }
  const files = await Promise.all(folders.map((name) => pipeFilesIn(npath.join(userDir(settings), name))));
  return files.flat().filter((file) => !npath.basename(file).startsWith('embedded_'));
}

/** `refine_detections` implementations that assign class scores to detections. */
const CLASSIFIER_REFINERS = ['netharn', 'svm', 'svm_refine'];

/**
 * Stages that can be added to a pipeline: the shared tracker includes VIAME
 * ships, trackers from the user's own pipelines, and detection classifiers
 * from any pipeline. Trackers and classifiers taken from a pipeline are copied
 * as process blocks with their model paths made absolute.
 */
export async function listPipelineComponents(settings: Settings): Promise<PipelineComponents> {
  const trackers: PipelineComponent[] = [];
  const classifiers: PipelineComponent[] = [];

  const common = (await pipeFilesIn(builtinDir(settings)))
    .filter((file) => /^common_.*tracker.*\.pipe$/.test(npath.basename(file)));
  for (const file of common) {
    const text = await fs.readFile(file, 'utf-8');
    const model = buildEditorModel(await readSource(settings, file, text, new Set([file])));
    const tracker = model.sections.find((section) => section.kind === 'process' && section.name === 'tracker');
    if (tracker?.processType && tracker.processType in TRACKER_INPUT_PORTS) {
      const name = npath.basename(file);
      const extraInputs = model.sections
        .filter((section) => section.processType === 'stabilize_image')
        .flatMap((section) => (['timestamp', 'image'] as const)
          .map((role) => ({ role, to: `${section.name}.${role}` })));
      trackers.push({
        id: `include:${name}`,
        // Fall back to the file name for the placeholder title some shared pipes carry.
        label: headerField(text, 'Title').replace(/^(Common\s*-\s*|Pipeline nodes$)/i, '')
          || name.replace(/^common_|\.pipe$/g, '').replace(/_/g, ' '),
        description: headerField(text, 'Description'),
        include: `${InstallToken}/${PipelineRelativeDir}/${name}`,
        processType: tracker.processType,
        ...(extraInputs.length ? { extraInputs } : {}),
      });
    }
  }

  // Many pipes carry the same classifier; offer each distinct one once.
  const seenBodies = new Set<string>();
  const sources = [
    ...(await userPipeFiles(settings)).map((file) => ({ file, user: true })),
    ...(await pipeFilesIn(builtinDir(settings))).map((file) => ({ file, user: false })),
  ];
  for (const { file, user } of sources) {
    let text: string;
    try {
      text = await fs.readFile(file, 'utf-8');
    } catch {
      continue;
    }
    const relocation = relocationFrom(settings, file);
    const label = user
      ? `${npath.basename(npath.dirname(file))} (${npath.basename(file)})`
      : npath.basename(file);
    parsePipe(text).sections.forEach((section) => {
      if (section.kind !== 'process' || !section.processType) return;
      const component = () => ({
        id: `copy:${file}:${section.name}`,
        description: `Copied from process "${section.name}" of ${file}`,
        body: extractProcessBody(text, section.name, relocation),
        processType: section.processType as string,
      });
      if (user && section.name === 'tracker' && section.processType === 'track_objects') {
        trackers.push({ ...component(), label });
      } else if (section.processType === 'refine_detections') {
        const refiner = section.entries.find((entry) => entry.key === 'refiner:type')?.value ?? '';
        if (!CLASSIFIER_REFINERS.includes(refiner)) return;
        const candidate = component();
        const signature = candidate.body.map((line) => line.trim()).join('\n');
        if (seenBodies.has(signature)) return;
        seenBodies.add(signature);
        classifiers.push({ ...candidate, label: `${label}: ${section.name}` });
      }
    });
  }
  return { trackers, classifiers };
}
