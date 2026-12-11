/**
 * The datasets a desktop training run reads. A stereo or multicamera dataset
 * trains as its selected cameras; each camera is a project of its own at
 * parentId/camera, with its own media and annotations.
 */
import type { JsonConfig, Settings } from 'platform/desktop/constants';
import { MultiType } from 'dive-common/constants';
import { parseCompositeDatasetId } from 'dive-common/compositeDatasetId';
import { orderedMultiCamCameraNames } from 'dive-common/multicamDisplay';
import { selectTrainingCameras, TrainingCameras } from 'dive-common/trainingCameras';
import { isTrainingSplit, TrainingSplit } from 'dive-common/trainingSplit';
import * as common from './common';

export function isMultiCamCameraId(datasetId: string): boolean {
  return parseCompositeDatasetId(datasetId).cameraName !== null;
}

/**
 * The datasets one selected id trains as: itself, or for a stereo or
 * multicamera dataset its selected cameras, each a project of its own at
 * parentId/camera. A camera takes the split labeled on its dataset.
 */
export async function trainingDatasets(
  settings: Settings,
  datasetId: string,
  trainingCameras: TrainingCameras | undefined,
) {
  const projectInfo = await common.getValidatedProjectDir(settings, datasetId);
  const meta = await common.loadJsonConfig(projectInfo.datasetFileAbsPath);
  const splitOf = (config: JsonConfig): TrainingSplit => (
    isTrainingSplit(config.trainingSplit) ? config.trainingSplit : 'train');
  if (meta.type !== MultiType || !meta.multiCam) {
    return [{ projectInfo, meta, split: splitOf(meta) }];
  }
  const parentSplit = isTrainingSplit(meta.trainingSplit) ? meta.trainingSplit : null;
  const cameras = selectTrainingCameras(
    orderedMultiCamCameraNames(meta.multiCam),
    trainingCameras,
  );
  return Promise.all(cameras.map(async (camera) => {
    if (meta.multiCam?.cameras[camera]?.stitchedSide) {
      throw new Error(
        `Cannot train on camera "${camera}" of ${meta.name}: its frames are stitched side by side `
        + 'with the other camera. Import the cameras as separate media to train on them.',
      );
    }
    const cameraInfo = await common.getValidatedProjectDir(settings, `${datasetId}/${camera}`);
    const cameraMeta = await common.loadJsonConfig(cameraInfo.datasetFileAbsPath);
    return {
      projectInfo: cameraInfo,
      meta: cameraMeta,
      split: parentSplit ?? splitOf(cameraMeta),
    };
  }));
}
