/// <reference types="vitest/globals" />
/**
 * Image-sequence imports that mix web-safe images with ones that need transcoding, on real temp
 * folders. Only the files the viewer can't show are transcoded; the rest load from the source.
 * Media type comes from the file extension, so most files hold placeholder bytes. TIFFs are a
 * real plain TIFF, because the import reads TIFF headers before mixing them with JPG/PNG.
 */
import os from 'os';
import npath from 'path';
import fs from 'fs-extra';

import type { JsonConfig, Settings } from 'platform/desktop/constants';
import * as common from './common';
import beginMultiCamImport from './multiCamImport';

vi.mock('./mediaJobs', () => ({
  checkMedia: vi.fn(() => Promise.resolve({
    websafe: true,
    originalFpsString: '30/1',
    originalFps: 30,
    videoDimensions: { width: 1920, height: 1080 },
  })),
}));

const urlMapper = (path: string) => `media:${path}`;

const PLAIN_TIFF = npath.join(__dirname, '..', '..', '..', '..', '..', 'testutils', 'tiff', 'plain_8bit_rgb.tif');

let tmpDir: string;
let settings: Settings;

function makeFolder(name: string, files: string[]) {
  const dir = npath.join(tmpDir, name);
  fs.ensureDirSync(dir);
  files.forEach((file) => {
    if (file.endsWith('.tif')) {
      fs.copyFileSync(PLAIN_TIFF, npath.join(dir, file));
    } else {
      fs.writeFileSync(npath.join(dir, file), 'image bytes');
    }
  });
  return dir;
}

function projectsFolder() {
  return npath.join(settings.dataPath, 'DIVE_Projects');
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(npath.join(os.tmpdir(), 'dive-partial-transcode-'));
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

describe('image sequence mixing JPG with TIFF or BMP', () => {
  it('transcodes only the TIFF', async () => {
    const dir = makeFolder('reef', ['dive_001.jpg', 'dive_002.tif', 'dive_003.jpg']);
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
    const dir = makeFolder('jpgs', ['a.jpg', 'b.jpg']);
    const payload = await common.beginMediaImport(dir);
    expect(payload.mediaConvertList).toEqual([]);
  });

  it('keeps transcoding every image of a TIFF-only folder', async () => {
    const dir = makeFolder('tiffs', ['a.tif', 'b.bmp']);
    const payload = await common.beginMediaImport(dir);
    expect(payload.jsonConfig.type).toBe('image-sequence');
    const conversion = await common.finalizeMediaImport(settings, payload);
    expect(conversion.meta.transcodedImageFiles).toEqual(['a.png', 'b.png']);
  });

  it('loads a multicam camera that transcoded only its TIFF', async () => {
    const left = makeFolder('left', ['l1.jpg', 'l2.tif']);
    const right = makeFolder('right', ['r1.jpg', 'r2.jpg']);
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
