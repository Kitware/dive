import { TrackWithContext } from 'vue-media-annotator/BaseFilterControls';
import StyleManager from 'vue-media-annotator/StyleManager';
import * as vtkMath from '@kitware/vtk.js/Common/Core/Math';
import type { Bounds3 } from './positions';

export type { Feature3d as Feature } from './misc';

export interface ViewUtils {
  rerender: (resetCamera?: boolean) => void;
  /** Extent of the plotted positions, ignoring outliers; null when there are none. */
  sceneBounds: () => Bounds3 | null;
}

export type TrackType = string;

/**
 * The filtered annotations are sorted projections whose getType() returns the
 * type name, while a Track's returns a [type, confidence] pair; indexing the
 * name with [0] would give its first letter and the wrong color.
 */
export function getTrackType(trackWithContext: TrackWithContext): TrackType {
  const track = trackWithContext.annotation;
  const type: unknown = track.getType(trackWithContext.context.confidencePairIndex);
  return Array.isArray(type) ? String(type[0]) : String(type);
}

export function getTrackTypeColor(trackType: TrackType, styleManager: StyleManager) {
  return vtkMath.hex2float(
    styleManager.typeStyling.value.color(trackType),
  ) as [number, number, number];
}

export function getTrackColor(trackWithContext: TrackWithContext, styleManager: StyleManager) {
  return getTrackTypeColor(getTrackType(trackWithContext), styleManager);
}
