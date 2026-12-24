import type { IgnoredUploadFile } from './api/dataset.service';
import { flattenUploadFiles } from './multicamFileRegistry';

export interface FolderSelection {
  /** Name of the folder the user picked; empty when the browser did not report one. */
  folderName: string;
  /** Files directly inside the folder, without the relative path the picker attaches. */
  files: File[];
  /** Subfolders left out of the upload, one entry each rather than one per file. */
  skipped: IgnoredUploadFile[];
}

const SUBFOLDER_REASON = 'Files in subfolders are not uploaded';

/**
 * Split a directory pick into the files of one dataset. The browser lists a folder
 * recursively, but a dataset is a single flat folder, as it is on desktop.
 */
export default function readFolderSelection(fileList: File[]): FolderSelection {
  const topLevel: File[] = [];
  const subfolders = new Set<string>();
  let folderName = '';
  fileList.forEach((file) => {
    const parts = file.webkitRelativePath.split('/').filter(Boolean);
    if (parts.length > 1) {
      [folderName] = parts;
    }
    if (parts.length > 2) {
      subfolders.add(parts[1]);
    } else {
      topLevel.push(file);
    }
  });
  return {
    folderName,
    files: flattenUploadFiles(topLevel),
    skipped: [...subfolders].map((name) => ({ name: `${name}/`, reason: SUBFOLDER_REASON })),
  };
}
