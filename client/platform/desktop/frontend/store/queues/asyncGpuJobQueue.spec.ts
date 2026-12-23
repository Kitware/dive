import { DesktopJob, JobType } from 'platform/desktop/constants';
import AsyncGpuJobQueue from './asyncGpuJobQueue';

it('continues to the next index build after a registered preparation failure', async () => {
  const ipc = {
    on: vi.fn(),
    invoke: vi.fn()
      .mockResolvedValueOnce({ key: 'failed', exitCode: 1, endTime: new Date() } as DesktopJob)
      .mockResolvedValueOnce({ key: 'running', exitCode: null } as DesktopJob),
  };
  const queue = new AsyncGpuJobQueue(ipc);
  await queue.enqueue({ type: JobType.BuildSearchIndex, datasetId: 'first', method: 'detections' });
  await queue.enqueue({ type: JobType.BuildSearchIndex, datasetId: 'second', method: 'detections' });
  await vi.waitFor(() => expect(queue.processingJobs.map((job) => job.key)).toEqual(['running']));
  expect(ipc.invoke).toHaveBeenCalledTimes(2);
});

it('does not hold a slot for a job whose end arrived before its launch call returned', async () => {
  let resolveLaunch!: (job: DesktopJob) => void;
  const ipc = {
    on: vi.fn(),
    invoke: vi.fn()
      .mockReturnValueOnce(new Promise<DesktopJob>((resolve) => { resolveLaunch = resolve; }))
      .mockResolvedValueOnce({ key: 'next', exitCode: null } as DesktopJob),
  };
  const queue = new AsyncGpuJobQueue(ipc);
  queue.enqueue({ type: JobType.BuildSearchIndex, datasetId: 'first', method: 'detections' });
  queue.enqueue({ type: JobType.BuildSearchIndex, datasetId: 'second', method: 'detections' });
  queue.processJob({
    key: 'fast', exitCode: 0, endTime: new Date(), body: [],
  } as never);
  resolveLaunch({ key: 'fast', exitCode: null } as DesktopJob);
  await vi.waitFor(() => expect(queue.processingJobs.map((job) => job.key)).toEqual(['next']));
});

it('holds a slot for a job restored after a window reload', async () => {
  const ipc = { on: vi.fn(), invoke: vi.fn() };
  const queue = new AsyncGpuJobQueue(ipc);
  queue.trackStartedJob({ key: 'restored', exitCode: null } as DesktopJob);
  await queue.enqueue({ type: JobType.BuildSearchIndex, datasetId: 'waiting', method: 'detections' });
  expect(ipc.invoke).not.toHaveBeenCalled();
  expect(queue.length()).toBe(1);
});

it('removes the queued training whose camera choice matches', async () => {
  const queue = new AsyncGpuJobQueue({ on: vi.fn(), invoke: vi.fn() });
  queue.trackStartedJob({ key: 'running', exitCode: null } as DesktopJob);
  const training = {
    type: JobType.RunTraining as const,
    datasetIds: ['pair'],
    pipelineName: 'model',
    trainingConfig: 'train.conf',
    annotatedFramesOnly: false,
  };
  const left = { ...training, trainingCameras: 'left' as const };
  const right = { ...training, trainingCameras: 'right' as const };
  await queue.enqueue(left);
  await queue.enqueue(right);
  queue.removeJobFromQueue(right);
  expect(queue.jobSpecs).toEqual([left]);
});
