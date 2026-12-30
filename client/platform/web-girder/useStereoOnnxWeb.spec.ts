import { ref } from 'vue';
import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import { clientSettings } from 'dive-common/store/settings';
import useStereoOnnxWeb from './useStereoOnnxWeb';

const mocks = vi.hoisted(() => ({
  getTilesMetadata: vi.fn(),
  imageElementToRgba: vi.fn(),
  findQuadMediaSource: vi.fn(),
}));

vi.mock('platform/web-girder/api/largeImage.service', () => ({ getTilesMetadata: mocks.getTilesMetadata }));
vi.mock('dive-common/use/stereo/frameSource', async (original) => ({
  ...await original<typeof import('dive-common/use/stereo/frameSource')>(),
  imageElementToRgba: mocks.imageElementToRgba,
}));
vi.mock('vue-media-annotator/components/layerManager/quadMediaSource', () => ({
  findQuadMediaSource: mocks.findQuadMediaSource,
}));

const TILED = 'api/v1/item/abc/tiles/internal_metadata';
const PLAIN = 'api/v1/item/abc/download';
const PIXELS = { width: 4, height: 2, data: new Uint8ClampedArray(32) };

let requested: string[];
let loads: boolean;

class FakeImage {
  onload?: () => void;

  onerror?: () => void;

  set src(url: string) {
    requested.push(url);
    queueMicrotask(() => (loads ? this.onload?.() : this.onerror?.()));
  }
}

function setup(url: string, loaded = ref(false)) {
  const frames = [{ id: 'abc', url }];
  const viewer = {
    cameraStore: { getPossibleTrack: () => undefined, camMap: ref(new Map()) },
    multiCamList: ['left', 'right'],
    imageData: { left: frames, right: frames },
    progress: { get loaded() { return loaded.value; } },
    aggregateController: {
      frame: ref(0),
      getController: () => ({ frame: ref(0), hasFrame: ref(true), geoViewerRef: ref({}) }),
    },
  };
  return useStereoOnnxWeb({
    getViewer: () => viewer, getDatasetId: () => 'dataset', getMatchMethod: () => 'foundation',
  });
}

beforeEach(() => {
  requested = [];
  loads = true;
  vi.stubGlobal('Image', FakeImage);
  mocks.getTilesMetadata.mockReset().mockResolvedValue({ sizeX: 4, sizeY: 2, dtype: 'uint8' });
  mocks.imageElementToRgba.mockReset().mockReturnValue(PIXELS);
  mocks.findQuadMediaSource.mockReset().mockReturnValue(null);
});
afterEach(() => vi.unstubAllGlobals());

describe('getFrame', () => {
  it('reads an ordinary image from its URL', async () => {
    expect(await setup(PLAIN).getFrame('left', 0)).toBe(PIXELS);
    expect(requested).toEqual([PLAIN]);
    expect(mocks.getTilesMetadata).not.toHaveBeenCalled();
  });

  it('falls back to the viewer when an ordinary image cannot be read', async () => {
    loads = false;
    const shown = { width: 4, height: 2, data: new Uint8ClampedArray(32) };
    const ctx = { drawImage: vi.fn(), getImageData: () => shown };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    mocks.findQuadMediaSource.mockReturnValue({
      kind: 'image', source: {}, width: 4, height: 2,
    });
    expect(await setup(PLAIN).getFrame('left', 0)).toBe(shown);
  });

  it('renders a tiled frame, looking its metadata up once', async () => {
    const stereo = setup(TILED);
    expect(await stereo.getFrame('left', 0)).toBe(PIXELS);
    await stereo.getFrame('left', 0);
    expect(requested[0]).toBe('api/v1/item/abc/tiles/region?encoding=PNG');
    expect(mocks.getTilesMetadata).toHaveBeenCalledTimes(1);
  });

  it('never reads a displayed tile when a tiled render fails', async () => {
    loads = false;
    await expect(setup(TILED).getFrame('left', 0)).rejects.toThrow('could not render');
    expect(mocks.findQuadMediaSource).not.toHaveBeenCalled();
  });

  it('requests no pixels for an oversized tiled frame', async () => {
    mocks.getTilesMetadata.mockResolvedValue({ sizeX: 12967, sizeY: 9609, dtype: 'uint8' });
    await expect(setup(TILED).getFrame('left', 0)).rejects.toThrow('too large');
    expect(requested).toEqual([]);
  });

  it('retries a failed metadata lookup', async () => {
    mocks.getTilesMetadata.mockRejectedValueOnce(new Error('502'));
    const stereo = setup(TILED);
    await expect(stereo.getFrame('left', 0)).rejects.toThrow('could not render');
    expect(await stereo.getFrame('left', 0)).toBe(PIXELS);
  });
});

describe('precomputeCurrentFrame', () => {
  const { autoComputeOtherCamera } = clientSettings.stereoSettings;
  beforeEach(() => { clientSettings.stereoSettings.autoComputeOtherCamera = true; });
  afterEach(() => { clientSettings.stereoSettings.autoComputeOtherCamera = autoComputeOtherCamera; });

  it('reads ordinary frames ahead but not tiled ones', async () => {
    setup(PLAIN, ref(true)).precomputeCurrentFrame();
    await vi.waitFor(() => expect(requested).toEqual([PLAIN, PLAIN]));
    requested = [];
    setup(TILED, ref(true)).precomputeCurrentFrame();
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    expect(requested).toEqual([]);
    expect(mocks.getTilesMetadata).not.toHaveBeenCalled();
  });
});
