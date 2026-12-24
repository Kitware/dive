import fs from 'fs-extra';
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
const JPEG_YCBCR = npath.join(__dirname, '..', '..', '..', '..', '..', 'testutils', 'tiff', 'jpeg_ycbcr.tif');
const SIZE = 512;

interface TiffKind {
  photometric: number;
  /** One pixel's stored samples; every pixel is the same. */
  pixel: number[];
  bits?: 8 | 16;
}

/** Uncompressed little-endian TIFF: a 512x512 page and its 256x256 overview. */
function buildTiff({ photometric, pixel, bits = 8 }: TiffKind): Buffer {
  const samples = pixel.length;
  const header = Buffer.from([0x49, 0x49, 42, 0, 0, 0, 0, 0]);
  const chunks = [header];
  let { length } = header;
  const append = (chunk: Buffer) => {
    const offset = length;
    chunks.push(chunk);
    length += chunk.length;
    return offset;
  };
  const shorts = (values: number[]) => Buffer.from(Uint16Array.from(values).buffer);
  let nextIfdSlot = header;
  let nextIfdSlotOffset = 4;
  [SIZE, SIZE / 2].forEach((size, page) => {
    const pixelBytes = bits === 16 ? shorts(pixel) : Buffer.from(pixel);
    const data = Buffer.alloc(size * size * pixelBytes.length, pixelBytes);
    const dataOffset = append(data);
    const bitsPerSample = shorts(Array(Math.max(2, samples)).fill(bits));
    const bitsOffset = append(bitsPerSample);
    // [tag, type (3 = SHORT, 4 = LONG), count, value or offset]
    const entries = [
      [254, 4, 1, page],
      [256, 4, 1, size],
      [257, 4, 1, size],
      [258, 3, samples, samples > 2 ? bitsOffset : bits],
      [259, 3, 1, 1],
      [262, 3, 1, photometric],
      [273, 4, 1, dataOffset],
      [277, 3, 1, samples],
      [278, 4, 1, size],
      [279, 4, 1, data.length],
      [284, 3, 1, 1],
    ];
    const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
    ifd.writeUInt16LE(entries.length, 0);
    entries.forEach(([tag, type, count, value], i) => {
      const at = 2 + i * 12;
      ifd.writeUInt16LE(tag, at);
      ifd.writeUInt16LE(type, at + 2);
      ifd.writeUInt32LE(count, at + 4);
      ifd.writeUInt32LE(value, at + 8);
    });
    nextIfdSlot.writeUInt32LE(append(ifd), nextIfdSlotOffset);
    nextIfdSlot = ifd;
    nextIfdSlotOffset = ifd.length - 4;
  });
  return Buffer.concat(chunks);
}

async function tilePixel(path: string, level: number, x: number, y: number, px: number, py: number) {
  const tile = await getTilePng(settings, path, level, x, y);
  expect(tile).not.toBeNull();
  const png = PNG.sync.read(tile as Buffer);
  const at = (py * png.width + px) * 4;
  return Array.from(png.data.subarray(at, at + 4));
}

function expectColor(actual: number[], expected: number[]) {
  // JPEG is lossy, so allow a few counts per channel.
  expected.forEach((value, channel) => {
    expect(Math.abs(actual[channel] - value)).toBeLessThanOrEqual(4);
  });
}

describe('getTilePng colors', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(npath.join(os.tmpdir(), 'dive-tiles-'));
  });
  afterAll(async () => {
    await fs.remove(dir);
  });

  it('converts JPEG YCbCr tiles to RGB at every zoom level', async () => {
    const metadata = await getTilesMetadata(settings, JPEG_YCBCR);
    expect(metadata?.levels).toBe(2);
    const red = [200, 40, 30, 255];
    const blue = [20, 60, 180, 255];
    // Level 0 is one tile from the overview; level 1 is the full resolution page.
    expectColor(await tilePixel(JPEG_YCBCR, 0, 0, 0, 64, 128), red);
    expectColor(await tilePixel(JPEG_YCBCR, 0, 0, 0, 192, 128), blue);
    expectColor(await tilePixel(JPEG_YCBCR, 1, 0, 1, 128, 128), red);
    expectColor(await tilePixel(JPEG_YCBCR, 1, 1, 1, 128, 128), blue);
  });

  it.each<[string, TiffKind, number[]]>([
    ['uncompressed YCbCr', { photometric: 6, pixel: [87, 96, 208] }, [199, 41, 30, 255]],
    ['RGB', { photometric: 2, pixel: [87, 96, 208] }, [87, 96, 208, 255]],
    ['16-bit RGB, clamped', { photometric: 2, pixel: [87, 200, 4000], bits: 16 }, [87, 200, 255, 255]],
    ['grayscale', { photometric: 1, pixel: [87] }, [87, 87, 87, 255]],
    ['16-bit grayscale, clamped', { photometric: 1, pixel: [4000], bits: 16 }, [255, 255, 255, 255]],
    ['multi-band, first three bands', { photometric: 1, pixel: [87, 96, 208, 5, 6] }, [87, 96, 208, 255]],
  ])('shows %s', async (name, kind, expected) => {
    const path = npath.join(dir, `${name}.tif`);
    await fs.writeFile(path, buildTiff(kind));
    expect(await tilePixel(path, 0, 0, 0, 128, 128)).toEqual(expected);
    expect(await tilePixel(path, 1, 1, 1, 128, 128)).toEqual(expected);
  });
});
