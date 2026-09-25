import type { SegmentationPolygon, SegmentationPredictRequest } from 'dive-common/apispec';
import type { StereoAnnotationCompleteParams } from 'dive-common/use/useModeManager';
import { clientSettings } from 'dive-common/store/settings';
import { interactiveSegmentationPredict, interactiveStereoSegment } from './api/interactive.service';

export default function useServerSegmentation(getDatasetId: () => string, enabled: () => boolean) {
  return {
    enabled,
    predict: (camera: string, frame: number, request: SegmentationPredictRequest) => interactiveSegmentationPredict({
      datasetId: getDatasetId(),
      camera,
      frame,
      points: request.points,
      pointLabels: request.pointLabels,
      box: request.box,
      line: request.line,
      multimaskOutput: request.multimaskOutput,
    }),
    stereoSegment: (params: Extract<StereoAnnotationCompleteParams, { type: 'segmentation' }>, polygons: SegmentationPolygon[]) => interactiveStereoSegment({
      datasetId: getDatasetId(),
      frame: params.frameNum,
      sourceCamera: params.camera,
      points: params.points,
      pointLabels: params.labels,
      polygon: polygons[0]?.exterior,
      polygons,
      method: clientSettings.stereoSettings.matchMethod,
    }),
  };
}
