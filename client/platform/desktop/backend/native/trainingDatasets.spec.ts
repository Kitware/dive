import type { Settings, JsonConfig } from 'platform/desktop/constants';
import { isMultiCamCameraId, trainingDatasets } from './trainingDatasets';
import * as common from './common';

vi.mock('./common', () => ({
  getValidatedProjectDir: vi.fn(async (_settings, id) => ({ datasetFileAbsPath: id })),
  loadJsonConfig: vi.fn(),
}));

const settings = {} as Settings;

function single(id: string, extra: Partial<JsonConfig> = {}): JsonConfig {
  return {
    id, name: id, type: 'image-sequence', subType: null, multiCam: null, ...extra,
  } as unknown as JsonConfig;
}

function rig(id: string, cameras: Record<string, object>, extra: Partial<JsonConfig> = {}) {
  return {
    id,
    name: id,
    type: 'multi',
    subType: Object.keys(cameras).length === 2 ? 'stereo' : 'multicam',
    multiCam: { cameras, cameraOrder: Object.keys(cameras), defaultDisplay: Object.keys(cameras)[0] },
    ...extra,
  } as unknown as JsonConfig;
}

function useConfigs(configs: JsonConfig[]) {
  const byId = Object.fromEntries(configs.map((config) => [config.id, config]));
  vi.mocked(common.loadJsonConfig).mockImplementation(async (path: string) => byId[path]);
}

describe('trainingDatasets', () => {
  beforeEach(() => vi.clearAllMocks());

  it('trains a single camera dataset as itself', async () => {
    useConfigs([single('solo', { trainingSplit: 'validation' })]);
    const result = await trainingDatasets(settings, 'solo', 'left');
    expect(result.map(({ meta, split }) => [meta.id, split])).toEqual([['solo', 'validation']]);
  });

  it('trains a stereo dataset on every camera by default', async () => {
    useConfigs([
      rig('pair', { left: {}, right: {} }),
      single('pair/left'), single('pair/right'),
    ]);
    const result = await trainingDatasets(settings, 'pair', undefined);
    expect(result.map(({ meta }) => meta.id)).toEqual(['pair/left', 'pair/right']);
  });

  it('trains only the selected camera', async () => {
    useConfigs([
      rig('kamera', { eo: {}, ir: {}, uv: {} }),
      single('kamera/eo'), single('kamera/ir'), single('kamera/uv'),
    ]);
    expect((await trainingDatasets(settings, 'kamera', 'left')).map(({ meta }) => meta.id))
      .toEqual(['kamera/eo']);
    expect((await trainingDatasets(settings, 'kamera', 'right')).map(({ meta }) => meta.id))
      .toEqual(['kamera/uv']);
  });

  it('gives cameras the split labeled on their dataset', async () => {
    useConfigs([
      rig('pair', { left: {}, right: {} }, { trainingSplit: 'test' }),
      single('pair/left'), single('pair/right', { trainingSplit: 'validation' }),
    ]);
    const result = await trainingDatasets(settings, 'pair', 'all');
    expect(result.map(({ split }) => split)).toEqual(['test', 'test']);
  });

  it('refuses stitched stereo cameras', async () => {
    useConfigs([rig('stitched', { left: { stitchedSide: 'left' }, right: { stitchedSide: 'right' } })]);
    await expect(trainingDatasets(settings, 'stitched', 'left'))
      .rejects.toThrow('stitched side by side');
  });

  it('recognises camera ids', () => {
    expect(isMultiCamCameraId('pair/left')).toBe(true);
    expect(isMultiCamCameraId('solo')).toBe(false);
  });
});
