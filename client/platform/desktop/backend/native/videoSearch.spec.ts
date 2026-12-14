import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { DesktopJobUpdate, JobType, Settings } from 'platform/desktop/constants';
import spawnIndexTool from './indexProcess';
import { OutputDrainMs } from './processManager';
import linux from './linux';
import * as common from './common';
import { createCustomWorkingDirectory } from './utils';
import * as videoSearch from './videoSearch';

vi.mock('./linux', () => ({ default: { validateViamePath: vi.fn(), getViameConstants: () => ({ setupScriptAbs: 'setup', shell: '/bin/bash', viameExe: 'viame' }) } }));
vi.mock('./windows', () => ({ default: {} }));
vi.mock('./common', () => ({ getValidatedProjectDir: vi.fn(), loadJsonConfig: vi.fn() }));
vi.mock('./utils', async (importOriginal) => ({
  ...await importOriginal<typeof import('./utils')>(),
  createCustomWorkingDirectory: vi.fn(),
  jobFileEchoMiddleware: (job: DesktopJobUpdate, update: (value: DesktopJobUpdate) => void) => (data: Buffer) => update({ ...job, body: [data.toString()] }),
  getBinaryPath: vi.fn(),
  spawnResult: vi.fn(),
}));
vi.mock('./indexProcess', () => ({ default: vi.fn() }));
let root: string;
let settings: Settings;
let updates: DesktopJobUpdate[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-index-job-'));
  settings = { viamePath: root, dataPath: root } as Settings;
  updates = [];
  vi.mocked(linux.validateViamePath).mockResolvedValue(true);
  vi.mocked(common.getValidatedProjectDir).mockResolvedValue({ datasetFileAbsPath: 'meta' } as never);
  vi.mocked(common.loadJsonConfig).mockResolvedValue({
    type: 'video', originalBasePath: '/video', originalVideoFile: 'fish.mp4', fps: 30,
  } as never);
  vi.mocked(createCustomWorkingDirectory).mockResolvedValue(root);
});
afterEach(async () => { await fs.remove(root); vi.clearAllMocks(); });
const args = { type: JobType.BuildSearchIndex as const, datasetId: 'fish', method: 'detections' as const };
/** What the index tool leaves behind after a successful build. */
const builtIndex = () => fs.outputFile(path.join(root, 'DIVE_SearchIndex/database/ITQ/itq.model.b256_i100_r0.mean_vec.npy'), '');
it('registers preparation immediately and keeps startup failures in history', async () => {
  vi.mocked(linux.validateViamePath).mockResolvedValue('Missing VIAME installation');
  const pending = videoSearch.buildIndex(settings, args, (update) => updates.push(update));
  expect(updates[0]).toMatchObject({
    jobType: 'indexing', pid: -1, datasetIds: ['fish'], exitCode: null,
  });
  const job = await pending;
  expect(job.exitCode).toBe(1);
  expect(job.endTime).toBeDefined();
  expect(updates.at(-1)?.body).toEqual(['ERROR: Missing VIAME installation']);
  expect(updates.at(-1)?.key).toBe(updates[0].key);
});
it('updates the same job with its process and finishes only after index metadata is saved', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 123, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
  });
  vi.mocked(spawnIndexTool).mockResolvedValue(child as never);
  const job = await videoSearch.buildIndex(settings, args, (update) => updates.push(update));
  expect(updates.at(-1)).toMatchObject({ key: updates[0].key, pid: 123, workingDir: root });
  expect(spawnIndexTool).toHaveBeenCalledWith(root, expect.anything(), [
    'add', '-v', '/video/fish.mp4', '--method', 'detections', '--database', 'database',
    '--backend', 'files', '--yes', '-install', root, '-frate', '30',
  ], path.join(root, 'DIVE_SearchIndex'));
  child.stdout.write('Extracting descriptors');
  child.stderr.write('Example diagnostic');
  expect(updates.flatMap((update) => update.body || [])).toContain('Extracting descriptors');
  expect(updates.flatMap((update) => update.body || [])).toContain('Example diagnostic');
  await builtIndex();
  child.emit('close', 0);
  await vi.waitFor(() => expect(job.endTime).toBeDefined());
  expect(updates.at(-1)?.exitCode).toBe(0);
  expect(await fs.pathExists(path.join(root, 'DIVE_SearchIndex/index_meta.json'))).toBe(true);
});

