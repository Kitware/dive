/// <reference types="vitest/globals" />
/**
 * Job manifests are rewritten while job history and training resume read them, and a cancel
 * can rewrite one while the job's own exit handler does. Every read must see a whole file.
 */
import fs from 'fs-extra';
import os from 'os';
import npath from 'path';

import { DesktopJob, JobType } from 'platform/desktop/constants';
import { DiveJobManifestName, updateJobFilesOnCancel, writeJobManifest } from './utils';

function job(overrides: Partial<DesktopJob> = {}): DesktopJob {
  return {
    key: 'job1',
    command: 'viame run',
    jobType: 'pipeline',
    pid: 42,
    title: 'Pipeline',
    // A long manifest makes a partial write easy to catch.
    args: { type: JobType.RunPipeline, padding: 'x'.repeat(200_000) } as never,
    workingDir: '',
    datasetIds: ['ds'],
    exitCode: null,
    startTime: new Date(),
    ...overrides,
  };
}

let dir: string;
let manifest: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-manifest-'));
  manifest = npath.join(dir, DiveJobManifestName);
});

afterEach(async () => {
  await fs.remove(dir);
});

describe('writeJobManifest', () => {
  it('never shows a reader a partial manifest', async () => {
    await writeJobManifest(dir, job({ workingDir: dir }));
    let writing = true;
    const reads: Promise<number> = (async () => {
      let count = 0;
      while (writing) {
        // Throws on an empty or truncated file.
        // eslint-disable-next-line no-await-in-loop -- one read at a time, as job history does
        JSON.parse(await fs.readFile(manifest, 'utf-8'));
        count += 1;
        // eslint-disable-next-line no-await-in-loop
        await new Promise((resolve) => { setImmediate(resolve); });
      }
      return count;
    })();
    for (let i = 0; i < 20; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await writeJobManifest(dir, job({ workingDir: dir, exitCode: i }));
    }
    writing = false;
    expect(await reads).toBeGreaterThan(0);
    expect((await fs.readJson(manifest)).exitCode).toBe(19);
  });

  it('lets a cancel and a job end write at once, leaving one whole manifest', async () => {
    await writeJobManifest(dir, job({ workingDir: dir }));
    await Promise.all([
      updateJobFilesOnCancel(dir),
      writeJobManifest(dir, job({ workingDir: dir, exitCode: 0, endTime: new Date() })),
      writeJobManifest(dir, job({ workingDir: dir, exitCode: 1, endTime: new Date() })),
    ]);
    const written = await fs.readJson(manifest);
    expect(written.key).toBe('job1');
    expect((await fs.readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
