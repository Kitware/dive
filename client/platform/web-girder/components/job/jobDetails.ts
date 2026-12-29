/**
 * Helpers for the job page: progress, the first error in a failed job's log,
 * how long a job waited and ran, a readable summary of its DIVE `params`, and
 * the text of a log download.
 */
import type { RouteLocationRaw } from 'vue-router';

import { all, getByValue } from './status';

const JobStatus = all();

export interface JobProgress {
  current?: number;
  total?: number;
  message?: string;
}

export interface JobTimestamp { status: number; time: string }

/** The job fields these helpers read; DIVE adds `params` and `dataset_id`. */
export interface JobFields {
  _id: string;
  status: number;
  title?: string;
  type?: string;
  created?: string;
  updated?: string;
  progress?: JobProgress | null;
  timestamps?: JobTimestamp[];
  params?: Record<string, unknown> | null;
  dataset_id?: string;
}

export interface ProgressView {
  /** 0-100, or null when the job reports no total. */
  percent: number | null;
  label: string;
}

/** What the progress bar shows, or null when the job reports no progress. */
export function describeProgress(progress?: JobProgress | null): ProgressView | null {
  if (!progress) return null;
  const { current, total, message } = progress;
  const hasTotal = typeof total === 'number' && total > 0;
  if (!hasTotal && !message) return null;
  const parts: string[] = [];
  if (message) parts.push(message);
  let percent: number | null = null;
  if (hasTotal) {
    const done = Math.min(Math.max(current || 0, 0), total);
    percent = (100 * done) / total;
    parts.push(`${done} / ${total} (${Math.floor(percent)}%)`);
  }
  return { percent, label: parts.join(' — ') };
}

export interface LogExcerpt {
  /** Offset in the full log where the excerpt's error starts. */
  start: number;
  text: string;
}

const MaxExcerptLines = 60;
const ContextBefore = 3;
const ContextAfter = 12;
const TracebackHeader = /^Traceback \(most recent call last\):\s*$/m;
const ErrorLine = new RegExp([
  String.raw`\b(?:ERROR|FATAL|CRITICAL)\b`,
  String.raw`^\s*[\w.]*(?:Error|Exception):`,
  'terminate called',
  'Segmentation fault',
  'core dumped',
  String.raw`exited with (?:code|status) [1-9]`,
].join('|'), 'm');

function lineStart(text: string, index: number): number {
  return text.lastIndexOf('\n', index - 1) + 1;
}

/** Index just past the line holding `index`, including its newline. */
function lineEnd(text: string, index: number): number {
  const end = text.indexOf('\n', index);
  return end < 0 ? text.length : end + 1;
}

/** Start of the line `count` lines before the one starting at `start`. */
function linesBefore(text: string, start: number, count: number): number {
  let index = start;
  for (let i = 0; i < count && index > 0; i += 1) {
    index = lineStart(text, index - 1);
  }
  return index;
}

/** End of the line `count` lines after the one ending at `end`. */
function linesAfter(text: string, end: number, count: number): number {
  let index = end;
  for (let i = 0; i < count && index < text.length; i += 1) {
    index = lineEnd(text, index);
  }
  return index;
}

/** Keep at most `MaxExcerptLines`, preferring the end, where the cause usually is. */
function capLines(text: string): string {
  const lines = text.replace(/\n$/, '').split('\n');
  if (lines.length <= MaxExcerptLines) return lines.join('\n');
  return [lines[0], '…', ...lines.slice(-(MaxExcerptLines - 2))].join('\n');
}

const ChainMarker = /^(?:During handling of the above exception|The above exception was the direct cause)/;

/** The line starting at `index`, without its newline. */
function lineAt(text: string, index: number): string {
  return text.slice(index, lineEnd(text, index)).replace(/\n$/, '');
}

/**
 * A Python traceback from its header through the exception line, following
 * chained exceptions (`During handling of the above exception…`) to the last one.
 */
function tracebackEnd(text: string, start: number): number {
  let index = lineEnd(text, start);
  while (index < text.length) {
    const end = lineEnd(text, index);
    const line = lineAt(text, index);
    if (line !== '' && !/^\s/.test(line) && !line.startsWith('Traceback (most recent call last)')
      && !ChainMarker.test(line)) {
      // The exception line. Keep going only if a chained traceback follows it.
      let next = end;
      while (next < text.length && lineAt(text, next) === '') next = lineEnd(text, next);
      if (next >= text.length || !ChainMarker.test(lineAt(text, next))) return end;
      index = next;
    } else {
      index = end;
    }
  }
  return text.length;
}

