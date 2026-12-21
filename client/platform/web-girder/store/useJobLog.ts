import {
  computed, onBeforeUnmount, ref, Ref, watch,
} from 'vue';
import type { GirderJob } from 'platform/web-girder/components/job/status';
import type { JobFields } from 'platform/web-girder/components/job/jobDetails';

import girderRest from 'platform/web-girder/plugins/girder';
import notificationBus from 'platform/web-girder/plugins/notifications';
import { isJobFinished } from './useJobs';

/** Lines rendered by default; the full log is one toggle away. */
export const LogTailLines = 5000;
/** Re-fetch a running job's log when no live log event arrived for this long. */
export const StaleLogMs = 30_000;
/** Log events only reach a job's owner, so anyone else's view is polled. */
export const OtherUserStaleLogMs = 10_000;
const PollMs = 5_000;
const MaxRetryMs = 60_000;
// Reconcile even a busy stream: Girder does not replay events after a disconnect.
const MaxSnapshotAgeMs = 60_000;

/** `Omit` drops the named fields of an indexed type, so `JobFields` restores them. */
export type JobSummary = Omit<GirderJob, 'log'> & JobFields;

interface JobLogEvent { _id: string; text: string; overwrite: boolean }
/** Girder sends job progress as `progress` notifications, with the job as `resource`. */
interface JobProgressEvent {
  total?: number;
  current?: number;
  message?: string;
  resource?: { _id?: string } | null;
}

/** Index where the last `lines` lines of `text` begin. */
export function tailStart(text: string, lines: number): number {
  let index = text.length;
  if (text.endsWith('\n')) {
    index -= 1;
  }
  for (let seen = 0; seen < lines; seen += 1) {
    if (index <= 0) return 0;
    const previous = text.lastIndexOf('\n', index - 1);
    if (previous < 0) {
      return 0;
    }
    index = previous;
  }
  return index + 1;
}

/** Log lines quoted in the viewer when a pipeline fails. */
export const FailureTailLines = 8;
const FailureLineChars = 300;

/** The last `lines` non-blank lines of `text`, each cut to a readable width. */
export function lastLogLines(text: string, lines: number): string[] {
  return text.split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0)
    .slice(-lines)
    .map((line) => (line.length > FailureLineChars ? `${line.slice(0, FailureLineChars)}…` : line));
}

/** The end of a finished job's log, or nothing when the log cannot be read. */
export async function fetchJobLogTail(jobId: string, lines = FailureTailLines): Promise<string[]> {
  try {
    const { data } = await girderRest.get<GirderJob>(`job/${jobId}`);
    const entries = (data as GirderJob & { log?: string | string[] }).log;
    const text = Array.isArray(entries) ? entries.join('') : (entries || '');
    return lastLogLines(text, lines);
  } catch {
    return [];
  }
}

/**
 * A job's log kept current from live `job_log` notifications, with a full
 * re-fetch whenever those may have been missed: on load, when the job
 * finishes, when the tab becomes visible, and when a running job's log has
 * been quiet for `StaleLogMs`.
 */
