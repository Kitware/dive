import type { AxiosProgressEvent } from 'axios';
import girderRest from 'platform/web-girder/plugins/girder';
import type { GirderModel } from '@girder/components/src';
import type { Pipe, PipelineParams } from 'dive-common/apispec';
import type { StitchedSide } from 'vue-media-annotator/stitchedStereo';
import { resolveDatasetFolderId } from './multicamResolve';

function postProcess(
  folderId: string,
  skipJobs = false,
  skipTranscoding = false,
  additive = false,
  additivePrepend = '',
  set: string | undefined = undefined,
  stitchedSide: StitchedSide | undefined = undefined,
  /** Associate convert/split jobs with this folder (multicam parent) for UI status. */
  jobDatasetId: string | undefined = undefined,
) {
  return girderRest.post<{folder: GirderModel, warnings: string[], job_ids: string[]}>(`dive_rpc/postprocess/${folderId}`, null, {
    params: {
      skipJobs, skipTranscoding, additive, additivePrepend, set, stitchedSide, jobDatasetId,
    },
  });
}

async function runPipeline(itemId: string, pipeline: Pipe, pipelineParams?: PipelineParams) {
  // Composite multicam ids (parent/camera) resolve to the camera folder so
  // single-camera pipelines can run on the selected camera.
  const { folderId } = await resolveDatasetFolderId(itemId);
  const params: Record<string, unknown> = {
    folderId,
    pipeline,
  };
  if (pipelineParams) {
    params.pipelineParams = pipelineParams;
  }
  return girderRest.post('dive_rpc/pipeline', null, { params });
}

/** Ask a running training job to stop and keep the best model it has. */
function stopTraining(jobId: string) {
  return girderRest.put(`dive_rpc/train/${jobId}/stop`);
}

function runTraining(
  folderIds: string[],
  pipelineName: string,
  config: string,
  annotatedFramesOnly: boolean,
  labelText?: string,
  fineTuneModel?: {
    name: string;
    type: string;
    path?: string;
    folderId?: string;
  },
  monitorEmail?: string,
  timeLimitHours?: number,
) {
  return girderRest.post('dive_rpc/train', {
    folderIds, labelText, fineTuneModel, monitorEmail, timeLimitHours,
  }, {
    params: {
      pipelineName, config, annotatedFramesOnly,
    },
  });
}

function deleteTrainedPipeline(pipeline: Pipe) {
  return girderRest.delete(`folder/${pipeline.folderId}`);
}

function exportTrainedPipeline(path: string, pipeline: Pipe) {
  return girderRest.post('dive_rpc/export', null, {
    params: {
      modelFolderId: pipeline.folderId,
      exportFolderId: path,
    },
  });
}

/**
 * Upload a model-pack ZIP. `onProgress` reports uploaded bytes so the UI can
 * show a determinate bar; `total` is absent when the length is not computable.
 */
function importModelPack(
  archive: File,
  onProgress?: (loaded: number, total?: number) => void,
) {
  const body = new FormData();
  body.append('archive', archive);
  return girderRest.post('dive_rpc/model/import', body, {
    onUploadProgress: onProgress
      ? (event: AxiosProgressEvent) => onProgress(event.loaded, event.total)
      : undefined,
  });
}

function convertLargeImage(folderId: string) {
  return girderRest.post(`dive_rpc/convert_large_image/${folderId}`, null, {});
}

export {
  convertLargeImage,
  postProcess,
  runPipeline,
  runTraining,
  stopTraining,
  deleteTrainedPipeline,
  exportTrainedPipeline,
  importModelPack,
};
