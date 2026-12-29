import fs from 'fs-extra';
import os from 'os';
import npath from 'path';

import { DesktopJob, JobType, Settings } from 'platform/desktop/constants';
import { clearJobRecords, recordJobUpdate } from './jobRegistry';
import { deleteJobHistory, jobFromManifest, listJobHistory } from './jobHistory';
import { DiveJobManifestName } from './native/utils';

const settings: Settings = {
  version: 1,
  viamePath: '/opt/viame',
  dataPath: '',
  readonlyMode: false,
  nativeVideoPlayback: false,
  overrides: {},
};

function baseJob(overrides: Partial<DesktopJob> = {}): DesktopJob {
  return {
    key: 'job-key',
    command: 'viame run',
    workingDir: '',
    jobType: 'pipeline',
    pid: 42,
    title: 'Detect',
    args: { type: JobType.RunPipeline } as never,
    datasetIds: ['ds'],
    exitCode: 0,
    startTime: new Date('2026-01-01T00:00:00Z'),
    endTime: new Date('2026-01-01T01:00:00Z'),
    ...overrides,
  };
}

async function writeJob(dir: string, job: DesktopJob) {
  await fs.ensureDir(dir);
  await fs.writeJson(npath.join(dir, DiveJobManifestName), { ...job, workingDir: dir }, { spaces: 2 });
  await fs.writeFile(npath.join(dir, 'runlog.txt'), 'ok\n');
}

describe('jobHistory', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    clearJobRecords();
    tmpRoot = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-job-history-'));
    settings.dataPath = tmpRoot;
  });

  afterEach(async () => {
    clearJobRecords();
    await fs.remove(tmpRoot);
  });

  it('lists finished jobs from prior sessions, newest first', async () => {
    const older = npath.join(tmpRoot, 'DIVE_Jobs', 'older');
    const newer = npath.join(tmpRoot, 'DIVE_Jobs', 'newer');
    await writeJob(older, baseJob({
      key: 'older',
      startTime: new Date('2026-01-01T00:00:00Z'),
    }));
    await writeJob(newer, baseJob({
      key: 'newer',
      startTime: new Date('2026-01-02T00:00:00Z'),
    }));
    const found = await listJobHistory(settings);
    expect(found.map((j) => j.key)).toEqual(['newer', 'older']);
    expect(found[0].workingDir).toBe(newer);
  });

  it('skips jobs this session is already tracking', async () => {
    const dir = npath.join(tmpRoot, 'DIVE_Jobs', 'tracked');
    await writeJob(dir, baseJob({ key: 'tracked' }));
    recordJobUpdate({
      ...baseJob({
        key: 'tracked', workingDir: dir, exitCode: null, endTime: undefined,
      }),
      body: [],
    });
    expect(await listJobHistory(settings)).toEqual([]);
  });

  it('marks manifests without an end time as interrupted', () => {
    const job = jobFromManifest(
      baseJob({ endTime: undefined, exitCode: null }),
      '/jobs/run',
      new Date('2026-01-03T00:00:00Z'),
    );
    expect(job).toMatchObject({
      workingDir: '/jobs/run',
      interrupted: true,
      exitCode: -1,
      endTime: new Date('2026-01-03T00:00:00Z'),
    });
  });

  it('deletes working directories and forgets session records', async () => {
    const dir = npath.join(tmpRoot, 'DIVE_Jobs', 'gone');
    await writeJob(dir, baseJob({ key: 'gone' }));
    recordJobUpdate({ ...baseJob({ key: 'gone', workingDir: dir }), body: [] });
    await deleteJobHistory(settings, [{ key: 'gone', workingDir: dir }]);
    expect(await fs.pathExists(dir)).toBe(false);
    expect(await listJobHistory(settings)).toEqual([]);
  });

  it('refuses directories outside the jobs folder', async () => {
    const outside = npath.join(tmpRoot, 'DIVE_Projects', 'ds');
    await fs.ensureDir(outside);
    await expect(deleteJobHistory(settings, [{ key: 'x', workingDir: outside }]))
      .rejects.toThrow('not a job working directory');
    expect(await fs.pathExists(outside)).toBe(true);
  });
});
