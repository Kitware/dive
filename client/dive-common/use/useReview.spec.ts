import { effectScope, nextTick } from 'vue';
import type { TrackData } from 'vue-media-annotator/track';
import type { DatasetConfig } from 'dive-common/apispec';
import { createReviewService, ReviewApi } from './useReview';

vi.mock('dive-common/review/frameSource', () => ({
  createFrameSource: vi.fn(() => ({
    frameCount: 1,
    getFrame: vi.fn(),
    dispose: vi.fn(),
  })),
}));

function track(id: number, pairs: [string, number][], frames: number[]): TrackData {
  return {
    id,
    begin: Math.min(...frames),
    end: Math.max(...frames),
    confidencePairs: pairs,
    attributes: {},
    features: frames.map((frame) => ({
      frame, keyframe: true, bounds: [0, 0, 10, 10],
    })),
  };
}

function config(id: string, overrides: Partial<DatasetConfig> = {}): DatasetConfig {
  return {
    id,
    name: `Dataset ${id}`,
    type: 'image-sequence',
    fps: 1,
    createdAt: '',
    subType: null,
    multiCamMedia: null,
    imageData: [{ url: 'a.jpg', filename: 'a.jpg' }],
    videoUrl: undefined,
    ...overrides,
  } as DatasetConfig;
}

function makeApi(tracksById: Record<string, TrackData[]>, overrides: Partial<ReviewApi> = {}): ReviewApi {
  return {
    loadConfig: vi.fn(async (id: string) => config(id)),
    // Fresh copies each call, as a real platform returns them.
    loadDetections: vi.fn(async (id: string) => ({
      version: 2, tracks: JSON.parse(JSON.stringify(tracksById[id] || [])), groups: [], sets: [],
    })),
    saveDetections: vi.fn(async () => undefined),
    listScoringDatasets: vi.fn(async () => [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }]),
    ...overrides,
  };
}