/**
 * The first error in a log: a Python traceback through its exception line,
 * or an error line with a little context, whichever comes first.
 */
export function findFirstError(log: string): LogExcerpt | null {
  const traceback = TracebackHeader.exec(log);
  const errorLine = ErrorLine.exec(log);
  const tracebackAt = traceback ? traceback.index : -1;
  const errorAt = errorLine ? lineStart(log, errorLine.index) : -1;
  if (tracebackAt >= 0 && (errorAt < 0 || tracebackAt <= errorAt)) {
    return { start: tracebackAt, text: capLines(log.slice(tracebackAt, tracebackEnd(log, tracebackAt))) };
  }
  if (errorAt >= 0) {
    const from = linesBefore(log, errorAt, ContextBefore);
    const to = linesAfter(log, lineEnd(log, errorAt), ContextAfter);
    return { start: errorAt, text: capLines(log.slice(from, to)) };
  }
  return null;
}

const RunningStates = new Set([
  JobStatus.RUNNING.value,
  JobStatus.WORKER_FETCHING_INPUT.value,
  JobStatus.WORKER_CONVERTING_INPUT.value,
  JobStatus.WORKER_CONVERTING_OUTPUT.value,
  JobStatus.WORKER_PUSHING_OUTPUT.value,
  JobStatus.WORKER_CANCELING.value,
]);
const FinishedStates = new Set([
  JobStatus.SUCCESS.value, JobStatus.ERROR.value, JobStatus.CANCELED.value,
]);

export interface JobTimes {
  /** From creation until the job started; null if it never started. */
  queuedMs: number | null;
  /** From starting until it finished, or until `now` while it runs. */
  runMs: number | null;
}

/** How long a job waited in the queue and how long it ran. */
export function jobTimes(job: JobFields, now: number = Date.now()): JobTimes {
  const stamps = job.timestamps || [];
  const created = job.created ? Date.parse(job.created) : NaN;
  const started = stamps.find((stamp) => RunningStates.has(stamp.status));
  const finished = [...stamps].reverse().find((stamp) => FinishedStates.has(stamp.status));
  const startMs = started ? Date.parse(started.time) : NaN;
  let endMs = now;
  if (FinishedStates.has(job.status)) {
    endMs = finished ? Date.parse(finished.time) : Date.parse(job.updated || '');
  }
  let queuedMs: number | null = null;
  if (!Number.isNaN(created)) {
    // Never started: it waited until now, or until it was canceled or failed.
    const queueEnd = Number.isNaN(startMs) ? endMs : startMs;
    if (!Number.isNaN(queueEnd)) queuedMs = Math.max(queueEnd - created, 0);
  }
  const runMs = Number.isNaN(startMs) || Number.isNaN(endMs) ? null : Math.max(endMs - startMs, 0);
  return { queuedMs, runMs };
}

