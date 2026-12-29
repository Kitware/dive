import type { GirderModel } from '@girder/components';
import girderRest from 'platform/web-girder/plugins/girder';

function deleteResources(resources: Array<Pick<GirderModel, '_id' | '_modelType'>>) {
  const formData = new FormData();
  formData.set(
    'resources',
    JSON.stringify({
      folder: resources
        .filter((resource) => resource._modelType === 'folder')
        .map((resource) => resource._id),
      item: resources
        .filter((resource) => resource._modelType === 'item')
        .map((resource) => resource._id),
    }),
  );
  return girderRest.delete('resource', { data: formData });
}

function deleteItem(itemId: string) {
  return girderRest.delete(`item/${itemId}`);
}

function getItemsInFolder(folderId: string, limit: number, offset = 0) {
  return girderRest.get<GirderModel[]>('item', {
    params: { folderId, limit, offset },
  });
}

function getFolder(folderId: string) {
  return girderRest.get<GirderModel>(`folder/${folderId}`);
}

function getCollectionOrUser(id: string, modelType: 'collection' | 'user') {
  return girderRest.get<GirderModel>(`${modelType}/${id}`);
}

function setUsePrivateQueue(userId: string, value = false) {
  return girderRest.put<{
    user_private_queue_enabled: boolean;
  }>(`user/${userId}/use_private_queue`, null, {
    params: {
      privateQueueEnabled: value,
    },
  });
}

async function getSharedWithMeFolders(
  limit?: number,
  offset?: number,
  sort?: string,
  sortdir?: number,
  onlyNonAccessibles: boolean = true,
) {
  const response = await girderRest.get<GirderModel[]>('folder/shared-folders', {
    params: {
      limit,
      offset,
      sort,
      sortdir,
      onlyNonAccessibles,
    },
  });
  response.data.forEach((element) => {
    // eslint-disable-next-line no-param-reassign
    element._modelType = 'folder';
  });
  return response;
}

export {
  deleteResources,
  deleteItem,
  getItemsInFolder,
  getFolder,
  getCollectionOrUser,
  setUsePrivateQueue,
  getSharedWithMeFolders,
};