describe('createReviewService', () => {
  it('uses the review-specific dataset list when a platform separates it from scoring', async () => {
    const listReviewDatasets = vi.fn(async () => [{ id: 'rig', name: 'Stereo', type: 'multi' }]);
    const api = makeApi({}, { listReviewDatasets });
    const service = createReviewService({ api });
    await service.refreshAvailable();
    expect(service.available.value).toEqual([{ id: 'rig', name: 'Stereo', type: 'multi' }]);
    expect(api.listScoringDatasets).not.toHaveBeenCalled();
    service.dispose();
  });

  it('uses the web tracks-only reader without loading unused annotation data', async () => {
    const loadReviewTracks = vi.fn(async () => [track(1, [['fish', 0.9]], [0])]);
    const api = makeApi({}, { loadReviewTracks });
    const service = createReviewService({ api });
    await service.addDataset('a');
    expect(loadReviewTracks).toHaveBeenCalledWith('a');
    expect(api.loadDetections).not.toHaveBeenCalled();
    expect(service.items.value.map((item) => item.trackId)).toEqual([1]);
    service.dispose();
  });

  it('does not start queued dataset reads after disposal', async () => {
    let resolve!: (value: DatasetConfig) => void;
    const blocked = new Promise<DatasetConfig>((done) => { resolve = done; });
    const api = makeApi({}, { loadConfig: vi.fn(() => blocked) });
    const service = createReviewService({ api });
    const pending = service.addDatasets(['a', 'b', 'c', 'd', 'e']);
    await vi.waitFor(() => expect(api.loadConfig).toHaveBeenCalledTimes(3));
    service.dispose();
    resolve(config('a'));
    await pending;
    expect(api.loadConfig).toHaveBeenCalledTimes(3);
    expect(api.loadDetections).not.toHaveBeenCalled();
    await service.addDataset('f');
    expect(api.loadConfig).toHaveBeenCalledTimes(3);
  });

  it('keeps deferred datasets queued until loadQueued', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.9]], [0])] });
    const service = createReviewService({ api });
    await service.addDataset('a', { id: 'a', name: 'Alpha' }, { defer: true });
    expect(service.datasets.value.map((d) => d.status)).toEqual(['queued']);
    expect(api.loadDetections).not.toHaveBeenCalled();
    await service.loadQueued();
    expect(service.datasets.value.map((d) => [d.status, d.trackCount])).toEqual([['ready', 1]]);
    expect(api.loadDetections).toHaveBeenCalledTimes(1);
  });

  it('queues the resolved parent for a deferred camera pick and skips duplicates', async () => {
    const resolveReviewDatasetId = vi.fn(async (id: string) => (id === 'leftFolder' ? 'rig' : id));
    const api = makeApi({
      'rig/left': [track(1, [['fish', 1]], [0])],
      'rig/right': [track(1, [['fish', 1]], [0])],
    }, {
      resolveReviewDatasetId,
      loadConfig: vi.fn(async (id: string) => (id === 'rig'
        ? config('rig', {
          type: 'multi',
          name: 'Stereo',
          multiCamMedia: {
            defaultDisplay: 'left',
            cameras: {
              left: { type: 'image-sequence', imageData: [{ url: 'l.jpg', filename: 'l.jpg' }], videoUrl: '' },
              right: { type: 'image-sequence', imageData: [{ url: 'r.jpg', filename: 'r.jpg' }], videoUrl: '' },
            },
          },
        })
        : config(id))),
    });
    const service = createReviewService({ api });
    await service.addDataset('leftFolder', { id: 'leftFolder', name: 'left' }, { defer: true });
    expect(resolveReviewDatasetId).toHaveBeenCalledWith('leftFolder');
    expect(service.datasets.value).toMatchObject([{ id: 'rig', status: 'queued' }]);
    expect(api.loadConfig).not.toHaveBeenCalled();
    await service.loadQueued();
    expect(service.datasets.value).toMatchObject([{ id: 'rig', status: 'ready' }]);
    // Deferred browse of a camera folder must not sit beside the loaded rig.
    await service.addDataset('leftFolder', { id: 'leftFolder', name: 'left' }, { defer: true });
    expect(service.datasets.value).toEqual([expect.objectContaining({ id: 'rig', status: 'ready' })]);
    service.dispose();
  });

  it('loads datasets, prefers peekConfig, and builds items for a query', async () => {
    const peekConfig = vi.fn(async (id: string) => config(id));
    const api = makeApi({
      a: [track(1, [['fish', 0.9]], [0, 1, 2]), track(2, [['shark', 0.3]], [4])],
    }, { peekConfig });
    const service = createReviewService({ api });
    await service.refreshAvailable();
    await service.addDatasets(['a', 'a']);
    expect(peekConfig).toHaveBeenCalledTimes(1);
    expect(api.loadConfig).not.toHaveBeenCalled();
    expect(service.datasets.value).toHaveLength(1);
    expect(service.datasets.value[0]).toMatchObject({
      id: 'a', name: 'Alpha', status: 'ready', trackCount: 2, croppable: true,
    });
    expect(service.typeCounts.value).toEqual([
      { type: '', count: 2 }, { type: 'fish', count: 1 }, { type: 'shark', count: 1 },
    ]);
    service.query.threshold = 0.5;
    expect(service.typeCounts.value).toEqual([{ type: '', count: 1 }, { type: 'fish', count: 1 }]);
    expect(service.items.value.map((i) => i.key)).toEqual(['a#1', 'a#2']);

    service.query.threshold = 0.5;
    service.runQuery();
    expect(service.stale.value).toBe(false);
    expect(service.items.value.map((i) => i.key)).toEqual(['a#1']);
    expect(service.items.value[0].frames).toHaveLength(3);
  });

  it('lists a multicamera sequence once while loading, grouping, reloading, and removing its cameras', async () => {
    const api = makeApi({ 'm/left': [track(1, [['fish', 1]], [0])], 'm/right': [track(1, [['fish', 1]], [0])] }, {
      loadConfig: vi.fn(async (id: string) => (id === 'm'
        ? config(id, {
          type: 'multi',
          multiCamMedia: {
            defaultDisplay: 'left',
            cameras: {
              left: { type: 'image-sequence', imageData: [], videoUrl: '' },
              right: { type: 'image-sequence', imageData: [], videoUrl: '' },
            },
          },
        })
        : config(id))),
    });
    const service = createReviewService({ api });
    await service.addDataset('m', { id: 'm', name: 'Rig' });
    expect(service.datasets.value.map((d) => [d.id, d.name, d.status])).toEqual([
      ['m', 'Rig', 'ready'],
    ]);
    expect(service.datasets.value[0].trackCount).toBe(1);
    expect(service.entries.value).toHaveLength(1);
    expect(service.entries.value[0].items).toHaveLength(2);
    expect(service.typeCounts.value).toEqual([{ type: '', count: 1 }, { type: 'fish', count: 1 }]);
    await service.reloadDataset('m');
    expect(service.entries.value[0].items).toHaveLength(2);
    service.removeDataset('m');
    expect(service.datasets.value).toEqual([]);
    expect(service.entries.value).toEqual([]);
    await service.addDataset('m', { id: 'm', name: 'Rig' });
    expect(service.datasets.value).toHaveLength(1);
    expect(service.entries.value[0].items).toHaveLength(2);
  });

  it('reassigns and accepts types, tracks pending edits, and saves them', async () => {
    const api = makeApi({
      a: [track(1, [['fish', 0.6], ['shark', 0.4]], [0]), track(2, [['fish', 0.9]], [0])],
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.query.type = 'fish';
    service.query.threshold = 0;
    service.runQuery();
    const first = service.items.value.find((i) => i.trackId === 1)!;
    const second = service.items.value.find((i) => i.trackId === 2)!;

    service.assignType(first, 'shark');
    expect(service.currentType(first)).toEqual({ type: 'shark', confidence: 1 });
    expect(service.trackOf('a', 1)?.confidencePairs).toEqual([['shark', 1]]);
    expect(service.isPending(first)).toBe(true);
    expect(service.pendingCount.value).toBe(1);
    // The grid keeps the item until the query is run again.
    expect(service.items.value).toHaveLength(2);

    service.acceptType(second);
    expect(service.trackOf('a', 2)?.confidencePairs).toEqual([['fish', 1]]);
    expect(service.pendingCount.value).toBe(2);

    await service.save();
    expect(api.saveDetections).toHaveBeenCalledTimes(1);
    const [datasetId, args] = (api.saveDetections as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(datasetId).toBe('a');
    expect(args.tracks.upsert.map((t: TrackData) => t.id).sort()).toEqual([1, 2]);
    expect(args.groups).toEqual({ upsert: [], delete: [] });
    expect(service.pendingCount.value).toBe(0);
    expect(service.error.value).toBeNull();
  });

  it('edits a keyframe box and points, marks the track pending, and refreshes the item', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.6]], [0, 4])] });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.query.type = '';
    service.query.threshold = 0;
    service.runQuery();
    const [item] = service.items.value;
    expect(item.primary.bounds).toEqual([0, 0, 10, 10]);

    service.updateGeometry(item, 4, { bounds: [22.4, 8, 2.6, 30], head: [5, 5], tail: [9, 9] });
    const feature = service.trackOf('a', 1)?.features.find((f) => f.frame === 4);
    expect(feature?.bounds).toEqual([3, 8, 22, 30]);
    expect(feature?.head).toEqual([5, 5]);
    const keys = feature?.geometry?.features.map((g) => (g.properties as { key: string }).key).sort();
    expect(keys).toEqual(['HeadTails', 'head', 'tail']);
    expect(item.frames.find((f) => f.frame === 4)).toMatchObject({ bounds: [3, 8, 22, 30], head: [5, 5], tail: [9, 9] });
    expect(item.primary.bounds).toEqual([0, 0, 10, 10]);
    expect(service.isPending(item)).toBe(true);

    service.updateGeometry(item, 4, { tail: null });
    expect(feature?.tail).toBeUndefined();
    expect(feature?.geometry?.features.map((g) => (g.properties as { key: string }).key)).toEqual(['head']);
  });

  it('groups a track across cameras, adds boxes where a side is missing, and deletes tracks', async () => {
    const api = makeApi({ 'm/left': [track(3, [['fish', 1]], [0, 4])], 'm/right': [track(3, [['fish', 1]], [4])] }, {
      loadConfig: vi.fn(async (id: string) => (id === 'm'
        ? config(id, {
          type: 'multi',
          multiCamMedia: {
            defaultDisplay: 'left',
            cameras: {
              left: { type: 'image-sequence', imageData: [], videoUrl: '' },
              right: { type: 'image-sequence', imageData: [], videoUrl: '' },
            },
          },
        })
        : config(id))),
    });
    const service = createReviewService({ api });
    await service.addDataset('m', { id: 'm', name: 'Rig' });
    service.query.threshold = 0;
    service.runQuery();

    expect(service.entries.value).toHaveLength(1);
    const [entry] = service.entries.value;
    expect(entry.labels).toEqual(['left', 'right']);
    expect(service.statistics.value.sequences).toHaveLength(1);
    expect(service.statistics.value.sequences[0]).toMatchObject({ id: 'm', cameraCount: 2 });
    expect(service.statistics.value.sequences[0].tracks).toHaveLength(1);
    expect(service.parentOf('m/right')).toBe('m');
    const right = entry.items[1];
    expect(right.frames.map((f) => f.missing ?? false)).toEqual([true, false]);

    service.addKeyframe(right, 0, right.frames[0].bounds!);
    expect(service.trackOf('m/right', 3)?.features.map((f) => f.frame)).toEqual([0, 4]);
    expect(service.trackOf('m/right', 3)?.begin).toBe(0);
    expect(service.entries.value[0].items[1].frames.every((f) => !f.missing)).toBe(true);
    expect(service.pendingCount.value).toBe(1);

    service.deleteTrack(entry.items[0]);
    service.deleteTrack(entry.items[1]);
    expect(service.entries.value).toHaveLength(0);
    expect(service.pendingCount.value).toBe(2);
    await service.save();
    const { calls } = (api.saveDetections as ReturnType<typeof vi.fn>).mock;
    expect(calls.map(([id, args]) => [id, args.tracks.delete])).toEqual([['m/left', [3]], ['m/right', [3]]]);
    expect(service.pendingCount.value).toBe(0);
  });

  it('reports a sequence timeline from its first camera in rig order, whichever loads first', async () => {
    const api = makeApi({ 'm/left': [track(1, [['fish', 1]], [0, 9])], 'm/right': [track(1, [['fish', 1]], [0, 29])] }, {
      loadConfig: vi.fn(async (id: string) => {
        if (id === 'm') {
          return config(id, {
            type: 'multi',
            multiCamMedia: {
              defaultDisplay: 'left',
              cameras: {
                left: { type: 'image-sequence', imageData: [], videoUrl: '' },
                right: { type: 'image-sequence', imageData: [], videoUrl: '' },
              },
            },
          });
        }
        if (id === 'm/left') await new Promise((resolve) => { setTimeout(resolve, 5); });
        return config(id, { fps: id === 'm/left' ? 10 : 30 });
      }),
    });
    const service = createReviewService({ api });
    await service.addDataset('m', { id: 'm', name: 'Rig' });
    expect(service.statistics.value.sequences[0]).toMatchObject({ framesPerUnit: 10, lastFrame: 9 });
    service.dispose();
  });

  it('reports a failed save and keeps the edits pending', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.6]], [0])] }, {
      saveDetections: vi.fn(async () => { throw new Error('disk full'); }),
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.runQuery();
    service.assignType(service.items.value[0], 'shark');
    await service.save();
    expect(service.error.value).toBe('disk full');
    expect(service.pendingCount.value).toBe(1);
  });

  it('keeps edits and deletions made while a save is in flight', async () => {
    let resolveFirst: (() => void) | undefined;
    const api = makeApi({
      a: [track(1, [['fish', 0.6]], [0]), track(2, [['shark', 0.4]], [0]), track(3, [['ray', 0.5]], [0])],
    }, {
      saveDetections: vi.fn(() => new Promise<void>((resolve) => { resolveFirst = resolve; })),
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.query.threshold = 0;
    service.runQuery();
    const first = service.items.value.find((i) => i.trackId === 1)!;
    const second = service.items.value.find((i) => i.trackId === 2)!;
    const third = service.items.value.find((i) => i.trackId === 3)!;

    service.assignType(first, 'shark');
    const savePromise = service.save();
    await Promise.resolve();
    expect(api.saveDetections).toHaveBeenCalledTimes(1);
    expect((api.saveDetections as ReturnType<typeof vi.fn>).mock.calls[0][1].tracks.upsert
      .map((t: TrackData) => t.id)).toEqual([1]);

    // A later edit of another track, a re-edit of the submitted track, and a
    // deletion must all survive acknowledgement of the first request.
    service.assignType(second, 'fish');
    service.assignType(first, 'ray');
    service.deleteTrack(third);
    expect(service.pendingCount.value).toBe(3);

    resolveFirst?.();
    await savePromise;
    expect(service.pendingCount.value).toBe(3);
    expect(service.isPending(first)).toBe(true);
    expect(service.isPending(second)).toBe(true);
    expect(service.trackOf('a', 1)?.confidencePairs).toEqual([['ray', 1]]);

    (api.saveDetections as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await service.save();
    expect(api.saveDetections).toHaveBeenCalledTimes(2);
    const secondArgs = (api.saveDetections as ReturnType<typeof vi.fn>).mock.calls[1][1];
    expect(secondArgs.tracks.upsert.map((t: TrackData) => t.id).sort()).toEqual([1, 2]);
    expect(secondArgs.tracks.delete).toEqual([3]);
    expect(service.pendingCount.value).toBe(0);
  });

  it('sends a snapshot so mid-flight edits do not alter the in-flight payload', async () => {
    let resolveFirst: (() => void) | undefined;
    const api = makeApi({ a: [track(1, [['fish', 0.6]], [0])] }, {
      saveDetections: vi.fn(() => new Promise<void>((resolve) => { resolveFirst = resolve; })),
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.runQuery();
    const [item] = service.items.value;
    service.assignType(item, 'shark');
    const savePromise = service.save();
    await Promise.resolve();
    service.assignType(item, 'ray');
    resolveFirst?.();
    await savePromise;

    const firstUpsert = (api.saveDetections as ReturnType<typeof vi.fn>).mock.calls[0][1]
      .tracks.upsert[0] as TrackData;
    expect(firstUpsert.confidencePairs).toEqual([['shark', 1]]);
    expect(service.trackOf('a', 1)?.confidencePairs).toEqual([['ray', 1]]);
    expect(service.pendingCount.value).toBe(1);
  });

  it('discards edits by reloading the changed datasets', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.6]], [0])] });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.runQuery();
    service.assignType(service.items.value[0], 'shark');
    await service.discardChanges();
    expect(api.loadDetections).toHaveBeenCalledTimes(2);
    expect(service.pendingCount.value).toBe(0);
    expect(service.trackOf('a', 1)?.confidencePairs).toEqual([['fish', 0.6]]);
  });

  it('marks a dataset that failed to load and lets it be removed', async () => {
    const api = makeApi({}, {
      loadDetections: vi.fn(async () => { throw new Error('missing'); }),
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    expect(service.datasets.value[0]).toMatchObject({ status: 'error', error: 'missing' });
    service.removeDataset('a');
    await nextTick();
    expect(service.datasets.value).toHaveLength(0);
    expect(service.typeCounts.value).toEqual([{ type: '', count: 0 }]);
  });
});
describe('review session regressions', () => {
  it('does not strand another dataset when one is removed during loading', async () => {
    let finish!: (value: Awaited<ReturnType<ReviewApi['loadDetections']>>) => void;
    const api = makeApi({}, {
      loadDetections: vi.fn(() => new Promise<Awaited<ReturnType<ReviewApi['loadDetections']>>>((resolve) => { finish = resolve; })),
    });
    const service = createReviewService({ api });
    await service.addDataset('a', undefined, { defer: true });
    const loading = service.addDataset('b');
    await Promise.resolve();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    service.removeDataset('a');
    finish({
      tracks: [], groups: [], sets: [], version: 2,
    });
    await loading;
    expect(service.datasets.value[0].status).toBe('ready');
    service.dispose();
  });

  it('edits both cameras when only one meets the type threshold', async () => {
    const api = makeApi({
      'm/left': [track(1, [['fish', 0.9]], [0])],
      'm/right': [track(1, [['fish', 0.2]], [0])],
    }, {
      loadConfig: vi.fn(async (id) => (id === 'm' ? config(id, {
        type: 'multi',
        multiCamMedia: {
          defaultDisplay: 'left',
          cameras: {
            left: { type: 'image-sequence', imageData: [], videoUrl: '' },
            right: { type: 'image-sequence', imageData: [], videoUrl: '' },
          },
        },
      }) : config(id))),
    });
    const service = createReviewService({ api });
    await service.addDataset('m');
    service.query.type = 'fish';
    service.query.threshold = 0.5;
    service.runQuery();
    expect(service.entries.value[0].items).toHaveLength(2);
    service.entries.value[0].items.forEach((item) => service.assignType(item, 'shark'));
    await service.save();
    const { calls } = (api.saveDetections as ReturnType<typeof vi.fn>).mock;
    expect(calls.map(([id, args]) => [id, args.tracks.upsert[0].confidencePairs])).toEqual([
      ['m/left', [['shark', 1]]], ['m/right', [['shark', 1]]],
    ]);
    service.dispose();
  });

  it('keeps query watches and dirty counts active after the owner unmounts', async () => {
    const scope = effectScope();
    const service = scope.run(() => createReviewService({
      api: makeApi({ a: [track(1, [['fish', 0.9]], [0]), track(2, [['shark', 0.8]], [0])] }),
    }))!;
    await service.addDataset('a');
    expect(service.pendingCount.value).toBe(0);
    scope.stop();
    service.query.type = 'shark';
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(service.items.value.map((item) => item.trackId)).toEqual([2]);
    service.assignType(service.items.value[0], 'ray');
    expect(service.pendingCount.value).toBe(1);
    service.dispose();
  });

  it('reports failure and retains edits when discard cannot reload', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.9]], [0])] });
    const service = createReviewService({ api });
    await service.addDataset('a');
    service.assignType(service.items.value[0], 'shark');
    api.loadDetections = vi.fn(async () => { throw new Error('offline'); });
    expect(await service.discardChanges()).toBe(false);
    expect(service.pendingCount.value).toBe(1);
    expect(service.datasets.value[0].status).toBe('error');
    service.dispose();
  });
});