/** `1h 2m`, `3m 4s` or `5s`. */
export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  const seconds = Math.round(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

/** Hours and minutes since `since`, as `h:mm` (`0:05`, `26:40`). */
export function formatSince(since: string | undefined, now: number = Date.now()): string | null {
  const time = since ? Date.parse(since) : NaN;
  if (Number.isNaN(time)) return null;
  const minutes = Math.floor(Math.max(now - time, 0) / 60_000);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

export interface DetailRow { label: string; value: string }
export interface DetailLink { label: string; to: RouteLocationRaw }

export interface JobDescription {
  kind: 'pipeline' | 'training' | 'scoring' | 'export' | 'other';
  rows: DetailRow[];
  links: DetailLink[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number') return String(value);
  return null;
}

function datasetLink(label: string, id: string): DetailLink {
  return { label, to: { name: 'viewer', params: { id } } };
}

/** A readable summary of a DIVE job's `params`, with links to its inputs and outputs. */
export function describeJob(job: JobFields): JobDescription {
  const params = asRecord(job.params) || {};
  const rows: DetailRow[] = [];
  const links: DetailLink[] = [];
  const add = (label: string, value: unknown) => {
    const text = str(value);
    if (text) rows.push({ label, value: text });
  };
  let kind: JobDescription['kind'] = 'other';

  const pipeline = asRecord(params.pipeline);
  if (pipeline) {
    kind = 'pipeline';
    add('Pipeline', pipeline.name);
    add('Pipeline type', pipeline.type);
    add('Input type', params.input_type);
    add('Camera', params.camera_name);
    const cameras = Array.isArray(params.multicam_cameras) ? params.multicam_cameras : [];
    const names = cameras.map((camera) => str(asRecord(camera)?.name)).filter(Boolean);
    if (names.length) add('Cameras', names.join(', '));
    const runtime = asRecord(params.runtime_params);
    const range = runtime?.frameRange;
    if (Array.isArray(range) && range.length === 2) add('Frame range', `${range[0]}–${range[1]}`);
    add('Output dataset', params.output_dataset_name);
    if (params.force_transcoded) add('Media', 'Transcoded');
  } else if (Array.isArray(params.dataset_input_list)) {
    kind = 'training';
    add('New pipeline', params.pipeline_name);
    add('Configuration', params.config);
    add('Fine-tune from', asRecord(params.model)?.name);
    add('Frames', params.annotated_frames_only ? 'Annotated frames only' : 'All frames');
    const splits = asRecord(params.dataset_splits) || {};
    const inputs = params.dataset_input_list as unknown[];
    add('Datasets', inputs.length);
    inputs.forEach((entry, i) => {
      const id = str(Array.isArray(entry) ? entry[0] : entry);
      if (!id) return;
      const split = str(splits[id]);
      links.push(datasetLink(`Dataset ${i + 1}${split ? ` (${split})` : ''}`, id));
    });
    links.push({ label: 'Trained models', to: { name: 'trained-models' } });
  } else if (Array.isArray(params.pairs)) {
    kind = 'scoring';
    add('Title', params.title);
    add('Sequence pairs', params.pairs.length);
    links.push({ label: 'Scoring', to: { name: 'scoring' } });
  } else if ('output_name' in params) {
    kind = 'export';
    add('Export file', params.output_name);
    links.push({ label: 'Trained models', to: { name: 'trained-models' } });
  }
  add('Started by', params.user_login);
  if (job.dataset_id && !links.some((link) => {
    const to = asRecord(link.to);
    return to?.name === 'viewer' && asRecord(to.params)?.id === job.dataset_id;
  })) {
    links.unshift(datasetLink('Dataset', job.dataset_id));
  }
  return { kind, rows, links };
}

const SecretKey = /token|password|secret|api[-_]?key/i;

/** `params` with any credential-looking values blanked, for display and downloads. */
export function redactParams(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactParams);
  const record = asRecord(value);
  if (!record) return value;
  return Object.fromEntries(Object.entries(record).map(([key, inner]) => (
    [key, SecretKey.test(key) ? '[redacted]' : redactParams(inner)]
  )));
}

/** The text of a log download: the job, its input parameters, then the log. */
export function buildLogDownload(job: JobFields, log: string, now: number = Date.now()): string {
  const times = jobTimes(job, now);
  const status = getByValue(job.status);
  const progress = describeProgress(job.progress);
  const header = [
    `Job: ${job.title || job.type || job._id}`,
    `Job ID: ${job._id}`,
    job.type ? `Type: ${job.type}` : null,
    `Status: ${status ? status.text : job.status}`,
    job.created ? `Created: ${new Date(job.created).toISOString()}` : null,
    job.updated ? `Updated: ${new Date(job.updated).toISOString()}` : null,
    `Queue wait: ${formatDuration(times.queuedMs)}`,
    `Run time: ${formatDuration(times.runMs)}`,
    progress ? `Progress: ${progress.label}` : null,
    job.dataset_id ? `Dataset ID: ${job.dataset_id}` : null,
  ].filter((line) => line !== null);
  const params = job.params ? JSON.stringify(redactParams(job.params), null, 2) : '(none recorded)';
  return [
    '==== Job ====',
    ...header,
    '',
    '==== Input parameters ====',
    params,
    '',
    '==== Log ====',
    log,
  ].join('\n');
}
