import {
  computed, onBeforeUnmount, ref, Ref, watch,
} from 'vue';
import { GirderJob } from '@girder/components/src';

import girderRest from 'platform/web-girder/plugins/girder';
import { isJobFinished } from './useJobs';

/** Lines rendered by default; the full log is one toggle away. */
export const LogTailLines = 5000;
/** Re-fetch a running job's log when no live log event arrived for this long. */
export const StaleLogMs = 30_000;
/** Log events only reach a job's owner, so anyone else's view is polled. */
export const OtherUserStaleLogMs = 10_000;
const PollMs = 5_000;
/** How much of a fetched log is searched for text also received as an event. */
const DedupeWindowChars = 256 * 1024;

export type JobSummary = Omit<GirderJob, 'log'> & {
  title?: string;
  type?: string;
  dataset_id?: string;
};

interface JobLogEvent { _id: string; text: string; overwrite: boolean }

/** Index where the last `lines` lines of `text` begin. */
export function tailStart(text: string, lines: number): number {
  let index = text.length;
  if (text.endsWith('\n')) {
    index -= 1;
  }
  for (let seen = 0; seen < lines; seen += 1) {
    const previous = text.lastIndexOf('\n', index - 1);
    if (previous < 0) {
      return 0;
    }
    index = previous;
  }
  return index + 1;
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
  let lastUpdate = 0;
  let fetchSeq = 0;
  /** Log events received while a fetch is in flight; it may or may not include them. */
  let duringFetch: string[] | null = null;

  const running = computed(() => !!job.value && !isJobFinished(job.value.status));
  const tailOffset = computed(() => (showFullLog.value ? 0 : tailStart(log.value, LogTailLines)));
  const visibleLog = computed(() => log.value.slice(tailOffset.value));

  async function refresh() {
    fetchSeq += 1;
    const seq = fetchSeq;
    loading.value = true;
    duringFetch = [];
    try {
      const { data } = await girderRest.get<GirderJob>(`job/${jobId.value}`);
      if (seq !== fetchSeq) {
        return;
      }
      const { log: entries, ...summary } = data;
      let text: string = Array.isArray(entries) ? entries.join('') : (entries || '');
      (duringFetch || []).forEach((eventText) => {
        if (!text.slice(-DedupeWindowChars).includes(eventText)) {
          text += eventText;
        }
      });
      job.value = summary as JobSummary;
      log.value = text;
      lastUpdate = Date.now();
      error.value = null;
    } catch (err) {
      if (seq === fetchSeq) {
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
    if (data.overwrite) {
      log.value = data.text;
      duringFetch = duringFetch && [];
      return;
    }
    log.value += data.text;
    duringFetch?.push(data.text);
  }

  function onStatus({ data }: { data: JobSummary }) {
    if (data._id !== jobId.value || !job.value) {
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
    if (running.value && !loading.value && document.visibilityState === 'visible'
      && Date.now() - lastUpdate > staleMs) {
      refresh();
    }
  }, PollMs);

  girderRest.$on('message:job_log', onLog);
  girderRest.$on('message:job_status', onStatus);
  document.addEventListener('visibilitychange', onVisible);
  onBeforeUnmount(() => {
    window.clearInterval(poll);
    girderRest.$off('message:job_log', onLog);
    girderRest.$off('message:job_status', onStatus);
    document.removeEventListener('visibilitychange', onVisible);
  });

  watch(jobId, () => {
    job.value = null;
    log.value = '';
    showFullLog.value = false;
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
    refresh,
  };
}
