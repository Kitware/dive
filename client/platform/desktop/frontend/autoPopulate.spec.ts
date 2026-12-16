import type { SegmentationPredictResponse } from 'dive-common/apispec';
import Track from 'vue-media-annotator/track';
import { headTailFeatures } from 'vue-media-annotator/headTail';
import populateAnnotation, { hasAutomaticLine } from './autoPopulate';

function harness() {
  const track = new Track(1, { features: [{ frame: 0, keyframe: true, bounds: [0, 0, 10, 10] }] });
  const services = {
    getTrack: () => track,
    getMedia: vi.fn(async () => ({ imagePath: 'image.png', frameTime: 2 })),
    ensureReady: vi.fn(async (): Promise<void> => undefined),
    predict: vi.fn(async (): Promise<SegmentationPredictResponse> => ({
      success: true, polygon: [[0, 0], [10, 0], [10, 10]] as [number, number][],
    })),
    keypoints: vi.fn(async () => ({ success: true, head: [1, 1] as [number, number], tail: [9, 9] as [number, number] })),
  };
  const run = () => populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 10, 10],
  }, { mask: true, points: true }, services);
  return { track, services, run };
}

it('prompts a drawn box with the box itself, not a point in it', async () => {
  const h = harness();
  await h.run();
  expect(h.services.predict).toHaveBeenCalledWith(expect.objectContaining({
    box: [0, 0, 10, 10], points: [], pointLabels: [], multimaskOutput: false,
  }));
});

it('reports an empty mask instead of silently completing', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({ success: true, polygon: [] });
  await expect(h.run()).rejects.toThrow('no mask');
  expect(h.services.keypoints).not.toHaveBeenCalled();
});

it('reports segmentation failures and does not mutate the annotation', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({ success: false, polygon: [] });
  await expect(h.run()).rejects.toThrow('Segmentation failed');
  expect(h.track.getFeature(0)[0]?.geometry).toBeUndefined();
});

it('keeps a successful mask when keypoint extraction throws', async () => {
  const h = harness();
  h.services.keypoints.mockRejectedValue(new Error('Model unavailable'));
  await expect(h.run()).rejects.toThrow('Mask added, but head/tail extraction failed: Model unavailable');
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
  expect(h.track.getFeature(0)[0]?.bounds).toEqual([0, 0, 10, 10]);
});

it('reports an unsuccessful keypoint response while retaining the mask', async () => {
  const h = harness();
  h.services.keypoints.mockResolvedValue({ success: false, head: [0, 0], tail: [0, 0] });
  await expect(h.run()).rejects.toThrow('Mask added, but head/tail extraction failed');
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
});

it('writes the mask before waiting for points and preserves edits made during that wait', async () => {
  const h = harness();
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const startedPoints = new Promise<void>((resolve) => { started = resolve; });
  h.services.keypoints.mockImplementation(async () => {
    started();
    await waiting;
    return { success: true, head: [1, 1], tail: [9, 9] };
  });
  const job = h.run();
  await startedPoints;
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
  h.track.setFeature({ frame: 0, bounds: [20, 20, 30, 30] }, headTailFeatures([[21, 21], [29, 29]]));
  finish();
  expect(await job).toBe('changed');
  expect(h.track.getFeature(0)[0]?.bounds).toEqual([20, 20, 30, 30]);
  expect(h.track.getFeature(0)[0]?.head).toEqual([21, 21]);
});

it('waits for media and initialization, then supplies the captured video time', async () => {
  const h = harness();
  let ready!: () => void;
  h.services.ensureReady.mockImplementation(() => new Promise<void>((resolve) => { ready = resolve; }));
  const job = h.run();
  await Promise.resolve();
  expect(h.services.predict).not.toHaveBeenCalled();
  ready();
  expect(await job).toBe('applied');
  expect(h.services.predict).toHaveBeenCalledWith(expect.objectContaining({ imagePath: 'image.png', frameTime: 2 }));
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
  expect(h.track.getFeature(0)[0]?.head).toEqual([1, 1]);
});

it('can populate a later annotation after a prediction returns no mask', async () => {
  const h = harness();
  h.services.predict.mockResolvedValueOnce({ success: true, polygon: [] });
  await expect(h.run()).rejects.toThrow('no mask');
  expect(await h.run()).toBe('applied');
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
});

const components = [
  { exterior: [[0, 0], [10, 0], [10, 10]] as [number, number][], holes: [[[2, 2], [4, 2], [4, 4]] as [number, number][]] },
  { exterior: [[20, 0], [30, 0], [30, 10]] as [number, number][], holes: [] },
];

