import type { AnnotationSchema } from 'dive-common/apispec';
import skippedDetectionsWarnings from './exportWarnings';

const boxed = { frame: 0, bounds: [0, 0, 1, 1] };
const unboxed = { frame: 1 };

function makeTracks(features: Record<number, unknown[]>) {
  return Object.fromEntries(Object.entries(features).map(([id, f]) => (
    [id, { id: Number(id), features: f }]
  ))) as unknown as AnnotationSchema['tracks'];
}

describe('skippedDetectionsWarnings', () => {
  it('says nothing when only null features are left out', () => {
    expect(skippedDetectionsWarnings(makeTracks({ 0: [boxed, null], 1: [boxed] }))).toEqual([]);
  });

  it('names a single track, including track 0', () => {
    expect(skippedDetectionsWarnings(makeTracks({ 0: [boxed, unboxed], 1: [boxed] }))).toEqual([
      'Skipped 1 detection without a box, including any attributes or notes on it. Track: 0.',
    ]);
  });

  it('counts detections and shortens a long track list', () => {
    const features = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i, [unboxed, unboxed]]));
    expect(skippedDetectionsWarnings(makeTracks(features))).toEqual([
      'Skipped 24 detections without a box, including any attributes or notes on them. '
      + 'Tracks: 0, 1, 2, 3, 4, 5, 6, 7, 8, 9 and 2 more.',
    ]);
  });
});
