/// <reference types="vitest/globals" />
/**
 * Image-sequence imports that mix JPGs and TIFFs (Kitware/dive#2152), on real temp folders
 * with the shared TIFF fixtures in testutils/tiff.
 */
import os from 'os';
import npath from 'path';
import fs from 'fs-extra';

import type { JsonConfig, Settings } from 'platform/desktop/constants';
import * as common from './common';
import beginMultiCamImport from './multiCamImport';
import { assertTiffsCanMix } from './tiffMixCheck';

vi.mock('./mediaJobs', () => ({
  checkMedia: vi.fn(() => Promise.resolve({
    websafe: true,
    originalFpsString: '30/1',
    originalFps: 30,
    videoDimensions: { width: 1920, height: 1080 },
  })),
}));

const FIXTURES = npath.join(__dirname, '..', '..', '..', '..', '..', 'testutils', 'tiff');
const urlMapper = (path: string) => `media:${path}`;

let tmpDir: string;
let settings: Settings;

function makeFolder(name: string, files: Record<string, string>) {
  const dir = npath.join(tmpDir, name);
  fs.ensureDirSync(dir);
  Object.entries(files).forEach(([file, fixture]) => {
    if (fixture === 'jpg') {
      fs.writeFileSync(npath.join(dir, file), 'jpeg bytes');
    } else {
      fs.copyFileSync(npath.join(FIXTURES, fixture), npath.join(dir, file));
    }
  });
  return dir;
}

function projectsFolder() {
  return npath.join(settings.dataPath, 'DIVE_Projects');
}

function projectIds() {
  return fs.existsSync(projectsFolder()) ? fs.readdirSync(projectsFolder()) : [];
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(npath.join(os.tmpdir(), 'dive-tiff-mix-'));
  settings = {
    version: 1,
    dataPath: npath.join(tmpDir, 'viamedata'),
    viamePath: npath.join(tmpDir, 'viame'),
    readonlyMode: false,
    nativeVideoPlayback: false,
    overrides: {},
  };
});

afterEach(() => {
  fs.removeSync(tmpDir);
});

describe('mixed JPG + TIFF image sequence', () => {
  it('transcodes only the TIFFs', async () => {
    const dir = makeFolder('reef', {
      'dive_001.jpg': 'jpg',
      'dive_002.tif': 'plain_8bit_rgb.tif',
      'dive_003.jpg': 'jpg',
    });
    const payload = await common.beginMediaImport(dir);
    expect(payload.mediaConvertList).toEqual([npath.join(dir, 'dive_002.tif')]);

    const conversion = await common.finalizeMediaImport(settings, payload);
    expect(conversion.mediaList).toHaveLength(1);
    expect(conversion.mediaList[0][0]).toBe(npath.join(dir, 'dive_002.tif'));
    expect(npath.basename(conversion.mediaList[0][1])).toBe('dive_002.png');
    expect(conversion.meta.originalImageFiles).toEqual(['dive_001.jpg', 'dive_002.tif', 'dive_003.jpg']);
    expect(conversion.meta.transcodedImageFiles).toEqual(['dive_002.png']);

    const loaded = await common.loadConfig(settings, conversion.meta.id, urlMapper);
    const projectDir = npath.join(projectsFolder(), conversion.meta.id);
    expect(loaded.imageData.map(({ url, filename }) => ({ url, filename }))).toEqual([
      { url: urlMapper(npath.join(dir, 'dive_001.jpg')), filename: 'dive_001.jpg' },
      { url: urlMapper(npath.join(projectDir, 'dive_002.png')), filename: 'dive_002.png' },
      { url: urlMapper(npath.join(dir, 'dive_003.jpg')), filename: 'dive_003.jpg' },
    ]);
    // The percentile stretch still reads the original TIFF for its frame.
    expect(await common.getDisplayImagePath(settings, conversion.meta.id, 1))
      .toBe(npath.join(dir, 'dive_002.tif'));
  });

  it('transcodes nothing for a JPG-only folder', async () => {
    const dir = makeFolder('jpgs', { 'a.jpg': 'jpg', 'b.jpg': 'jpg' });
    const payload = await common.beginMediaImport(dir);
    expect(payload.mediaConvertList).toEqual([]);
  });

  it('keeps transcoding every image of a TIFF-only folder, GeoTIFFs included', async () => {
    const dir = makeFolder('tiffs', { 'a.tif': 'plain_8bit_gray.tif', 'b.tif': 'geotiff.tif' });
    const payload = await common.beginMediaImport(dir);
    expect(payload.jsonConfig.type).toBe('image-sequence');
    const conversion = await common.finalizeMediaImport(settings, payload);
    expect(conversion.meta.transcodedImageFiles).toEqual(['a.png', 'b.png']);
  });

  it('rejects a GeoTIFF mixed with JPGs and writes no project', async () => {
    const dir = makeFolder('survey', {
      'a.jpg': 'jpg',
      'b.tif': 'plain_8bit_rgb.tif',
      'site.tif': 'geotiff.tif',
      'cog.tif': 'cog_overviews.tif',
    });
    const payload = await common.beginMediaImport(dir);
    await expect(common.finalizeMediaImport(settings, payload)).rejects.toThrow(
      "These TIFFs are georeferenced, tiled or multi-page and can't be mixed with regular images: "
      + 'cog.tif (has overviews (tiled pyramid)), site.tif (georeferenced (GeoTIFF)). '
      + 'Import them as a separate large-image dataset.',
    );
    expect(projectIds()).toEqual([]);
  });

  it('allows the import once a glob leaves the GeoTIFF out', async () => {
    const dir = makeFolder('globbed', {
      'a.jpg': 'jpg',
      'b.tif': 'plain_16bit.tif',
      'site.tif': 'geotiff.tif',
    });
    const payload = await common.beginMediaImport(dir);
    payload.globPattern = 'a.jpg;b.tif';
    const conversion = await common.finalizeMediaImport(settings, payload);
    expect(conversion.meta.originalImageFiles).toEqual(['a.jpg', 'b.tif']);
    expect(conversion.meta.transcodedImageFiles).toEqual(['b.png']);
  });

  it('rejects a multi-page TIFF in one camera of a multicam import', async () => {
    const left = makeFolder('left', { 'l1.jpg': 'jpg', 'l2.tif': 'plain_8bit_rgb.tif' });
    const right = makeFolder('right', { 'r1.jpg': 'jpg', 'r2.tif': 'multi_page.tif' });
    const payload = await beginMultiCamImport({
      datasetName: 'rig',
      defaultDisplay: 'left',
      cameraOrder: ['left', 'right'],
      sourceList: {
        left: { sourcePath: left, trackFile: '' },
        right: { sourcePath: right, trackFile: '' },
      },
      type: 'image-sequence',
    });
    // Only the TIFFs are queued for conversion.
    expect(payload.mediaConvertList.sort()).toEqual(
      [npath.join(left, 'l2.tif'), npath.join(right, 'r2.tif')].sort(),
    );
    await expect(common.finalizeMediaImport(settings, payload)).rejects.toThrow(
      'These TIFFs in camera "right" are georeferenced, tiled or multi-page and can\'t be mixed '
      + 'with regular images: r2.tif (has several pages).',
    );
    expect(projectIds()).toEqual([]);
  });

  it('loads a multicam camera that transcoded only its TIFFs', async () => {
    const left = makeFolder('left', { 'l1.jpg': 'jpg', 'l2.tif': 'plain_8bit_rgb.tif' });
    const right = makeFolder('right', { 'r1.jpg': 'jpg', 'r2.jpg': 'jpg' });
    const payload = await beginMultiCamImport({
      datasetName: 'rig',
      defaultDisplay: 'left',
      cameraOrder: ['left', 'right'],
      sourceList: {
        left: { sourcePath: left, trackFile: '' },
        right: { sourcePath: right, trackFile: '' },
      },
      type: 'image-sequence',
    });
    const conversion = await common.finalizeMediaImport(settings, payload);
    expect(conversion.mediaList.map(([src]) => src)).toEqual([npath.join(left, 'l2.tif')]);
    expect(conversion.meta.multiCam!.cameras.left.transcodedImageFiles).toEqual(['l2.png']);

    const loaded = await common.loadConfig(settings, conversion.meta.id, urlMapper);
    const projectDir = npath.join(projectsFolder(), conversion.meta.id);
    expect(loaded.multiCamMedia!.cameras.left.imageData.map(({ url }) => url)).toEqual([
      urlMapper(npath.join(left, 'l1.jpg')),
      urlMapper(npath.join(projectDir, 'left', 'l2.png')),
    ]);
    expect(loaded.multiCamMedia!.cameras.right.imageData.map(({ url }) => url)).toEqual([
      urlMapper(npath.join(right, 'r1.jpg')),
      urlMapper(npath.join(right, 'r2.jpg')),
    ]);
  });
});

