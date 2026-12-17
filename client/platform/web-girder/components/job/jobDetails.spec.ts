import {
  buildLogDownload, describeJob, describeProgress, findFirstError, formatDuration, formatSince,
  jobTimes, redactParams,
} from './jobDetails';

describe('describeProgress', () => {
  it('is null without a total or message', () => {
    expect(describeProgress(undefined)).toBeNull();
    expect(describeProgress({ current: 3, total: 0 })).toBeNull();
  });

  it('shows the message and counts', () => {
    expect(describeProgress({ current: 5, total: 20, message: 'Frames' })).toEqual({
      percent: 25, label: 'Frames — 5 / 20 (25%)',
    });
  });

  it('is indeterminate with only a message', () => {
    expect(describeProgress({ message: 'Uploading' })).toEqual({ percent: null, label: 'Uploading' });
  });
});

describe('findFirstError', () => {
  it('returns a traceback through its exception line', () => {
    const log = [
      'starting',
      'Traceback (most recent call last):',
      '  File "a.py", line 1, in <module>',
      '    run()',
      'ValueError: bad input',
      'cleanup done',
      '',
    ].join('\n');
    const excerpt = findFirstError(log);
    expect(excerpt?.start).toBe(log.indexOf('Traceback'));
    expect(excerpt?.text).toBe([
      'Traceback (most recent call last):',
      '  File "a.py", line 1, in <module>',
      '    run()',
      'ValueError: bad input',
    ].join('\n'));
  });

  it('keeps chained tracebacks together', () => {
    const log = [
      'Traceback (most recent call last):',
      '  x',
      'KeyError: 1',
      '',
      'During handling of the above exception, another exception occurred:',
      '',
      'Traceback (most recent call last):',
      '  y',
      'RuntimeError: wrapped',
      'after',
    ].join('\n');
    expect(findFirstError(log)?.text.endsWith('RuntimeError: wrapped')).toBe(true);
  });

  it('returns an error line with context when it comes before any traceback', () => {
    const lines = ['a', 'b', 'c', 'd', 'kwiver ERROR: no weights', 'e'];
    const log = `${lines.join('\n')}\nTraceback (most recent call last):\nX: y\n`;
    const excerpt = findFirstError(log);
    expect(excerpt?.start).toBe(log.indexOf('kwiver ERROR'));
    expect(excerpt?.text.startsWith('b\nc\nd\nkwiver ERROR')).toBe(true);
  });

  it('ignores lowercase mentions of error', () => {
    expect(findFirstError('no errors found\nerror_rate=0\n')).toBeNull();
  });

  it('caps long tracebacks, keeping the end', () => {
    const frames = Array.from({ length: 100 }, (_, i) => `  frame ${i}`);
    const log = ['Traceback (most recent call last):', ...frames, 'OSError: disk'].join('\n');
    const lines = findFirstError(log)?.text.split('\n') || [];
    expect(lines).toHaveLength(60);
    expect(lines[1]).toBe('…');
    expect(lines[lines.length - 1]).toBe('OSError: disk');
  });
});

describe('jobTimes', () => {
  const created = '2026-01-01T00:00:00Z';
  it('splits queue wait from run time', () => {
    const job = {
      _id: 'j',
      status: 3,
      created,
      timestamps: [
        { status: 1, time: '2026-01-01T00:00:05Z' },
        { status: 2, time: '2026-01-01T00:00:10Z' },
        { status: 3, time: '2026-01-01T00:01:10Z' },
      ],
    };
    expect(jobTimes(job)).toEqual({ queuedMs: 10_000, runMs: 60_000 });
  });

  it('counts a running job up to now', () => {
    const job = {
      _id: 'j', status: 2, created, timestamps: [{ status: 2, time: '2026-01-01T00:00:10Z' }],
    };
    expect(jobTimes(job, Date.parse('2026-01-01T00:00:40Z'))).toEqual({ queuedMs: 10_000, runMs: 30_000 });
  });

  it('counts the wait of a job canceled before it started', () => {
    const job = {
      _id: 'j', status: 5, created, timestamps: [{ status: 5, time: '2026-01-01T00:20:00Z' }],
    };
    expect(jobTimes(job, Date.parse('2026-01-02T00:00:00Z'))).toEqual({ queuedMs: 1_200_000, runMs: null });
  });

  it('counts a queued job as waiting', () => {
    const job = { _id: 'j', status: 1, created };
    expect(jobTimes(job, Date.parse('2026-01-01T00:00:07Z'))).toEqual({ queuedMs: 7_000, runMs: null });
  });
});

