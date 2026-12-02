import { DesktopJob, DesktopJobUpdate, JobArgs } from 'platform/desktop/constants';

export default abstract class AsyncJobQueue<T extends JobArgs> {
  jobSpecs: T[];

  processingJobs: DesktopJob[];

  size: number;

  // Represents jobs that have been selected to start, but haven't actually started yet
  queued: number;

  private dequeueing = false;

  /** Jobs seen to end, including ones that ended before they were tracked. */
  private endedJobKeys = new Set<string>();

  ipcRenderer: Pick<Window['diveDesktop'], 'on' | 'invoke'>;

  constructor(ipcRenderer: Pick<Window['diveDesktop'], 'on' | 'invoke'>, size: number = 1) {
    this.jobSpecs = [];
    this.processingJobs = [];
    this.queued = 0;
    this.ipcRenderer = ipcRenderer;
    this.size = size;

    this.init();
  }

  init() {
    this.ipcRenderer.on('job-update', (args: DesktopJobUpdate) => {
      this.processJob(args);
    });
  }

  async enqueue(jobSpec: T) {
    this.jobSpecs.push(jobSpec);
    this.dequeue();
  }

  async dequeue() {
    if (this.dequeueing) return;
    this.dequeueing = true;
    try {
      while (this.processingJobs.length + this.queued < this.size && this.jobSpecs.length > 0) {
        this.queued += 1;
        const nextSpec = this.jobSpecs.shift()!;
        try {
          // eslint-disable-next-line no-await-in-loop
          await this.beginJob(nextSpec);
        } finally {
          this.queued -= 1;
        }
      }
    } finally {
      this.dequeueing = false;
    }
  }

  /**
   * Hold a slot for a started job until it ends. Its final update can arrive
   * before the launch call returns, in which case there is nothing to hold.
   */
  trackStartedJob(job: DesktopJob) {
    if (!job.endTime && !this.endedJobKeys.has(job.key)
      && !this.processingJobs.some((existing) => existing.key === job.key)) {
      this.processingJobs.push(job);
    }
  }

  processJob(update: DesktopJobUpdate) {
    if (update.endTime) this.endedJobKeys.add(update.key);
    if (!this.processingJobs.length) return;
    const updatedJob = this.processingJobs.find((job: DesktopJob) => job.key === update.key);
    if (!updatedJob) return;
    if (update.endTime) {
      this.finishJob(update.key);
    }
  }

  async finishJob(finishedJobKey: string) {
    this.processingJobs = this.processingJobs.filter((job) => job.key !== finishedJobKey);
    await this.dequeue();
  }

  length(): number {
    return this.jobSpecs.length;
  }

  abstract beginJob(spec: T): Promise<void>;

  abstract removeJobFromQueue(spec: T): void;
}
