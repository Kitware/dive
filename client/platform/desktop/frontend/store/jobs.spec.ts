import { DesktopJob, DesktopJobUpdate, JobType } from 'platform/desktop/constants';

const prompt = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('dive-common/vue-utilities/prompt-service', () => ({ usePrompt: () => ({ prompt }) }));
vi.mock('./dataset', () => ({ setRecents: vi.fn() }));
vi.mock('./settings', () => ({ initializedSettings: Promise.resolve(null) }));
const Queue = vi.hoisted(() => class {
  jobSpecs = [];

  init = vi.fn();
});
vi.mock('./queues/asyncGpuJobQueue', () => ({ default: Queue }));
vi.mock('./queues/asyncCpuJobQueue', () => ({ default: Queue }));

beforeEach(() => {
  vi.resetModules();
  prompt.mockClear();
  vi.stubGlobal('window', { navigator: { userAgent: '' }, diveDesktop: { on: vi.fn(), invoke: vi.fn() } });
});
afterEach(() => vi.unstubAllGlobals());
function indexingJob(): DesktopJobUpdate {
  return {
    key: 'index',
    command: '',
    workingDir: '',
    jobType: 'indexing',
    pid: 123,
    title: 'Add search index (detections)',
    args: { type: JobType.BuildSearchIndex, datasetId: 'fish', method: 'detections' },
    datasetIds: ['fish'],
    exitCode: null,
    startTime: new Date(),
    body: [],
  };
}

function mockInvoke(handlers: Record<string, unknown>) {
  return vi.fn().mockImplementation((channel: string) => (
    Promise.resolve(handlers[channel] ?? undefined)
  ));
}

it('opens an indexing failure pop-up with the underlying error and retains the console log', async () => {
  const { updateHistory, jobHistory } = await import('./jobs');
  const job = indexingJob();
  updateHistory({ ...job, body: ['ERROR: Descriptor model could not be loaded'] });
  expect(prompt).not.toHaveBeenCalled();
  updateHistory({ ...job, exitCode: 1, endTime: new Date() });
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ title: 'Add search index (detections) failed', text: ['Descriptor model could not be loaded'] }));
  expect(jobHistory.value.index.truncatedLogs).toContain('ERROR: Descriptor model could not be loaded');
  updateHistory({ ...job, exitCode: 1, endTime: new Date() });
  expect(prompt).toHaveBeenCalledTimes(1);
});
it('does not show a failure pop-up for a canceled indexing job', async () => {
  const { updateHistory } = await import('./jobs');
  updateHistory({
    ...indexingJob(), exitCode: 143, cancelledJob: true, endTime: new Date(),
  });
  expect(prompt).not.toHaveBeenCalled();
});
it('restores running and finished jobs from the main process after a reload', async () => {
  const runningJob: Partial<DesktopJobUpdate> = indexingJob();
  delete runningJob.body;
  const finished = { ...runningJob, key: 'killed', endTime: new Date() };
  const invoke = mockInvoke({
    'list-jobs': [
      { job: runningJob, logs: ['still going'], totalLogLength: 900 },
      { job: finished, logs: [], totalLogLength: 0 },
    ],
    'list-job-history': [],
  });
  const trackStartedJob = vi.fn();
  (Queue.prototype as unknown as Record<string, unknown>).trackStartedJob = trackStartedJob;
  vi.stubGlobal('window', { navigator: { userAgent: '' }, diveDesktop: { on: vi.fn(), invoke } });
  const { jobHistory, restoreJobs, runningJobs } = await import('./jobs');
  await restoreJobs();
  expect(invoke).toHaveBeenCalledWith('list-jobs');
  expect(invoke).toHaveBeenCalledWith('list-job-history');
  expect(jobHistory.value.index.truncatedLogs).toEqual(['still going']);
  expect(jobHistory.value.index.totalLogLength).toBe(900);
  expect(runningJobs.value.map((entry) => entry.job.key)).toEqual(['index']);
  expect(trackStartedJob).toHaveBeenCalledWith(expect.objectContaining({ key: 'index' }));
  // Killed by a signal: never left with a null exit code, and not re-announced.
  expect(jobHistory.value.killed.job.exitCode).toBe(139);
  expect(prompt).not.toHaveBeenCalled();
});