describe('legacy projects', () => {
  it('loads a project that transcoded every image like before', async () => {
    const id = 'legacy_full_transcode';
    const projectDir = npath.join(projectsFolder(), id);
    fs.ensureDirSync(projectDir);
    const meta: Partial<JsonConfig> = {
      version: 1,
      id,
      name: 'legacy',
      type: 'image-sequence',
      fps: 1,
      originalBasePath: '/data/legacy',
      originalImageFiles: ['a.jpg', 'b.tif', 'c.jpg'],
      originalVideoFile: '',
      transcodedImageFiles: ['a.png', 'b.png', 'c.png'],
      transcodedVideoFile: '',
      createdAt: '2025-01-01T00:00:00.000Z',
    };
    fs.writeJSONSync(npath.join(projectDir, 'meta.json'), meta);
    fs.writeJSONSync(npath.join(projectDir, 'result_2025-01-01_00-00-00.000.json'), {});
    const loaded = await common.loadConfig(settings, id, urlMapper);
    expect(loaded.imageData.map(({ url, filename }) => ({ url, filename }))).toEqual(
      ['a.png', 'b.png', 'c.png'].map((filename) => ({
        url: urlMapper(npath.join(projectDir, filename)),
        filename,
      })),
    );
  });
});

describe('assertTiffsCanMix', () => {
  it('does not read TIFF headers when there is nothing to mix', async () => {
    const classify = vi.fn();
    await assertTiffsCanMix(['/d/a.jpg', '/d/b.png'], undefined, classify);
    await assertTiffsCanMix(['/d/a.tif', '/d/b.tif'], undefined, classify);
    expect(classify).not.toHaveBeenCalled();
  });

  it('shortens a long list of conflicts', async () => {
    const tiffs = Array.from({ length: 12 }, (_, i) => `/d/geo_${i}.tif`);
    const classify = vi.fn(async () => ({ kind: 'tiled' as const, reason: 'georeferenced' as const }));
    await expect(assertTiffsCanMix(['/d/a.jpg', ...tiffs], undefined, classify))
      .rejects.toThrow('geo_9.tif (georeferenced (GeoTIFF)), and 2 more.');
  });

  it('lets 16-bit TIFFs join regular images', async () => {
    const dir = makeFolder('deep', { 'a.jpg': 'jpg', 'b.tif': 'plain_16bit.tif' });
    await expect(assertTiffsCanMix([npath.join(dir, 'a.jpg'), npath.join(dir, 'b.tif')]))
      .resolves.toBeUndefined();
  });
});
