import { TrackWithContext } from 'vue-media-annotator/BaseFilterControls';
import StyleManager from 'vue-media-annotator/StyleManager';
import * as vtkMath from '@kitware/vtk.js/Common/Core/Math';

export type { Feature3d as Feature } from './misc';

export interface ViewUtils {
  rerender: (resetCamera?: boolean) => void;
}

export type TrackType = string;

export function getTrackType(trackWithContext: TrackWithContext): TrackType {
  const track = trackWithContext.annotation;
  return track.getType(trackWithContext.context.confidencePairIndex)[0];
}

export function getTrackTypeColor(trackType: TrackType, styleManager: StyleManager) {
  return vtkMath.hex2float(
    styleManager.typeStyling.value.color(trackType),
  ) as [number, number, number];
}

export function getTrackColor(trackWithContext: TrackWithContext, styleManager: StyleManager) {
  return getTrackTypeColor(getTrackType(trackWithContext), styleManager);
}
