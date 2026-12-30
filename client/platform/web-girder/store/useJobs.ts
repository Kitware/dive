import { computed, ref } from 'vue';
import { all, type GirderJob } from 'platform/web-girder/components/job/status';

import { deleteRecordKey, setRecordKey } from 'dive-common/utils/recordRef';
import eventBus from 'platform/web-girder/eventBus';
import girderRest from 'platform/web-girder/plugins/girder';
import notificationBus from 'platform/web-girder/plugins/notifications';

const JobStatus = all();
const NonRunningStates = [
  JobStatus.CANCELED.value,
  JobStatus.ERROR.value,
  JobStatus.SUCCESS.value,
];
const ActiveStates = Object.values(JobStatus)
  .map((status) => status.value)
  .filter((value) => !NonRunningStates.includes(value));
const RunningJobPollMs = 60_000;
const RecentlyFinishedLimit = 100;

/** True once a job reached a terminal state (success, error or canceled). */
export function isJobFinished(status: number): boolean {
  return NonRunningStates.includes(status);
}

/** True for the one terminal state that is not a failure. */
export function jobSucceeded(status: number): boolean {
  return status === JobStatus.SUCCESS.value;
}

/** True when the job ended because someone canceled it. */
export function jobCanceled(status: number): boolean {
  return status === JobStatus.CANCELED.value;
}

export type DatasetJobEntry = { status: number; jobId: string };
/** A finished job the viewer still has to tell the user about. */
export type CompleteJobInfo = {
  type: string;
  title: string;
  success: boolean;
  /** Lets the viewer link to the job's log. */
  jobId: string;
  /** Distinguishes a job somebody canceled from one that failed. */
  canceled: boolean;
};

const jobIds = ref<Record<string, number>>({});
/**
 * Primary (display) job per dataset: a still-running job when any exist,
 * otherwise the job most recently updated. Consumers like watchPipelineJob
 * watch this single slot.
 */
const datasetStatus = ref<Record<string, DatasetJobEntry>>({});
/** All known jobs for a dataset — split + finalize can share one parent id. */
const datasetJobs = ref<Record<string, Record<string, number>>>({});
const completeJobsInfo = ref<Record<string, CompleteJobInfo>>({});

const runningJobIds = computed(
  () => Object.values(jobIds.value).filter((v) => !NonRunningStates.includes(v)).length >= 1,
);

function pickPrimaryJob(jobsForDataset: Record<string, number>, fallbackJobId: string): DatasetJobEntry {
  const running = Object.entries(jobsForDataset)
    .find(([, status]) => !NonRunningStates.includes(status));
  if (running) {
    return { jobId: running[0], status: running[1] };
  }
  return { jobId: fallbackJobId, status: jobsForDataset[fallbackJobId] };
}

function datasetHasRunningJob(datasetId: string): boolean {
  const jobsForDataset = datasetJobs.value[datasetId];
  if (!jobsForDataset) {
    return false;
  }
  return Object.values(jobsForDataset).some((status) => !NonRunningStates.includes(status));
}

export function useJobs() {
  function getJobIds(): Record<string, number> {
    return jobIds.value;
  }

  function setJobState(payload: { jobId: string; value: number }): void {
    setRecordKey(jobIds, payload.jobId, payload.value);
  }

  /** Drop a job that no longer exists on the server (e.g. deleted by an admin). */
  function forgetJob(jobId: string): void {
    deleteRecordKey(jobIds, jobId);
    Object.entries(datasetJobs.value).forEach(([datasetId, jobsForDataset]) => {
      if (!(jobId in jobsForDataset)) {
        return;
      }
      const remainingJobs = { ...jobsForDataset };
      delete remainingJobs[jobId];
      const remaining = Object.keys(remainingJobs);
      if (remaining.length) {
        setRecordKey(datasetJobs, datasetId, remainingJobs);
        setRecordKey(datasetStatus, datasetId, pickPrimaryJob(remainingJobs, remaining[0]));
      } else {
        deleteRecordKey(datasetJobs, datasetId);
        deleteRecordKey(datasetStatus, datasetId);
      }
    });
  }

  function getDatasetStatus(): Record<string, DatasetJobEntry> {
    return datasetStatus.value;
  }

  /**
   * Record a job status for a dataset. Multiple jobs may share one dataset id
   * (e.g. per-camera split/convert plus multicam finalize). Processing stays
   * true while any of them is non-terminal.
   */
  function setDatasetStatus(payload: { datasetId: string; status: number; jobId: string }): void {
    const { datasetId, status, jobId } = payload;
    const jobsForDataset = { ...datasetJobs.value[datasetId], [jobId]: status };
    setRecordKey(datasetJobs, datasetId, jobsForDataset);
    setRecordKey(datasetStatus, datasetId, pickPrimaryJob(jobsForDataset, jobId));
  }

  function getCompleteJobsInfo(): Record<string, CompleteJobInfo> {
    return completeJobsInfo.value;
  }

  function setCompleteJobsInfo(payload: {
    datasetId: string;
    type: string;
    title: string;
    success: boolean;
    jobId?: string;
    canceled?: boolean;
  }): void {
    setRecordKey(completeJobsInfo, payload.datasetId, {
      type: payload.type,
      title: payload.title,
      success: payload.success,
      jobId: payload.jobId ?? '',
      canceled: payload.canceled ?? false,
    });
  }

  function removeCompleteJobsInfo(payload: { datasetId: string }): void {
    if (payload.datasetId in completeJobsInfo.value) {
      deleteRecordKey(completeJobsInfo, payload.datasetId);
    }
  }

  function getRunningJobIds(): boolean {
    return runningJobIds.value;
  }

  function getDatasetRunningState(datasetId: string): string | false {
    const jobsForDataset = datasetJobs.value[datasetId];
    if (!jobsForDataset) {
      return false;
    }
    const running = Object.entries(jobsForDataset)
      .find(([, status]) => !NonRunningStates.includes(status));
    if (!running) {
      return false;
    }
    return `/#/jobs/${running[0]}`;
  }

  function getDatasetCompleteJobs(datasetId: string): false | CompleteJobInfo {
    if (datasetId in completeJobsInfo.value) {
      return completeJobsInfo.value[datasetId];
    }
    return false;
  }

  function removeCompleteJob(payload: { datasetId: string }): void {
    removeCompleteJobsInfo(payload);
  }

  return {
    jobIds,
    datasetStatus,
    datasetJobs,
    completeJobsInfo,
    runningJobIds,
    getJobIds,
    setJobState,
    forgetJob,
    getDatasetStatus,
    setDatasetStatus,
    getCompleteJobsInfo,
    setCompleteJobsInfo,
    removeCompleteJobsInfo,
    getRunningJobIds,
    getDatasetRunningState,
    getDatasetCompleteJobs,
    removeCompleteJob,
  };
}