it('restores prior-session jobs from the jobs folder after settings init', async () => {
  const prior: DesktopJob = {
    key: 'prior',
    command: '',
    workingDir: '/data/DIVE_Jobs/prior',
    jobType: 'indexing',
    pid: 1,
    title: 'prior job',
    args: { type: JobType.BuildSearchIndex, datasetId: 'fish', method: 'detections' },
    datasetIds: ['fish'],
    exitCode: 0,
    startTime: new Date('2026-01-01'),
    endTime: new Date('2026-01-01'),
  };
  const invoke = mockInvoke({
    'list-jobs': [],
    'list-job-history': [prior],
  });
  vi.stubGlobal('window', { navigator: { userAgent: '' }, diveDesktop: { on: vi.fn(), invoke } });
  const { jobHistory, restoreJobs } = await import('./jobs');
  await restoreJobs();
  expect(jobHistory.value.prior.job.workingDir).toBe('/data/DIVE_Jobs/prior');
  expect(jobHistory.value.prior.errorNotified).toBe(true);
  expect(prompt).not.toHaveBeenCalled();
});

it('lists restored history newest-first regardless of insert order', async () => {
  const older: DesktopJob = {
    key: 'older',
    command: '',
    workingDir: '/jobs/older',
    jobType: 'indexing',
    pid: 1,
    title: 'older',
    args: { type: JobType.BuildSearchIndex, datasetId: 'fish', method: 'detections' },
    datasetIds: ['fish'],
    exitCode: 0,
    startTime: new Date('2026-01-01'),
    endTime: new Date('2026-01-01'),
  };
  const newer: DesktopJob = {
    ...older,
    key: 'newer',
    workingDir: '/jobs/newer',
    title: 'newer',
    startTime: new Date('2026-01-03'),
    endTime: new Date('2026-01-03'),
  };
  // Newest first, as list-job-history returns — previously Object.values().reverse()
  // flipped this to oldest-first in the UI.
  const invoke = mockInvoke({
    'list-jobs': [],
    'list-job-history': [newer, older],
  });
  vi.stubGlobal('window', { navigator: { userAgent: '' }, diveDesktop: { on: vi.fn(), invoke } });
  const { recentHistory, restoreJobs } = await import('./jobs');
  await restoreJobs();
  expect(recentHistory.value.map((entry) => entry.job.key)).toEqual(['newer', 'older']);
});

it('deletes finished jobs from history after the main process removes them', async () => {
  const invoke = mockInvoke({
    'list-jobs': [],
    'list-job-history': [],
    'delete-job-history': undefined,
  });
  vi.stubGlobal('window', { navigator: { userAgent: '' }, diveDesktop: { on: vi.fn(), invoke } });
  const { updateHistory, jobHistory, deleteJobs } = await import('./jobs');
  const job = {
    ...indexingJob(), exitCode: 0, endTime: new Date(), workingDir: '/jobs/a',
  };
  updateHistory(job);
  await deleteJobs([jobHistory.value.index.job]);
  expect(invoke).toHaveBeenCalledWith('delete-job-history', [{ key: 'index', workingDir: '/jobs/a' }]);
  expect(jobHistory.value.index).toBeUndefined();
});

it('keeps a successful exit when an unterminated log line arrives later', async () => {
  const { updateHistory, jobHistory } = await import('./jobs');
  const job = indexingJob();
  updateHistory({ ...job, exitCode: 0, endTime: new Date() });
  updateHistory({ ...job, body: ['last line'] });
  expect(jobHistory.value[job.key].job.exitCode).toBe(0);
  expect(jobHistory.value[job.key].truncatedLogs).toContain('last line');
});