it('preserves all components and holes on one fish and uses the full mask for points', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({ success: true, polygons: components });
  expect(await h.run()).toBe('applied');
  const polygons = h.track.getPolygonFeatures(0);
  expect(polygons).toHaveLength(2);
  expect(polygons[0].geometry.coordinates).toEqual([
    [...components[0].exterior, components[0].exterior[0]],
    [...components[0].holes[0], components[0].holes[0][0]],
  ]);
  expect(polygons[1].geometry.coordinates).toEqual([
    [...components[1].exterior, components[1].exterior[0]],
  ]);
  expect(polygons[0].key).not.toBe(polygons[1].key);
  expect(h.services.keypoints).toHaveBeenCalledWith(components[0].exterior, components);
  expect(h.track.getFeature(0)[0]?.head).toEqual([1, 1]);
});

it('prefers the full mask over the legacy polygon and retains it when points fail', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({
    success: true, polygon: components[0].exterior, polygons: components,
  });
  h.services.keypoints.mockRejectedValue(new Error('Unavailable'));
  await expect(h.run()).rejects.toThrow('Mask added');
  expect(h.track.getPolygonFeatures(0)).toHaveLength(2);
});

it('uses every component for line-derived bounds even if legacy bounds cover only one', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({
    success: true, polygons: components, bounds: [0, 0, 10, 10],
  });
  expect(await populateAnnotation({
    camera: 'singleCam',
    trackId: 1,
    frameNum: 0,
    source: 'line',
    line: [[0, 0], [30, 10]],
  }, { mask: true, points: true }, h.services)).toBe('applied');
  expect(h.track.getFeature(0)[0]?.bounds).toEqual([0, 0, 30, 10]);
  expect(h.track.getPolygonFeatures(0)).toHaveLength(2);
  expect(h.services.keypoints).not.toHaveBeenCalled();
});

it('refits a stereo-mapped box to a mask that landed elsewhere, but keeps one the mask agrees with', async () => {
  const far = harness();
  far.services.predict.mockResolvedValue({ success: true, polygon: [[30, 30], [50, 30], [50, 50], [30, 50]] });
  expect(await populateAnnotation({
    camera: 'right', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 10, 10],
  }, { mask: true, points: false, fitBoxToMask: true }, far.services)).toBe('applied');
  expect(far.track.getFeature(0)[0]?.bounds).toEqual([30, 30, 50, 50]);

  const near = harness();
  near.services.predict.mockResolvedValue({ success: true, polygon: [[1, 1], [9, 1], [9, 9], [1, 9]] });
  await populateAnnotation({
    camera: 'right', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 10, 10],
  }, { mask: true, points: false, fitBoxToMask: true }, near.services);
  expect(near.track.getFeature(0)[0]?.bounds).toEqual([0, 0, 10, 10]);

  const drawn = harness();
  drawn.services.predict.mockResolvedValue({ success: true, polygon: [[30, 30], [50, 30], [50, 50], [30, 50]] });
  await populateAnnotation({
    camera: 'left', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 10, 10],
  }, { mask: true, points: false }, drawn.services);
  expect(drawn.track.getFeature(0)[0]?.bounds).toEqual([0, 0, 10, 10]);
});

it('derives head/tail for a point-segmented mask without predicting again', async () => {
  const h = harness();
  h.track.setFeature({ frame: 0, keyframe: true }, [{
    type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] }, properties: { key: 'SegmentationPolygon' },
  }]);
  expect(await populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'mask', polygons: components,
  }, { mask: true, points: true }, h.services)).toBe('applied');
  expect(h.services.predict).not.toHaveBeenCalled();
  expect(h.services.getMedia).not.toHaveBeenCalled();
  expect(h.services.keypoints).toHaveBeenCalledWith(components[0].exterior, components);
  expect(h.track.getFeature(0)[0]?.head).toEqual([1, 1]);
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);

  const lined = harness();
  lined.track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[2, 2], [8, 8]]));
  await populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'mask', polygons: components,
  }, { mask: true, points: true }, lined.services);
  expect(lined.services.keypoints).not.toHaveBeenCalled();
  expect(lined.track.getFeature(0)[0]?.head).toEqual([2, 2]);
});

it('replaces the head/tail it derived itself after another click, but never one the user moved', async () => {
  const h = harness();
  const onLine = vi.fn();
  const populate = (ownLine: [number, number][] | null) => populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'mask', polygons: components,
  }, {
    mask: false, points: true, ownLine, onLine,
  }, h.services);
  await populate(null);
  expect(onLine).toHaveBeenCalledWith([[1, 1], [9, 9]]);
  h.services.keypoints.mockResolvedValue({ success: true, head: [2, 2], tail: [8, 8] });
  await populate([[1, 1], [9, 9]]);
  expect(h.track.getFeature(0)[0]?.head).toEqual([2, 2]);
  h.track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[3, 3], [7, 7]]));
  h.services.keypoints.mockClear();
  await populate([[2, 2], [8, 8]]);
  expect(h.services.keypoints).not.toHaveBeenCalled();
  expect(h.track.getFeature(0)[0]?.head).toEqual([3, 3]);
});

