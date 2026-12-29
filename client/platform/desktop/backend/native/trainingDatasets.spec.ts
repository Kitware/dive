import os from 'os';
import npath from 'path';
import fs from 'fs-extra';
import type { Settings, JsonConfig } from 'platform/desktop/constants';
import {
  isMultiCamCameraId, linkedImageFolder, trainingDatasets, trainingMediaPath,
} from './trainingDatasets';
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

  it('trains a large image as a list of one image', async () => {
    useConfigs([single('geo', {
      type: 'large-image', originalBasePath: '/data', originalLargeImageFile: 'map.tif',
    })]);
    const [{ meta }] = await trainingDatasets(settings, 'geo', undefined);
    expect([meta.type, meta.originalBasePath, meta.originalImageFiles])
      .toEqual(['image-sequence', '', [npath.join('/data', 'map.tif')]]);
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

  it('marks transcoded cameras misaligned when their dataset is', async () => {
    useConfigs([
      rig('pair', { left: {}, right: {} }, { transcodedMisalign: true }),
      single('pair/left', { type: 'video', transcodedVideoFile: 'left.mp4' }),
      single('pair/right', { type: 'video', transcodedVideoFile: '' }),
    ]);
    const result = await trainingDatasets(settings, 'pair', 'all');
    expect(result.map(({ meta }) => !!meta.transcodedMisalign)).toEqual([true, false]);
  });

  it('refuses a dataset without the selected camera', async () => {
    useConfigs([rig('lone', { left: {} }), rig('empty', {})]);
    await expect(trainingDatasets(settings, 'lone', 'right')).rejects.toThrow('no right camera');
    await expect(trainingDatasets(settings, 'empty', undefined)).rejects.toThrow('no cameras');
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

describe('linkedImageFolder', () => {
  let root: string;
  let linkFolder: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-training-'));
    linkFolder = npath.join(root, 'job', 'images_rig_eo');
  });
  afterEach(() => fs.remove(root));

  async function mediaFolder(name: string, files: string[]) {
    const folder = npath.join(root, name);
    await fs.ensureDir(folder);
    await Promise.all(files.map((file) => fs.outputFile(npath.join(folder, file), file)));
    return folder;
  }

  function camera(originalBasePath: string, originalImageFiles: string[]) {
    return single('rig/eo', { originalBasePath, originalImageFiles });
  }

  it('links only the camera images out of a folder shared with other cameras', async () => {
    const folder = await mediaFolder('shared', [
      '1_eo.png', '1_ir.png', '2_eo.png', '2_ir.png', npath.join('uv', '1_uv.png'),
    ]);
    const result = await linkedImageFolder(camera(folder, ['1_eo.png', '2_eo.png']), linkFolder);
    expect(result).toBe(linkFolder);
    expect((await fs.readdir(linkFolder)).sort()).toEqual(['1_eo.png', '2_eo.png']);
    expect((await fs.stat(npath.join(linkFolder, '1_eo.png'))).isFile()).toBe(true);
    expect(await fs.readFile(npath.join(linkFolder, '2_eo.png'), 'utf-8')).toBe('2_eo.png');
  });

  it('links images imported from an image list', async () => {
    const folder = await mediaFolder('listed', ['a.png', 'b.png']);
    const files = ['a.png', 'b.png'].map((file) => npath.join(folder, file));
    expect(await linkedImageFolder(camera('', files), linkFolder)).toBe(linkFolder);
    expect((await fs.readdir(linkFolder)).sort()).toEqual(['a.png', 'b.png']);
  });

  it('refuses images that share a file name', async () => {
    const one = await mediaFolder('one', ['a.png']);
    const two = await mediaFolder('two', ['a.png']);
    const files = [npath.join(one, 'a.png'), npath.join(two, 'a.png')];
    await expect(linkedImageFolder(camera('', files), linkFolder)).rejects.toThrow('share a file name');
  });
});

describe('trainingMediaPath', () => {
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-training-')); });
  afterEach(() => fs.remove(root));

  it('trains a folder of images from that folder', async () => {
    const meta = single('solo', { originalBasePath: root, originalImageFiles: ['a.png'] });
    expect(await trainingMediaPath(meta, '', npath.join(root, 'links'))).toBe(root);
    expect(await fs.pathExists(npath.join(root, 'links'))).toBe(false);
  });

  it('trains an image list from a folder of its images', async () => {
    const files = [npath.join(root, 'one', 'a.png'), npath.join(root, 'two', 'b.png')];
    await Promise.all(files.map((file) => fs.outputFile(file, file)));
    const links = npath.join(root, 'job', 'links');
    const meta = single('listed', { originalBasePath: '', originalImageFiles: files });
    expect(await trainingMediaPath(meta, '', links)).toBe(links);
    expect((await fs.readdir(links)).sort()).toEqual(['a.png', 'b.png']);
  });

  it('trains the transcoded video when asked to or when it is misaligned', async () => {
    const video = (extra: Partial<JsonConfig> = {}) => single('clip', {
      type: 'video',
      originalBasePath: '/data',
      originalVideoFile: 'clip.avi',
      transcodedVideoFile: 'clip.mp4',
      ...extra,
    });
    const original = npath.join('/data', 'clip.avi');
    const transcoded = npath.join('/project', 'clip.mp4');
    expect(await trainingMediaPath(video(), '/project', '')).toBe(original);
    expect(await trainingMediaPath(video(), '/project', '', true)).toBe(transcoded);
    expect(await trainingMediaPath(video({ transcodedMisalign: true }), '/project', '')).toBe(transcoded);
  });

  it('refuses a dataset without training media', async () => {
    await expect(trainingMediaPath(single('geo', { type: 'large-image' }), '', ''))
      .rejects.toThrow('Cannot train on geo');
  });
});
