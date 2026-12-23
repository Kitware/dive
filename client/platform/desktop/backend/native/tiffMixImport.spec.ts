/// <reference types="vitest/globals" />
/**
 * Image-sequence imports that mix regular images with a GeoTIFF, pyramid or multi-page TIFF,
 * on real temp folders with the shared TIFF fixtures in testutils/tiff.
 */
import os from 'os';
import npath from 'path';
import fs from 'fs-extra';

import type { Settings } from 'platform/desktop/constants';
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

describe('regular images mixed with a tiled TIFF', () => {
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
    await expect(common.finalizeMediaImport(settings, payload)).rejects.toThrow(
      'These TIFFs in camera "right" are georeferenced, tiled or multi-page and can\'t be mixed '
      + 'with regular images: r2.tif (has several pages).',
    );
    expect(projectIds()).toEqual([]);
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