export function useJobLog(jobId: Ref<string>) {
  const job = ref<JobSummary | null>(null);
  const log = ref('');
  const loading = ref(false);
  const error = ref<string | null>(null);
  const showFullLog = ref(false);
  const holdTail = ref(false);
  const heldOffset = ref<number | null>(null);
  let failures = 0;
  let retryAt = 0;
  let permanentFailure = false;
  let lastUpdate = 0;
  let fetchSeq = 0;
  let lastSnapshot = 0;
  /** Log events received while a fetch is in flight; it may or may not include them. */
  let duringFetch: JobLogEvent[] | null = null;

  const running = computed(() => !!job.value && !isJobFinished(job.value.status));
  const tailOffset = computed(() => {
    if (showFullLog.value) return 0;
    const offset = tailStart(log.value, LogTailLines);
    return heldOffset.value === null ? offset : Math.min(heldOffset.value, offset);
  });
  watch(holdTail, (held) => {
    heldOffset.value = held ? tailOffset.value : null;
  });
  const visibleLog = computed(() => log.value.slice(tailOffset.value));

  async function refresh() {
    fetchSeq += 1;
    const seq = fetchSeq;
    loading.value = true;
    const events: JobLogEvent[] = [];
    const before = log.value;
    duringFetch = events;
    try {
      const { data } = await girderRest.get<GirderJob>(`job/${jobId.value}`);
      if (seq !== fetchSeq) {
        return;
      }
      const { log: entries, ...summary } = data;
      let text: string = Array.isArray(entries) ? entries.join('') : (entries || '');
      // Only a suffix of the snapshot can overlap a prefix of these events.
      // Text also present earlier in the log can be a legitimate repeated line.
      const overwrite = events.map((event) => event.overwrite).lastIndexOf(true);
      if (overwrite >= 0) {
        text = events.slice(overwrite).map((event) => event.text).join('');
      } else if (events.length) {
        const added = text.startsWith(before) ? text.slice(before.length) : text;
        const live = events.map((event) => event.text).join('');
        let overlap = 0;
        let length = 0;
        for (let i = 0; i < events.length; i += 1) {
          length += events[i].text.length;
          if (length > added.length) break;
          if (added.endsWith(live.slice(0, length))) overlap = length;
        }
        text += live.slice(overlap);
      }
      job.value = summary as JobSummary;
      log.value = text;
      lastUpdate = Date.now();
      lastSnapshot = lastUpdate;
      error.value = null;
      failures = 0;
      permanentFailure = false;
    } catch (err) {
      if (seq === fetchSeq) {
        const status = (err as { response?: { status?: number } }).response?.status;
        permanentFailure = !!status && status !== 408 && status !== 429 && status < 500;
        failures += 1;
        retryAt = Date.now() + Math.min(PollMs * 2 ** (failures - 1), MaxRetryMs);
        error.value = (err as Error).message || 'Could not load the job';
      }
    } finally {
      if (seq === fetchSeq) {
        loading.value = false;
        duringFetch = null;
      }
    }
  }

  function onLog({ data }: { data: JobLogEvent }) {
    if (data._id !== jobId.value) {
      return;
    }
    lastUpdate = Date.now();
    log.value = data.overwrite ? data.text : log.value + data.text;
    duringFetch?.push(data);
  }

  function onProgress({ data }: { data: JobProgressEvent }) {
    if (!job.value || data.resource?._id !== jobId.value) {
      return;
    }
    const { total, current, message } = data;
    job.value = { ...job.value, progress: { total, current, message } };
  }

  function onStatus({ data }: { data: JobSummary }) {
    if (data._id !== jobId.value) {
      return;
    }
    if (!job.value) {
      if (isJobFinished(data.status)) refresh();
      return;
    }
    const wasRunning = running.value;
    job.value = { ...job.value, ...data };
    if (wasRunning && !running.value) {
      // The last log lines may have been sent while the socket was down.
      refresh();
    }
  }

  function onVisible() {
    if (document.visibilityState === 'visible') {
      refresh();
    }
  }

  const poll = window.setInterval(() => {
    const ownJob = !!job.value && job.value.userId === girderRest.user?._id;
    const staleMs = ownJob ? StaleLogMs : OtherUserStaleLogMs;
    const stale = Date.now() - lastUpdate > staleMs || Date.now() - lastSnapshot >= MaxSnapshotAgeMs;
    if (loading.value || document.visibilityState !== 'visible' || permanentFailure || Date.now() < retryAt) {
      return;
    }
    if (failures > 0 || (running.value && stale)) {
      refresh();
    }
  }, PollMs);

  notificationBus.on('message:job_log', onLog);
  notificationBus.on('message:job_status', onStatus);
  notificationBus.on('message:progress', onProgress);
  notificationBus.on('start', onVisible);
  document.addEventListener('visibilitychange', onVisible);
  onBeforeUnmount(() => {
    window.clearInterval(poll);
    notificationBus.off('message:job_log', onLog);
    notificationBus.off('message:job_status', onStatus);
    notificationBus.off('message:progress', onProgress);
    notificationBus.off('start', onVisible);
    document.removeEventListener('visibilitychange', onVisible);
  });

  watch(jobId, () => {
    job.value = null;
    log.value = '';
    showFullLog.value = false;
    heldOffset.value = null;
    failures = 0;
    retryAt = 0;
    permanentFailure = false;
    refresh();
  }, { immediate: true });

  return {
    job,
    log,
    visibleLog,
    hiddenChars: tailOffset,
    loading,
    error,
    running,
    showFullLog,
    holdTail,
    refresh,
  };
}
