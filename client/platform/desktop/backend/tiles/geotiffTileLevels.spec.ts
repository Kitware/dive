// @vitest-environment jsdom
// geoJS, which decides the viewer's levels, needs a DOM to load.
import fs from 'fs-extra';
import geo from 'geojs';
import npath from 'path';
import os from 'os';
import { PNG } from 'pngjs';
import type { Settings } from 'platform/desktop/constants';
import { getTilePng, getTilesMetadata } from './geotiffTiles';

// Dataset ids are file paths here, so each test can point at its own TIFF.
vi.mock('../native/common', () => ({
  getLargeImagePath: async (_settings: unknown, datasetId: string) => datasetId,
}));

const settings = {} as Settings;

/**
 * Uncompressed grayscale TIFF with one page per scale. A pixel's value says where it is:
 * 0 at the left edge of the image to 255 at the right, plus `mark` for the page it came from.
 */
function buildTiff(width: number, height: number, scales: number[], mark = 0): Buffer {
  const header = Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0]);
  const chunks = [header];
  let { length } = header;
  let nextIfdSlot = header;
  let nextIfdSlotOffset = 4;
  const append = (chunk: Buffer) => {
    chunks.push(chunk);
    length += chunk.length;
    return length - chunk.length;
  };
  scales.forEach((scale, page) => {
    const pageWidth = Math.ceil(width / scale);
    const pageHeight = Math.ceil(height / scale);
    const row = Buffer.from(Array.from(
      { length: pageWidth },
      (_, x) => (mark ? page * mark : Math.floor((x * 256) / pageWidth)),
    ));
    const dataOffset = append(Buffer.concat(Array(pageHeight).fill(row)));
    // [tag, type (3 = SHORT, 4 = LONG), value or offset]
    const entries = [
      [254, 4, page ? 1 : 0],
      [256, 4, pageWidth],
      [257, 4, pageHeight],
      [258, 3, 8],
      [259, 3, 1],
      [262, 3, 1],
      [273, 4, dataOffset],
      [277, 3, 1],
      [278, 4, pageHeight],
      [279, 4, pageWidth * pageHeight],
    ];
    const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
    ifd.writeUInt16LE(entries.length, 0);
    entries.forEach(([tag, type, value], i) => {
      ifd.writeUInt16LE(tag, 2 + i * 12);
      ifd.writeUInt16LE(type, 4 + i * 12);
      ifd.writeUInt32LE(1, 6 + i * 12);
      ifd.writeUInt32LE(value, 10 + i * 12);
    });
    nextIfdSlot.writeUInt32LE(append(ifd), nextIfdSlotOffset);
    nextIfdSlot = ifd;
    nextIfdSlotOffset = ifd.length - 4;
  });
  return Buffer.concat(chunks);
}

async function readTile(path: string, level: number, x: number, y: number) {
  const tile = await getTilePng(settings, path, level, x, y);
  expect(tile).not.toBeNull();
  const png = PNG.sync.read(tile as Buffer);
  return (px: number, py: number) => {
    const at = (py * png.width + px) * 4;
    return Array.from(png.data.subarray(at, at + 4));
  };
}

describe('large image tile levels', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-tile-levels-'));
  });
  afterAll(async () => {
    await fs.remove(dir);
  });

  async function writeTiff(name: string, ...args: Parameters<typeof buildTiff>) {
    const path = npath.join(dir, `${name}.tif`);
    await fs.writeFile(path, buildTiff(...args));
    return path;
  }

  it.each<[string, number, number, number[]]>([
    ['overviews that stop early', 4000, 300, [1, 2]],
    ['overviews that reach one tile', 1024, 768, [1, 2, 4]],
    ['overviews past one tile', 1024, 768, [1, 2, 4, 8]],
    ['an image that fits in one tile', 200, 100, [1]],
  ])('uses the same levels as the viewer for %s', async (name, width, height, scales) => {
    const path = await writeTiff(name, width, height, scales);
    const metadata = await getTilesMetadata(settings, path);
    const { layer } = geo.util.pixelCoordinateParams(null, width, height, 256, 256);
    expect(metadata?.levels).toBe(layer.maxLevel + 1);
    metadata?.tileRanges.forEach(({ level, maxX, maxY }) => {
      expect({ x: maxX + 1, y: maxY + 1 }).toEqual(layer.tilesAtZoom(level));
    });
  });

  it.each<[string, number, number, number, number]>([
    // name, width, height, and the size the whole image takes up in the level 0 tile
    ['one level short', 1000, 600, 250, 150],
    ['several levels short', 8000, 300, 250, 10],
  ])('fits the whole image in level 0 when overviews stop %s', async (name, width, height, outWidth, outHeight) => {
    const path = await writeTiff(name, width, height, [1, 2]);
    const pixel = await readTile(path, 0, 0, 0);
    [0, 60, 125, 200, outWidth - 1].forEach((x) => {
      const [value, , , alpha] = pixel(x, outHeight - 1);
      expect(Math.abs(value - (x * 256) / outWidth)).toBeLessThanOrEqual(3);
      expect(alpha).toBe(255);
    });
    // Nothing is drawn past the edge of the image.
    expect(pixel(outWidth, 0)[3]).toBe(0);
    expect(pixel(0, outHeight)[3]).toBe(0);
  });

  it('keeps full resolution at the last level when overviews stop early', async () => {
    const path = await writeTiff('full resolution', 1000, 600, [1, 2]);
    const pixel = await readTile(path, 2, 1, 1);
    expect(pixel(100, 0)[0]).toBe(Math.floor((356 * 256) / 1000));
  });

  it('gives concurrent requests for a level the same tile as a single request', async () => {
    const args = [8000, 300, [1, 2]] as const;
    const alone = await writeTiff('alone', args[0], args[1], [...args[2]]);
    const together = await writeTiff('together', args[0], args[1], [...args[2]]);
    const expected = await getTilePng(settings, alone, 0, 0, 0);
    const tiles = await Promise.all([
      getTilePng(settings, together, 0, 0, 0),
      getTilePng(settings, together, 1, 0, 0),
      getTilePng(settings, together, 1, 1, 0),
      getTilePng(settings, together, 0, 0, 0),
    ]);
    expect(tiles[0]).toEqual(expected);
    expect(tiles[3]).toEqual(expected);
  });

  it('reads each level straight from its own overview when none are missing', async () => {
    const path = await writeTiff('complete', 1024, 768, [1, 2, 4], 80);
    expect((await readTile(path, 2, 0, 0))(10, 10)[0]).toBe(0);
    expect((await readTile(path, 1, 0, 0))(10, 10)[0]).toBe(80);
    expect((await readTile(path, 0, 0, 0))(10, 10)[0]).toBe(160);
  });
});