it('refreshes viewer changes before another review edit is saved', async () => {
  const stored = { a: [track(1, [['fish', 0.9]], [0])] };
  const api = makeApi(stored);
  const service = createReviewService({ api });
  await service.addDataset('a');
  stored.a[0].features[0].bounds = [20, 20, 40, 40];
  expect(await service.refreshOnResume()).toBe(true);
  service.assignType(service.items.value[0], 'shark');
  await service.save();
  const args = (api.saveDetections as ReturnType<typeof vi.fn>).mock.calls[0][1];
  expect(args.tracks.upsert[0].features[0].bounds).toEqual([20, 20, 40, 40]);
  service.dispose();
});

it('does not expose stale tracks if the resume refresh fails', async () => {
  const api = makeApi({ a: [track(1, [['fish', 0.9]], [0])] });
  const service = createReviewService({ api });
  await service.addDataset('a');
  (api.loadDetections as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('offline'));
  expect(await service.refreshOnResume()).toBe(false);
  expect(service.items.value).toEqual([]);
  expect(service.trackOf('a', 1)).toBeUndefined();
  expect(service.datasets.value[0].status).toBe('error');
  service.dispose();
});

it('preserves dirty data instead of replacing it on resume', async () => {
  const service = createReviewService({ api: makeApi({ a: [track(1, [['fish', 0.9]], [0])] }) });
  await service.addDataset('a');
  service.assignType(service.items.value[0], 'shark');
  expect(await service.refreshOnResume()).toBe(false);
  expect(service.pendingCount.value).toBe(1);
  expect(service.trackOf('a', 1)?.confidencePairs).toEqual([['shark', 1]]);
  service.dispose();
});

