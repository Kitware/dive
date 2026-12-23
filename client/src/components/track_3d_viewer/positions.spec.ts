import { robustBounds, Vec3 } from './positions';

describe('robustBounds', () => {
  it('spans all points when none is an outlier', () => {
    expect(robustBounds([[0, 0, 10], [2, 4, 20], [1, 2, 15]])).toEqual([0, 2, 0, 4, 10, 20]);
  });

  it('leaves out points far from the rest', () => {
    const points: Vec3[] = Array.from({ length: 20 }, (_, i) => [i, 0, 1000 + i]);
    points.push([5, 0, 684541]);
    expect(robustBounds(points)).toEqual([0, 19, 0, 0, 1000, 1019]);
  });

  it('is null without points', () => {
    expect(robustBounds([])).toBeNull();
  });
});
