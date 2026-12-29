/// <reference types="vitest/globals" />
import npath from 'path';
import { needsImageTranscode, resolveSequenceFrames } from './imageSequenceFrames';

const source = npath.join('/data', 'dive');
const project = npath.join('/viame', 'DIVE_Projects', 'dive_abc');

describe('needsImageTranscode', () => {
  it('is true only for types the browser cannot show', () => {
    expect(['a.tif', 'a.TIFF', 'a.bmp', 'a.pgm'].map(needsImageTranscode)).toEqual([true, true, true, true]);
    expect(['a.jpg', 'a.png', 'a.gif', 'a.txt'].map(needsImageTranscode)).toEqual([false, false, false, false]);
  });
});

describe('resolveSequenceFrames', () => {
  it('shows originals when nothing was transcoded', () => {
    expect(resolveSequenceFrames(['a.jpg', 'b.jpg'], [], source, project)).toEqual([
      { path: npath.join(source, 'a.jpg'), filename: 'a.jpg' },
      { path: npath.join(source, 'b.jpg'), filename: 'b.jpg' },
    ]);
    expect(resolveSequenceFrames(['a.jpg'], undefined, source, project)).toHaveLength(1);
  });

  it('loads a legacy project that transcoded every image exactly as before', () => {
    // Before per-file transcoding, one TIFF made every JPG transcode too.
    const frames = resolveSequenceFrames(
      ['a.jpg', 'b.tif', 'c.jpg'],
      ['a.png', 'b.png', 'c.png'],
      source,
      project,
    );
    expect(frames).toEqual([
      { path: npath.join(project, 'a.png'), filename: 'a.png' },
      { path: npath.join(project, 'b.png'), filename: 'b.png' },
      { path: npath.join(project, 'c.png'), filename: 'c.png' },
    ]);
  });

  it('mixes transcoded TIFFs and original JPGs in original order', () => {
    const frames = resolveSequenceFrames(
      ['dive_001.jpg', 'dive_002.tif', 'dive_003.jpg', 'dive_004.TIF'],
      ['dive_002.png', 'dive_004.png'],
      source,
      project,
    );
    expect(frames).toEqual([
      { path: npath.join(source, 'dive_001.jpg'), filename: 'dive_001.jpg' },
      { path: npath.join(project, 'dive_002.png'), filename: 'dive_002.png' },
      { path: npath.join(source, 'dive_003.jpg'), filename: 'dive_003.jpg' },
      { path: npath.join(project, 'dive_004.png'), filename: 'dive_004.png' },
    ]);
  });

  it('never swaps a JPG for the PNG of a TIFF with the same stem', () => {
    const frames = resolveSequenceFrames(['a.jpg', 'a.tif', 'b.jpg'], ['a.png'], source, project);
    expect(frames.map((frame) => frame.path)).toEqual([
      npath.join(source, 'a.jpg'),
      npath.join(project, 'a.png'),
      npath.join(source, 'b.jpg'),
    ]);
  });

  it('keeps absolute image-list entries', () => {
    const listed = npath.join('/elsewhere', 'x.jpg');
    expect(resolveSequenceFrames([listed], [], '', project)).toEqual([
      { path: listed, filename: 'x.jpg' },
    ]);
  });

  it('shows the original when its transcode is missing', () => {
    const frames = resolveSequenceFrames(['a.jpg', 'b.tif', 'c.tif'], ['b.png'], source, project);
    expect(frames[2]).toEqual({ path: npath.join(source, 'c.tif'), filename: 'c.tif' });
  });
});