it('re-derives an untouched automatic head/tail when an existing detection is segmented again', async () => {
  const oldMask = [{ exterior: [[0, 0], [10, 0], [10, 10]] as [number, number][], holes: [] }];
  const newMask = [{ exterior: [[20, 20], [40, 20], [40, 30]] as [number, number][], holes: [] }];
  // The line the old mask yields; stored the other way round, as the user may have flipped it.
  const derive = (polygon: [number, number][]) => (polygon === oldMask[0].exterior
    ? { success: true, head: [1, 1] as [number, number], tail: [9, 9] as [number, number] }
    : { success: true, head: [21, 21] as [number, number], tail: [39, 29] as [number, number] });
  const resegment = (h: ReturnType<typeof harness>) => populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'mask', polygons: newMask, maskBounds: [20, 20, 40, 30], replaces: oldMask,
  }, { mask: false, points: true }, h.services);

  const untouched = harness();
  untouched.services.keypoints.mockImplementation(((polygon: [number, number][]) => Promise.resolve(derive(polygon))) as never);
  untouched.track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 40, 30] }, headTailFeatures([[9, 9.4], [1.3, 1]]));
  expect(await resegment(untouched)).toBe('applied');
  // The head stays on the end it was on, and the box drops the old line.
  expect(untouched.track.getFeature(0)[0]).toMatchObject({ head: [39, 29], tail: [21, 21], bounds: [20, 20, 40, 30] });

  const moved = harness();
  moved.services.keypoints.mockImplementation(((polygon: [number, number][]) => Promise.resolve(derive(polygon))) as never);
  moved.track.setFeature({ frame: 0, keyframe: true, bounds: [0, 0, 40, 30] }, headTailFeatures([[1, 1], [5, 9]]));
  expect(await resegment(moved)).toBe('applied');
  expect(moved.track.getFeature(0)[0]).toMatchObject({ head: [1, 1], tail: [5, 9], bounds: [0, 0, 40, 30] });
  expect(moved.services.keypoints).toHaveBeenCalledTimes(1);
});

it('keeps a line the user gave spine points, even with both ends where they were derived', async () => {
  const mask = [{ exterior: [[0, 0], [10, 0], [10, 10]] as [number, number][], holes: [] }];
  const h = harness();
  h.track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[1, 1], [6, 3], [9, 9]]));
  const onLineReplaced = vi.fn();
  // Neither the replaced mask nor the line derived this session claims it.
  await populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'mask', polygons: components, replaces: mask,
  }, {
    mask: false, points: true, ownLine: [[1, 1], [9, 9]], onLineReplaced,
  }, h.services);
  expect(h.track.getFeatureGeometry(0, { type: 'LineString' })[0].geometry)
    .toMatchObject({ coordinates: [[1, 1], [6, 3], [9, 9]] });
  expect(onLineReplaced).not.toHaveBeenCalled();
});

it('tells an automatic line from one the user placed', async () => {
  const h = harness();
  const automatic = (own?: [number, number][]) => hasAutomaticLine(h.track, 0, own, h.services.keypoints);
  expect(await automatic()).toBe(false);
  h.track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[9, 9], [1, 1]]));
  expect(await automatic()).toBe(false); // no mask to have come from
  expect(await automatic([[9, 9], [1, 1]])).toBe(true);
  h.track.setFeature({ frame: 0, keyframe: true }, [{
    type: 'Feature', properties: { key: '' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [10, 0], [10, 10], [0, 0]]] },
  }]);
  expect(await automatic()).toBe(true);
  h.track.setFeature({ frame: 0, keyframe: true }, headTailFeatures([[9, 9], [4, 1]]));
  expect(await automatic()).toBe(false);
});

