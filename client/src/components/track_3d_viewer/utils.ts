import { Bounds, RGBColor } from '@kitware/vtk.js/types';

export function float2rgb(color: RGBColor): RGBColor {
  return [color[0] * 255, color[1] * 255, color[2] * 255];
}

export function smoothBounds(bounds: Bounds): Bounds {
  const [xmin, xmax, ymin, ymax, zmin, zmax] = bounds;

  const min = Math.min(xmin, ymin, zmin);
  const max = Math.max(xmax, ymax, zmax);

  return [
    min, max,
    min, max,
    min, max,
  ];
}

/** vtk reports empty bounds (nothing visible) as min > max. */
export function boundsAreValid(bounds: Bounds): boolean {
  return bounds.every(Number.isFinite)
    && bounds[0] <= bounds[1] && bounds[2] <= bounds[3] && bounds[4] <= bounds[5];
}
