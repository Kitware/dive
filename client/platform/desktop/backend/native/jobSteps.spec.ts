import fs from 'fs-extra';
import os from 'os';
import path from 'path';

import { stereoPipelineMarker } from 'dive-common/constants';
import { DesktopJobUpdate, JobType, Settings } from 'platform/desktop/constants';
import { clearJobRecords, recordJobCancel, recordJobUpdate } from '../jobRegistry';
import * as common from './common';
import { convertMedia } from './mediaJobs';
import { runPipeline } from './viame';

vi.mock('./common', () => ({ getValidatedProjectDir: vi.fn(), loadJsonConfig: vi.fn() }));
vi.mock('platform/desktop/backend/rendererMessages', () => ({ sendToRenderer: vi.fn() }));

const Pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let root: string;
let settings: Settings;
let updates: DesktopJobUpdate[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-job-steps-'));
  settings = { viamePath: root, dataPath: root } as Settings;
  updates = [];
});
afterEach(async () => {
  clearJobRecords();
  await fs.remove(root);
});

it('ends the job of a pipeline that fails while its inputs are prepared', async () => {
  vi.mocked(common.getValidatedProjectDir).mockResolvedValue({ datasetFileAbsPath: 'meta' } as never);
  vi.mocked(common.loadJsonConfig).mockResolvedValue({
    id: 'fish', type: 'image-sequence', originalBasePath: root, originalImageFiles: ['a.png'], fps: 1,
  } as never);
  const args = {
    type: JobType.RunPipeline,
    datasetId: 'fish',
    pipeline: { name: 'measure', pipe: 'measure.pipe', type: stereoPipelineMarker },
  } as never;
  await expect(runPipeline(
    settings,
    args,
    (update) => updates.push(update),
    async () => true,
    { setupScriptAbs: 'true', viameExe: 'viame', shell: '/bin/bash' } as never,
  )).rejects.toThrow('multicam pipeline on non multicam data');
  expect(updates[0]).toMatchObject({ pid: -1, exitCode: null });
  expect(updates.at(-1)).toMatchObject({
    key: updates[0].key, exitCode: 1, endTime: expect.any(Date),
  });
});

it('does not convert the remaining files once the job is cancelled', async () => {
  const mediaList = await Promise.all([0, 1, 2].map(async (i): Promise<[string, string]> => {
    const source = path.join(root, `${i}.png`);
    await fs.writeFile(source, Buffer.from(Pixel, 'base64'));
    return [source, path.join(root, `out${i}.png`)];
  }));
  await fs.mkdir(path.join(root, 'DIVE_Jobs'));
  const onComplete = vi.fn();
  const onFail = vi.fn();
  await convertMedia(settings, {
    type: JobType.Conversion, meta: { id: 'fish', name: 'fish', type: 'image-sequence' }, mediaList,
  } as never, (update) => {
    recordJobUpdate(update);
    updates.push(update);
    // Canceled too late to stop the first process.
    if (updates.length === 1) recordJobCancel(update);
  }, onComplete, onFail);
  await vi.waitFor(() => expect(updates.at(-1)?.endTime).toBeDefined(), { timeout: 10_000 });
  expect(await fs.pathExists(mediaList[0][1])).toBe(true);
  expect(await fs.pathExists(mediaList[1][1])).toBe(false);
  expect(onComplete).not.toHaveBeenCalled();
  expect(onFail).toHaveBeenCalledTimes(1);
}, 15_000);