it('publishes one terminal update when the runner exits with an open output pipe', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 123, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
  });
  vi.mocked(spawnIndexTool).mockResolvedValue(child as never);
  const job = await videoSearch.buildIndex(settings, args, (update) => updates.push(update));
  const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
  vi.useFakeTimers();
  try {
    Object.assign(child, { exitCode: 7 });
    child.emit('exit', 7, null);
    expect(job.endTime).toBeUndefined();
    await vi.advanceTimersByTimeAsync(OutputDrainMs);
    expect(job.exitCode).toBe(7);
    expect(job.endTime).toBeDefined();
    child.emit('close', 7, null);
    expect(updates.filter((update) => update.endTime)).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    kill.mockRestore();
  }
});

it('fails a build that exits successfully without leaving a queryable index behind', async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 125, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
  });
  vi.mocked(spawnIndexTool).mockResolvedValue(child as never);
  const job = await videoSearch.buildIndex(settings, args, (update) => updates.push(update));
  await fs.outputFile(path.join(root, 'DIVE_SearchIndex/database/fish_descriptors.csv'), '');
  child.emit('close', 0);
  await vi.waitFor(() => expect(job.endTime).toBeDefined());
  expect(job.exitCode).toBe(1);
  expect(updates.flatMap((update) => update.body || [])).toContainEqual(
    expect.stringMatching(/^ERROR: The build finished without producing a search index\. No ITQ model .*Folder contents: fish_descriptors\.csv$/),
  );
  expect(await fs.pathExists(path.join(root, 'DIVE_SearchIndex/index_meta.json'))).toBe(false);
  const status = await videoSearch.getIndexStatus(settings, 'fish');
  expect(status).toMatchObject({ built: false, indexed: false, reason: expect.stringContaining('No ITQ model') });
});

it('explains a dataset the built index does not record', async () => {
  await builtIndex();
  await fs.writeJson(path.join(root, 'DIVE_SearchIndex/index_meta.json'), {
    version: 1, backend: 'files', streams: { other: { datasetId: 'other', method: 'detections', createdAt: '2024-01-01' } },
  });
  const status = await videoSearch.getIndexStatus(settings, 'fish');
  expect(status).toMatchObject({ built: true, indexed: false, reason: expect.stringContaining('fish is not recorded in') });
  expect(status.reason).toContain('recorded: other');
  expect((await videoSearch.getIndexStatus(settings, 'other')).reason).toBeUndefined();
});

it('indexes the first configured stereo camera and names it in the job log', async () => {
  vi.mocked(common.loadJsonConfig).mockResolvedValueOnce({
    multiCam: {
      cameras: { right: {}, left: {} }, cameraOrder: ['left', 'right'], defaultDisplay: 'right',
    },
  } as never);
  const child = Object.assign(new EventEmitter(), {
    pid: 124, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
  });
  vi.mocked(spawnIndexTool).mockResolvedValue(child as never);
  const job = await videoSearch.buildIndex(settings, args, (update) => updates.push(update));
  expect(common.getValidatedProjectDir).toHaveBeenLastCalledWith(settings, 'fish/left');
  expect(job.datasetIds).toEqual(['fish', 'fish/left']);
  expect(updates.flatMap((update) => update.body || [])).toContain('Indexing first camera: left (fish/left)');
  await builtIndex();
  child.emit('close', 0);
  await vi.waitFor(() => expect(job.endTime).toBeDefined());
  const metadata = await fs.readJson(path.join(root, 'DIVE_SearchIndex/index_meta.json'));
  expect(Object.values(metadata.streams)).toEqual([expect.objectContaining({ datasetId: 'fish/left' })]);
});

it('registers failures while closing the previous search session for the error pop-up', async () => {
  const job = await videoSearch.buildIndex(settings, args, (update) => updates.push(update), async () => { throw new Error('Could not close index'); });
  expect(job.exitCode).toBe(1);
  expect(updates.at(-1)?.body).toEqual(['ERROR: Could not close index']);
  expect(updates.at(-1)?.endTime).toBeDefined();
});

it('removes multicamera streams when the parent dataset id is deleted', async () => {
  const indexDir = path.join(root, 'DIVE_SearchIndex');
  await fs.ensureDir(path.join(indexDir, 'database'));
  await fs.writeJson(path.join(indexDir, 'index_meta.json'), {
    version: 1,
    backend: 'files',
    streams: {
      left: { datasetId: 'fish/left', method: 'detections', createdAt: '2024-01-01' },
      alone: { datasetId: 'other', method: 'detections', createdAt: '2024-01-01' },
    },
  });
  await fs.writeFile(path.join(indexDir, 'database', 'left.index'), 'x');
  await videoSearch.removeFromIndex(settings, 'fish');
  const metadata = await fs.readJson(path.join(indexDir, 'index_meta.json'));
  expect(Object.keys(metadata.streams)).toEqual(['alone']);
  expect(await fs.pathExists(path.join(indexDir, 'database', 'left.index'))).toBe(false);
});
