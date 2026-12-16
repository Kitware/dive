import type { SubType } from 'dive-common/apispec';
import { preferEoIrSubfolderOrder } from 'dive-common/components/ImportMultiCamDialog/multicamSubfolderLayout';

export type MultiCamSubType = 'stereo' | 'multicam';

export interface MultiCamMediaLike {
  cameras: Record<string, unknown>;
  cameraOrder?: string[];
  defaultDisplay: string;
}

export function getMultiCamSubType(meta: {
  type?: string;
  subType?: string;
} | null | undefined): MultiCamSubType | null {
  if (!meta || meta.type !== 'multi') {
    return null;
  }
  if (meta.subType === 'stereo' || meta.subType === 'multicam') {
    return meta.subType;
  }
  return null;
}

export function getMultiCamIcon(subType: MultiCamSubType): string {
  return subType === 'stereo' ? 'mdi-binoculars' : 'mdi-camera-burst';
}

export function getMultiCamTooltip(subType: MultiCamSubType): string {
  return subType === 'stereo' ? 'Stereo dataset' : 'Multi Camera dataset';
}

/** Camera names in display order (import / storage order). */
export function orderedMultiCamCameraNames(multiCamMedia: MultiCamMediaLike | null | undefined): string[] {
  if (!multiCamMedia?.cameras) {
    return [];
  }
  const { cameras, cameraOrder } = multiCamMedia;
  if (cameraOrder?.length) {
    return cameraOrder.filter((name) => name in cameras);
  }
  return preferEoIrSubfolderOrder(Object.keys(cameras));
}

/**
 * The reference camera that image registration maps onto: the Reference
 * Camera chosen in the import dialog (stored as the dataset's
 * defaultDisplay), falling back to the first camera in display order when
 * that choice is missing or names an unknown camera.
 */
export function referenceCameraName(multiCamMedia: MultiCamMediaLike | null | undefined): string | null {
  const ordered = orderedMultiCamCameraNames(multiCamMedia);
  if (!ordered.length) {
    return null;
  }
  const defaultDisplay = multiCamMedia?.defaultDisplay;
  return defaultDisplay && ordered.includes(defaultDisplay) ? defaultDisplay : ordered[0];
}

export function isMultiCamSubType(subType: SubType | string | null | undefined): subType is MultiCamSubType {
  return subType === 'stereo' || subType === 'multicam';
}

export type DatasetConfigLike = {
  type?: string;
  subType?: string;
  multiCam?: { cameras?: Record<string, { type?: string }> } | null;
};

export type FolderMetaLike = {
  meta?: DatasetConfigLike;
  parentId?: string | null;
  _id?: string;
};

/** True when folder meta describes a stereoscopic or multicam parent dataset. */
export function isMultiCamDatasetConfig(meta: DatasetConfigLike | null | undefined): boolean {
  return getMultiCamSubType(meta) !== null;
}

/** True when folder meta describes a stereoscopic (not plain multicam) parent dataset. */
export function isStereoscopicDatasetConfig(meta: DatasetConfigLike | null | undefined): boolean {
  return getMultiCamSubType(meta) === 'stereo';
}

/**
 * Whether a training selection includes a whole stereo or multicamera
 * dataset, so training must be told which of its cameras to use. A camera
 * folder picked inside such a dataset is a single camera and needs no choice.
 */
export function includesMultiCamTrainingDataset(folders: FolderMetaLike[]): boolean {
  return folders.some((folder) => isMultiCamDatasetConfig(folder.meta));
}

/**
 * Whether a training selection includes large-image media, either as a
 * dataset or as a camera of a stereo or multicamera dataset.
 */
export function includesLargeImageTrainingMedia(folders: FolderMetaLike[]): boolean {
  return folders.some(({ meta }) => meta?.type === 'large-image'
    || Object.values(meta?.multiCam?.cameras ?? {}).some((camera) => camera?.type === 'large-image'));
}
