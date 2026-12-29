/* eslint-disable import/prefer-default-export -- singleton composable store */
import type { GirderModel } from '@girder/components';
import type { GirderConfig } from 'platform/web-girder/constants';
import { ref } from 'vue';
import {
  getCollectionOrUser, getDataset, getDatasetMedia, getFolder, mergeDatasetConfig,
  resolveDatasetFolderId,
} from 'platform/web-girder/api';
import { parentDatasetId } from 'dive-common/compositeDatasetId';
import { MultiType } from 'dive-common/constants';

import { useLocation } from './useLocation';

const meta = ref<GirderConfig | null>(null);
/** Parent id of the dataset most recently requested; older responses are not stored. */
let activeParentId: string | null = null;

/**
 * Where the Data tab leads from a dataset: the folder, collection or user that
 * holds it. A dataset can be shared without access to that parent. The parent is
 * only for navigation, so failing to read it must not stop the dataset opening;
 * the Data tab then leads to the dataset's own folder, which the user can read.
 */
async function getBrowseLocation(datasetFolder: GirderModel): Promise<GirderModel> {
  const { _id, parentId, parentCollection } = datasetFolder;
  if (!parentId || !parentCollection) {
    throw new Error(`dataset ${_id} was not a valid girder folder`);
  }
  try {
    const { data } = parentCollection === 'folder'
      ? await getFolder(parentId)
      : await getCollectionOrUser(parentId, parentCollection as 'collection' | 'user');
    return data;
  } catch {
    return datasetFolder;
  }
}

export function useDataset() {
  function getMeta(): GirderConfig | null {
    return meta.value;
  }

  function setMeta(dataset: GirderConfig | null): void {
    meta.value = dataset;
  }

  async function loadDataset(datasetId: string): Promise<GirderConfig> {
    const requestedParentId = parentDatasetId(datasetId);
    activeParentId = requestedParentId;
    // The store outlives the viewer. Drop another dataset's metadata now, or the
    // next dataset is treated as that type (e.g. stereo) until its own arrives.
    if (meta.value && parentDatasetId(meta.value.id) !== requestedParentId) {
      setMeta(null);
    }
    const { folderId, compositeId } = await resolveDatasetFolderId(datasetId);
    const [folder, metaStatic, media] = await Promise.all([
      getFolder(folderId),
      getDataset(datasetId),
      getDatasetMedia(datasetId),
    ]);
    const dsMeta = mergeDatasetConfig(metaStatic.data, media.data, compositeId);
    // Only update the shared store for the parent dataset. Per-camera composite
    // loads (parentId/cameraName) must not overwrite multicam metadata used by
    // ViewerLoader pipeline filters and other chrome.
    if (activeParentId !== requestedParentId) {
      // The user has since opened a different dataset.
    } else if (!compositeId) {
      setMeta(dsMeta);
    } else if (!meta.value && metaStatic.data.type === MultiType) {
      // Landing on a camera URL first: prime parent meta so pipeline filters see subType.
      setMeta({
        ...metaStatic.data,
        imageData: [],
        videoUrl: undefined,
      });
    }
    let browseFolder = folder.data;
    if (metaStatic.data.type === MultiType || compositeId) {
      const multiCamRootId = parentDatasetId(datasetId);
      if (multiCamRootId !== folderId) {
        browseFolder = (await getFolder(multiCamRootId)).data;
      }
    }
    useLocation().setLocation(await getBrowseLocation(browseFolder));
    return dsMeta;
  }

  return {
    meta,
    getMeta,
    setMeta,
    loadDataset,
  };
}