it('turns an interpolated frame into a keyframe that keeps its interpolated box', async () => {
  const track = new Track(1, { begin: 0, end: 4 });
  track.setFeature({
    frame: 0, keyframe: true, interpolate: true, bounds: [0, 0, 10, 10],
  });
  track.setFeature({
    frame: 4, keyframe: true, interpolate: true, bounds: [40, 0, 50, 10],
  });
  const h = harness();
  const populate = (points: boolean, mask: boolean, frameNum: number) => populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum, interpolated: true, source: 'box', bounds: [10 * frameNum, 0, 10 + 10 * frameNum, 10],
  }, { mask, points }, { ...h.services, getTrack: () => track });
  const stale = await populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 2, interpolated: true, source: 'box', bounds: [2, 0, 12, 10],
  }, { mask: true, points: true }, { ...h.services, getTrack: () => track });
  expect(stale).toBe('changed');
  expect(h.services.predict).not.toHaveBeenCalled();
  expect(await populate(true, true, 2)).toBe('applied');
  expect(track.features[2]).toMatchObject({
    keyframe: true, interpolate: true, bounds: [20, 0, 30, 10], head: [1, 1], tail: [9, 9],
  });
  expect(track.getPolygonFeatures(2)).toHaveLength(1);
  // Points alone still need the keyframe, and the frames around it keep interpolating.
  expect(await populate(true, false, 1)).toBe('applied');
  expect(track.features[1]).toMatchObject({ keyframe: true, bounds: [10, 0, 20, 10], head: [1, 1] });
  expect(track.getFeature(3)[0]).toMatchObject({ keyframe: false, bounds: [30, 0, 40, 10] });
});

it('populates every frame of an interpolated run whose boxes fall between pixels', async () => {
  const track = new Track(1, { begin: 0, end: 7 });
  track.setFeature({
    frame: 0, keyframe: true, interpolate: true, bounds: [0, 0, 10, 10],
  });
  track.setFeature({
    frame: 7, keyframe: true, interpolate: true, bounds: [3, 0, 13, 10],
  });
  const h = harness();
  const services = { ...h.services, getTrack: () => track };
  const queued = [1, 2, 3, 4, 5, 6].map((frameNum) => ({
    camera: 'singleCam',
    trackId: 1,
    frameNum,
    interpolated: true as const,
    source: 'box' as const,
    bounds: [...track.getFeature(frameNum)[0]!.bounds!] as [number, number, number, number],
  }));
  const run = queued.slice(0, 5);
  const outcomes = [];
  for (let i = 0; i < run.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    outcomes.push(await populateAnnotation(run[i], { mask: true, points: false }, services));
  }
  expect(outcomes).toEqual(run.map(() => 'applied'));
  // Each frame keeps the box it was prompted with, not one re-interpolated from rounded neighbours.
  expect(run.map(({ frameNum }) => track.features[frameNum].bounds![0])).toEqual([0, 1, 1, 2, 2]);
  expect(run.map(({ frameNum }) => track.getPolygonFeatures(frameNum).length)).toEqual([1, 1, 1, 1, 1]);
  track.setFeature({ frame: 7, bounds: [9, 0, 19, 10] });
  expect(await populateAnnotation(queued[5], { mask: true, points: false }, services)).toBe('changed');
  expect(track.getFeature(6)[0]?.keyframe).toBe(false);
});

it('segments from given prompt points, boxes the mask, and reports it even when nothing is stored', async () => {
  const h = harness();
  const onMask = vi.fn();
  h.services.predict.mockResolvedValue({ success: true, polygons: components });
  expect(await populateAnnotation({
    camera: 'right', trackId: 1, frameNum: 0, source: 'points', points: [[3, 3], [25, 5]],
  }, { mask: false, points: false, onMask }, h.services)).toBe('applied');
  expect(h.services.predict).toHaveBeenCalledWith(expect.objectContaining({
    points: [[3, 3], [25, 5]], pointLabels: [1, 1], multimaskOutput: false,
  }));
  expect(onMask).toHaveBeenCalledWith(components);
  expect(h.track.getFeature(0)[0]?.bounds).toEqual([0, 0, 30, 10]);
  expect(h.track.getPolygonFeatures(0)).toHaveLength(0);
  expect(h.services.keypoints).not.toHaveBeenCalled();
});

it('extracts points from all components when storing the mask is disabled', async () => {
  const h = harness();
  h.services.predict.mockResolvedValue({ success: true, polygons: components });
  await populateAnnotation({
    camera: 'singleCam', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 30, 10],
  }, { mask: false, points: true }, h.services);
  expect(h.track.getPolygonFeatures(0)).toHaveLength(0);
  expect(h.services.keypoints).toHaveBeenCalledWith(components[0].exterior, components);
});

it('stores a mask carried over from the other stereo camera without predicting one', async () => {
  const h = harness();
  const knownMask = [{ exterior: [[2, 2], [8, 2], [8, 8]] as [number, number][], holes: [] }];
  await expect(populateAnnotation({
    camera: 'right', trackId: 1, frameNum: 0, source: 'box', bounds: [0, 0, 10, 10],
  }, { mask: true, points: false, knownMask }, h.services)).resolves.toBe('applied');
  expect(h.services.predict).not.toHaveBeenCalled();
  expect(h.track.getPolygonFeatures(0)).toHaveLength(1);
});