describe('adopting outside tracks', () => {
  it('finds the overlapping track on a frame, inserts new ones under free ids, and builds items for them', async () => {
    const service = createReviewService({ api: makeApi({ a: [track(4, [['fish', 0.9]], [0, 1])] }) });
    expect(await service.ensureLoaded('a')).toBe(true);
    expect(service.findTrackAt('a', 1, [1, 1, 9, 9])?.id).toBe(4);
    expect(service.findTrackAt('a', 1, [50, 50, 60, 60])).toBeUndefined();
    expect(service.findTrackAt('a', 2, [0, 0, 10, 10])).toBeUndefined();

    const inserted = service.insertTrack('a', {
      begin: 7, end: 7, confidencePairs: [['crab', 1]], attributes: {}, features: [{ frame: 7, keyframe: true, bounds: [2, 2, 8, 8] }],
    });
    expect(inserted?.id).toBe(5);
    expect(service.pendingCount.value).toBe(1);
    expect(service.itemFor('a', 5, 'result:1')).toMatchObject({
      key: 'result:1', datasetId: 'a', trackId: 5, type: 'crab', primary: { frame: 7, bounds: [2, 2, 8, 8] },
    });
    expect(service.itemFor('a', 99)).toBeNull();
    service.dispose();
  });

  it('waits for a load already in flight', async () => {
    const service = createReviewService({ api: makeApi({ a: [track(1, [['fish', 0.9]], [0])] }) });
    const adding = service.addDataset('a');
    expect(await service.ensureLoaded('a')).toBe(true);
    await adding;
    expect(service.trackOf('a', 1)).toBeDefined();
    service.dispose();
  });

  it('retries ensureLoaded after a previous load error', async () => {
    const api = makeApi({}, {
      loadDetections: vi.fn()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ tracks: [track(1, [['fish', 0.9]], [0])], groups: [] }),
    });
    const service = createReviewService({ api });
    await service.addDataset('a');
    expect(service.datasets.value[0].status).toBe('error');
    expect(await service.ensureLoaded('a')).toBe(true);
    expect(service.datasets.value[0].status).toBe('ready');
    expect(service.trackOf('a', 1)).toBeDefined();
    service.dispose();
  });
});

describe('discarding and deleting tracks by id', () => {
  it('forgets an unsaved insert without deleting anything, and deletes by id', async () => {
    const api = makeApi({ a: [track(1, [['fish', 0.9]], [0])] });
    const service = createReviewService({ api });
    await service.addDataset('a');
    const inserted = service.insertTrack('a', {
      begin: 2, end: 2, confidencePairs: [['crab', 1]], attributes: {}, features: [{ frame: 2, keyframe: true, bounds: [0, 0, 5, 5] }],
    })!;
    expect(service.tracksOf('a').map((t) => t.id)).toEqual([1, inserted.id]);
    service.discardTrack('a', inserted.id);
    expect(service.tracksOf('a').map((t) => t.id)).toEqual([1]);
    expect(service.pendingCount.value).toBe(0);

    service.deleteTrackById('a', 1);
    expect(service.tracksOf('a')).toEqual([]);
    await service.save();
    expect(api.saveDetections).toHaveBeenCalledWith('a', expect.objectContaining({
      tracks: { upsert: [], delete: [1] },
    }));
    service.dispose();
  });
});
