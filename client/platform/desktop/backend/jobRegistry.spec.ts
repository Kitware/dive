import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import type { WebContents } from 'electron';

import { DesktopJobUpdate, JobLogLineLimit, JobType } from 'platform/desktop/constants';
import {
  clearJobRecords, jobUpdater, listJobRecords, recordJobCancel, recordJobUpdate, trackJobUpdate,
} from './jobRegistry';
import { createLineSplitter } from './native/utils';

function update(overrides: Partial<DesktopJobUpdate> = {}): DesktopJobUpdate {
  return {
    key: 'job1',
    command: 'viame run',
    workingDir: '',
    jobType: 'pipeline',
    pid: 42,
    title: 'Pipeline',
    args: { type: JobType.RunPipeline } as never,
    datasetIds: ['ds'],
    exitCode: null,
    startTime: new Date(),
    body: [],
    ...overrides,
  };
}

function sender(destroyed = false) {
  return { isDestroyed: () => destroyed, send: vi.fn() } as unknown as WebContents & { send: ReturnType<typeof vi.fn> };
}

describe('jobRegistry', () => {
  beforeEach(() => clearJobRecords());

  it('keeps the latest job state and the end of its log', () => {
    recordJobUpdate(update({ body: ['first'] }));
    recordJobUpdate(update({ body: Array.from({ length: JobLogLineLimit + 5 }, (_, i) => `line ${i}`) }));
    const [record] = listJobRecords();
    expect(record.logs).toHaveLength(JobLogLineLimit);
    expect(record.logs[record.logs.length - 1]).toBe(`line ${JobLogLineLimit + 4}`);
    expect(record.totalLogLength).toBe(JobLogLineLimit + 6);
    expect(record.job).not.toHaveProperty('body');
  });

  it('keeps a recorded end when a later update repeats the start state', () => {
    const endTime = new Date();
    recordJobUpdate(update({ exitCode: 0, endTime }));
    recordJobUpdate(update({ body: ['late output'] }));
    expect(listJobRecords()[0].job).toMatchObject({ exitCode: 0, endTime });
  });

  it('keeps a cancel over the exit that follows it', () => {
    recordJobUpdate(update());
    recordJobCancel(update());
    recordJobUpdate(update({ exitCode: null, endTime: new Date() }));
    expect(listJobRecords()[0].job).toMatchObject({ cancelledJob: true, exitCode: -1 });
  });

  it('cancels the process the job is running now, not the one the window knew', () => {
    recordJobUpdate(update({ pid: 42 }));
    recordJobUpdate(update({ pid: 43 }));
    expect(recordJobCancel(update({ pid: 42 }))).toBe(43);
  });

  it('records updates even when the window is gone', () => {
    const gone = sender(true);
    jobUpdater(gone)(update({ body: ['still running'] }));
    expect(gone.send).not.toHaveBeenCalled();
    expect(listJobRecords()[0].logs).toEqual(['still running']);
  });

  it('finalizes the manifest when a job ends, keeping an earlier cancel', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-registry-'));
    try {
      const manifest = path.join(dir, 'dive_job_manifest.json');
      const send = jobUpdater(sender());
      await fs.writeJson(manifest, update({ workingDir: dir }));
      send(update({ workingDir: dir, exitCode: 3, endTime: new Date() }));
      await vi.waitFor(async () => expect((await fs.readJson(manifest)).exitCode).toBe(3));
      expect(await fs.readJson(manifest)).not.toHaveProperty('body');

      await fs.writeJson(manifest, { ...update({ workingDir: dir }), cancelledJob: true, exitCode: -1 });
      send(update({ workingDir: dir, exitCode: null, endTime: new Date() }));
      // Wait for the second write (it adds endTime); a fixed sleep could read it half-written.
      await vi.waitFor(async () => expect(await fs.readJson(manifest)).toMatchObject({
        cancelledJob: true, exitCode: -1, endTime: expect.any(String),
      }));
    } finally {
      await fs.remove(dir);
    }
  });
});

it('keeps the launched command in the manifest when a conversion ends the job', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-registry-'));
  try {
    const manifest = path.join(dir, 'dive_job_manifest.json');
    await fs.writeJson(manifest, update({ workingDir: dir }));
    trackJobUpdate(update({
      workingDir: dir, jobType: 'conversion', command: 'ffmpeg', exitCode: 0, endTime: new Date(),
    }));
    await vi.waitFor(async () => expect(await fs.readJson(manifest)).toMatchObject({
      jobType: 'pipeline', command: 'viame run', exitCode: 0, endTime: expect.any(String),
    }));
  } finally {
    await fs.remove(dir);
    clearJobRecords();
  }
});

describe('createLineSplitter', () => {
  it('joins a line split across chunks', () => {
    const splitter = createLineSplitter();
    expect(splitter.push('hel')).toEqual([]);
    expect(splitter.push('lo\nwor')).toEqual(['hello']);
    expect(splitter.flush()).toEqual(['wor']);
  });

  it('passes on progress redraws at most once per interval', () => {
    let clock = 0;
    const splitter = createLineSplitter(() => clock);
    expect(splitter.push('\r 1%\r 2%\r 3%')).toEqual([' 2%']);
    clock = 500;
    expect(splitter.push('\r 4%\r 5%')).toEqual([]);
    clock = 1500;
    expect(splitter.push('\r 6%\r 7%')).toEqual([' 6%']);
    expect(splitter.push('\r100%\n')).toEqual(['100%']);
  });

  it('treats a CRLF split across chunks as one line ending', () => {
    const splitter = createLineSplitter();
    expect(splitter.push('one\r')).toEqual([]);
    expect(splitter.push('\ntwo\r\n')).toEqual(['one', 'two']);
  });
});
