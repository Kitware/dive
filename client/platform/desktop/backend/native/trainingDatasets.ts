/**
 * The datasets a desktop training run reads. A stereo or multicamera dataset
 * trains as its selected cameras; each camera is a project of its own at
 * parentId/camera, with its own media and annotations.
 */
import npath from 'path';
import fs from 'fs-extra';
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
 * A large image as the one-image list it trains as, so that its truth file
 * names the image and its media is found the way an image list's is.
 */
function largeImageAsImageList(meta: JsonConfig): JsonConfig {
  if (meta.type !== 'large-image' || !meta.originalLargeImageFile) return meta;
  return {
    ...meta,
    type: 'image-sequence',
    originalBasePath: '',
    originalImageFiles: [npath.join(meta.originalBasePath, meta.originalLargeImageFile)],
  };
}

/**
 * The datasets one selected id trains as: itself, or for a stereo or
 * multicamera dataset its selected cameras, each a project of its own at
 * parentId/camera. A camera takes the split labeled on its dataset, and its
 * transcodedMisalign flag: conversion runs after the camera projects are
 * written and records it on the dataset alone.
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
    return [{ projectInfo, meta: largeImageAsImageList(meta), split: splitOf(meta) }];
  }
  const parentSplit = isTrainingSplit(meta.trainingSplit) ? meta.trainingSplit : null;
  const cameras = selectTrainingCameras(
    orderedMultiCamCameraNames(meta.multiCam),
    trainingCameras,
  );
  if (cameras.length === 0) {
    const wanted = !trainingCameras || trainingCameras === 'all' ? 'cameras' : `${trainingCameras} camera`;
    throw new Error(`Dataset ${meta.name} has no ${wanted} to train on`);
  }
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
      meta: meta.transcodedMisalign && cameraMeta.transcodedVideoFile
        ? { ...cameraMeta, transcodedMisalign: true }
        : cameraMeta,
      split: parentSplit ?? splitOf(cameraMeta),
    };
  }));
}

async function linkFile(source: string, target: string) {
  try {
    await fs.symlink(source, target);
  } catch {
    // Windows refuses symlinks without the privilege, and hard links across volumes.
    try {
      await fs.link(source, target);
    } catch {
      await fs.copyFile(source, target);
    }
  }
}

/**
 * Fills linkFolder with links to a dataset's images and returns it. The trainer
 * takes media as a video, an image, or a folder it searches (subfolders
 * included) for images; it matches annotations to images by file name and
 * names its frame cache after the folder. Cameras of one rig can share a
 * folder (EO/IR/UV images side by side) and rigs repeat camera folder names,
 * so a camera trains from a folder of its own. So does an image list, whose
 * images can sit anywhere.
 */
export async function linkedImageFolder(meta: JsonConfig, linkFolder: string): Promise<string> {
  const images = meta.originalImageFiles.map((file) => (
    npath.isAbsolute(file) ? file : npath.join(meta.originalBasePath, file)));
  const names = images.map((image) => npath.basename(image));
  if (new Set(names).size !== names.length) {
    throw new Error(`Cannot train on ${meta.name}: several of its images share a file name`);
  }
  await fs.emptyDir(linkFolder);
  await Promise.all(images.map((image, i) => linkFile(image, npath.join(linkFolder, names[i]))));
  return linkFolder;
}

/**
 * The path the trainer reads a dataset's media from. Every dataset has to yield
 * one: the trainer pairs its media and truth lists line by line, so leaving one
 * out would pair each later dataset with the wrong truth file.
 */
export async function trainingMediaPath(
  meta: JsonConfig,
  projectBasePath: string,
  linkFolder: string,
  forceTranscoding?: boolean,
): Promise<string> {
  if (meta.type === 'video') {
    /* If the video has been transcoded, use that video */
    if ((meta.transcodedVideoFile && forceTranscoding) || meta.transcodedMisalign) {
      return npath.join(projectBasePath, meta.transcodedVideoFile);
    }
    return npath.join(meta.originalBasePath, meta.originalVideoFile);
  }
  if (meta.type === 'image-sequence') {
    // An image list has no base path
    if (isMultiCamCameraId(meta.id) || !meta.originalBasePath) {
      return linkedImageFolder(meta, linkFolder);
    }
    return npath.join(meta.originalBasePath);
  }
  throw new Error(`Cannot train on ${meta.name}: no training media for a ${meta.type} dataset`);
}
