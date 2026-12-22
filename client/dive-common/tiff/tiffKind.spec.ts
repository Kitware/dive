import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { classifyTiffPath, decideTiffBatch } from './tiffKind';

const FIXTURES = join(__dirname, '..', '..', '..', 'testutils', 'tiff');
const expected: Record<string, { kind: string; reason: string }> = JSON.parse(
  readFileSync(join(FIXTURES, 'expected.json'), 'utf-8'),
);

describe('classifyTiffPath', () => {
  Object.entries(expected).forEach(([name, want]) => {
    it(`classifies ${name} like the server`, async () => {
      const got = await classifyTiffPath(join(FIXTURES, name));
      expect(got).toEqual(want);
    });
  });
});

describe('decideTiffBatch', () => {
  it('converts plain and deep TIFFs mixed with jpg, and flags GeoTIFFs', () => {
    expect(decideTiffBatch(
      ['a.tif', 'b.tif', 'geo.tif'],
      true,
      { 'a.tif': 'frame', 'b.tif': 'deep-frame', 'geo.tif': 'tiled' },
    )).toEqual({ frames: ['a.tif', 'b.tif'], tiled: ['geo.tif'], conflicts: ['geo.tif'] });
  });
  it('keeps a 16-bit TIFF-only batch as large images', () => {
    expect(decideTiffBatch(['a.tif', 'b.tif'], false, { 'a.tif': 'frame', 'b.tif': 'deep-frame' }))
      .toEqual({ frames: [], tiled: ['a.tif', 'b.tif'], conflicts: [] });
  });
  it('makes an all-8-bit TIFF-only batch an image sequence', () => {
    expect(decideTiffBatch(['a.tif'], false, { 'a.tif': 'frame' }).frames).toEqual(['a.tif']);
  });
  it('follows the override', () => {
    expect(decideTiffBatch(['geo.tif'], true, { 'geo.tif': 'tiled' }, 'frames').conflicts).toEqual([]);
    expect(decideTiffBatch(['a.tif'], false, { 'a.tif': 'frame' }, 'tiled').tiled).toEqual(['a.tif']);
  });
});