/** Apply a Girder job status message to the jobs store. Exported for tests. */
export function updateJobFromMessage(job: GirderJob & { type?: string; title?: string }) {
  const jobs = useJobs();
  jobs.setJobState({ jobId: job._id, value: job.status });
  if (typeof job.dataset_id === 'string') {
    jobs.setDatasetStatus({
      datasetId: job.dataset_id,
      status: job.status,
      jobId: job._id,
    });
    if (
      ['pipelines', 'convert', 'scoring'].includes(job.type || '')
      && NonRunningStates.includes(job.status)
      // Wait until every parent-scoped job is done so a finished camera split
      // does not prompt / clear Processing while finalize is still running.
      && !datasetHasRunningJob(job.dataset_id)
    ) {
      jobs.setCompleteJobsInfo({
        datasetId: job.dataset_id,
        type: job.type || '',
        title: job.title || '',
        success: job.status === JobStatus.SUCCESS.value,
        jobId: job._id,
        canceled: job.status === JobStatus.CANCELED.value,
      });
    }
  }
}

let syncInFlight: Promise<void> | null = null;

async function fetchActiveJobs(): Promise<GirderJob[]> {
  const { data } = await girderRest.get<GirderJob[]>('/job', {
    params: { statuses: JSON.stringify(ActiveStates), limit: 0 },
  });
  return data;
}

/** Recently finished jobs, without their logs. */
async function fetchRecentlyFinishedJobs(): Promise<GirderJob[]> {
  const { data } = await girderRest.get<GirderJob[]>('/job', {
    params: {
      statuses: JSON.stringify(NonRunningStates),
      limit: RecentlyFinishedLimit,
      sort: 'updated',
      sortdir: -1,
    },
  });
  return data;
}

/** Look a job up by id; this returns its whole log, so it is the fallback. */
async function resolveMissingJob(jobId: string): Promise<void> {
  const previous = jobIds.value[jobId];
  try {
    const { data: job } = await girderRest.get<GirderJob>(`/job/${jobId}`);
    if (jobIds.value[jobId] === previous) updateJobFromMessage(job);
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    if ((status === 400 || status === 404 || status === 403) && jobIds.value[jobId] === previous) {
      useJobs().forgetJob(jobId);
    }
  }
}

/**
 * Reconcile the store with the server. Job notifications are fire-and-forget,
 * so a status change sent while the socket was down is otherwise never seen.
 */
export function syncJobs(): Promise<void> {
  if (!syncInFlight) {
    syncInFlight = (async () => {
      const before = { ...jobIds.value };
      const active = await fetchActiveJobs();
      const activeIds = new Set(active.map((job) => job._id));
      active.filter((job) => jobIds.value[job._id] === before[job._id])
        .forEach(updateJobFromMessage);
      const isMissing = ([jobId, status]: [string, number]) => (
        !isJobFinished(status) && !activeIds.has(jobId));
      const missingIds = new Set(Object.entries(jobIds.value).filter(isMissing).map(([id]) => id));
      if (missingIds.size) {
        (await fetchRecentlyFinishedJobs())
          .filter((job) => missingIds.has(job._id) && !isJobFinished(jobIds.value[job._id]))
          .forEach(updateJobFromMessage);
        await Promise.all(Object.entries(jobIds.value)
          .filter(isMissing)
          .map(([jobId]) => resolveMissingJob(jobId)));
      }
      if (JSON.stringify(jobIds.value) !== JSON.stringify(before)) {
        eventBus.$emit('refresh-data-browser');
        eventBus.$emit('jobs-synced');
      }
    })().finally(() => {
      syncInFlight = null;
    });
  }
  return syncInFlight;
}

function syncJobsInBackground() {
  syncJobs().catch(() => undefined);
}

export async function initJobs(): Promise<void> {
  notificationBus.on('message:job_status', ({ data: job }: { data: GirderJob }) => {
    updateJobFromMessage(job);
    eventBus.$emit('refresh-data-browser');
  });
  // The socket (re)opened: notifications aren't replayed, so catch up from the job list.
  notificationBus.on('start', syncJobsInBackground);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      syncJobsInBackground();
    }
  });
  window.setInterval(() => {
    if (runningJobIds.value && document.visibilityState === 'visible') {
      syncJobsInBackground();
    }
  }, RunningJobPollMs);
  await syncJobs();
}
