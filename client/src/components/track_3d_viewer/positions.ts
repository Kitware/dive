/**
 * Extent of the 3D positions, ignoring outliers: a few mismatched detections
 * triangulated far away must not shrink everything else to a dot.
 */
export type Vec3 = [number, number, number];
export type Bounds3 = [number, number, number, number, number, number];

const AXES = ['x', 'y', 'z'] as const;

function quantile(sorted: number[], q: number) {
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

/**
 * Per-axis range of the points inside Tukey's fences, so a few mismatched
 * detections triangulated far away do not shrink everything else to a dot.
 */
export function robustBounds(points: readonly Vec3[]): Bounds3 | null {
  if (points.length === 0) {
    return null;
  }
  return AXES.flatMap((_, axis) => {
    const values = points.map((point) => point[axis]).sort((a, b) => a - b);
    const q1 = quantile(values, 0.25);
    const q3 = quantile(values, 0.75);
    const reach = 1.5 * (q3 - q1);
    const inside = values.filter((value) => value >= q1 - reach && value <= q3 + reach);
    return [inside[0], inside[inside.length - 1]];
  }) as Bounds3;
}