describe('formatDuration', () => {
  it('formats seconds, minutes and hours', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(4_000)).toBe('4s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_720_000)).toBe('1h 2m');
  });
});

describe('formatSince', () => {
  const now = Date.parse('2026-01-02T03:00:00Z');
  it('formats hours and minutes since a time', () => {
    expect(formatSince('2026-01-02T02:55:30Z', now)).toBe('0:04');
    expect(formatSince('2026-01-01T00:20:00Z', now)).toBe('26:40');
  });

  it('is null without a valid time', () => {
    expect(formatSince(undefined, now)).toBeNull();
    expect(formatSince('not a date', now)).toBeNull();
  });
});

describe('describeJob', () => {
  it('summarizes a pipeline job and links its dataset', () => {
    const result = describeJob({
      _id: 'j',
      status: 2,
      dataset_id: 'ds1',
      params: {
        pipeline: { name: 'tracker', type: 'tracker' },
        input_type: 'video',
        multicam_cameras: [{ name: 'left' }, { name: 'right' }],
        runtime_params: { frameRange: [10, 20] },
        user_login: 'alice',
      },
    });
    expect(result.kind).toBe('pipeline');
    expect(result.rows).toEqual(expect.arrayContaining([
      { label: 'Pipeline', value: 'tracker' },
      { label: 'Cameras', value: 'left, right' },
      { label: 'Frame range', value: '10–20' },
      { label: 'Started by', value: 'alice' },
    ]));
    expect(result.links).toEqual([{ label: 'Dataset', to: { name: 'viewer', params: { id: 'ds1' } } }]);
  });

  it('links every training dataset with its split, and the trained models', () => {
    const result = describeJob({
      _id: 'j',
      status: 2,
      params: {
        pipeline_name: 'fish',
        config: 'train_yolo.conf',
        annotated_frames_only: true,
        dataset_input_list: [['a', 1], ['b', null]],
        dataset_splits: { a: 'train', b: 'validation' },
      },
    });
    expect(result.kind).toBe('training');
    expect(result.rows).toEqual(expect.arrayContaining([
      { label: 'New pipeline', value: 'fish' },
      { label: 'Frames', value: 'Annotated frames only' },
      { label: 'Datasets', value: '2' },
    ]));
    expect(result.links.map((link) => link.label)).toEqual([
      'Dataset 1 (train)', 'Dataset 2 (validation)', 'Trained models',
    ]);
  });

  it('handles jobs without params', () => {
    expect(describeJob({ _id: 'j', status: 0 })).toEqual({ kind: 'other', rows: [], links: [] });
  });
});

describe('redactParams', () => {
  it('blanks credential-looking keys at any depth', () => {
    expect(redactParams({ a: 1, girder_token: 'x', inner: [{ apiKey: 'y', ok: 'z' }] })).toEqual({
      a: 1, girder_token: '[redacted]', inner: [{ apiKey: '[redacted]', ok: 'z' }],
    });
  });
});

describe('buildLogDownload', () => {
  it('puts the job and its input parameters before the log', () => {
    const text = buildLogDownload({
      _id: 'j1',
      status: 4,
      title: 'Run tracker',
      created: '2026-01-01T00:00:00Z',
      params: { pipeline: { name: 'tracker' }, token: 'secret' },
    }, 'line 1\nline 2\n', Date.parse('2026-01-01T00:00:00Z'));
    expect(text).toContain('Job: Run tracker');
    expect(text).toContain('Status: Error');
    expect(text).toContain('"name": "tracker"');
    expect(text).not.toContain('secret');
    expect(text.indexOf('==== Input parameters ====')).toBeLessThan(text.indexOf('==== Log ===='));
    expect(text.endsWith('==== Log ====\nline 1\nline 2\n')).toBe(true);
  });

  it('says when no parameters were recorded', () => {
    expect(buildLogDownload({ _id: 'j', status: 3 }, '')).toContain('(none recorded)');
  });
});
