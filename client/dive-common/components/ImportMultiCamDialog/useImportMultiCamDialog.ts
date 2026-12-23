/**
 * Composable backing the multicam import dialog. Its return value is `ImportMultiCamContext`
 * (`ctx`): shared reactive state, computeds, and handlers passed from the shell to child
 * panels via the `ctx` prop — not the shell's platform props from Upload/Recent.
 */
import {
  computed, onMounted, ref, Ref,
} from 'vue';
import { deleteRecordKey, setRecordKey } from 'dive-common/utils/recordRef';
import { filterByGlob } from 'platform/desktop/sharedUtils';
import {
  MediaImportResponse,
  DatasetType,
  useApi,
  MultiCamImportFolderArgs,
  MultiCamImportKeywordArgs,
} from 'dive-common/apispec';
import {
  applyParentPathToAssignments,
  commonPathPrefix,
  groupParentFolderByCamera,
  inferSubfolderImportType,
  isValidCameraName,
  organizeSubfolderCameras,
  suggestedDatasetNameFromCameraPaths,
  pickDefaultMulticamCamera,
  rootLevelImageFiles,
  subfolderVideoDisplayLabel,
} from 'dive-common/components/ImportMultiCamDialog/multicamSubfolderLayout';
import {
  detectFolderModalities,
  groupByModality,
  modalityGlob,
  viewFolderDatasetName,
} from 'dive-common/viewFolderFormat';
import { findStereoCalibrationInFileList } from 'dive-common/stereoParentFolder';
import {
  assignRegistrationFilesToCameras,
  findRegistrationFilesInFileList,
} from 'dive-common/registrationParentFolder';
import { ImageSequenceType, VideoType } from 'dive-common/constants';
import { useRequest } from 'dive-common/use';
import {
  MulticamImportType,
  validateMulticamImageSets,
} from 'dive-common/components/ImportMultiCamDialog/validateMulticamImageSets';

/**
 * A chosen metadata attachment. One record replaces the parallel path/name pair the dialog used
 * to carry: the two were always written and cleared together, and only one of them is ever
 * shown.
 */
interface MetadataSelection {
  /** What the import receives: an absolute path on desktop, an opaque registry key on web. */
  value: string;
  /** What the dialog shows. */
  name: string;
}

function metadataSelection(
  ret: { filePaths: string[]; selectionId?: string },
): MetadataSelection {
  // Web hands back a single-file pick, so filePaths[0] is already the basename the dialog
  // should show; desktop hands back the absolute path, which is what it shows.
  const [path] = ret.filePaths;
  return { value: ret.selectionId || path, name: path };
}

export interface UseImportMultiCamDialogProps {
  stereo?: boolean;
  dataType: typeof VideoType | typeof ImageSequenceType;
  importMedia: (path: string) => Promise<MediaImportResponse>;
  /**
   * Offer a per-camera registration .json transform file picker for cameras
   * after the first (parsed by the desktop backend or the web upload flow at
   * import time). Ignored for stereo imports, which use calibration files.
   */
  enableTransformImport?: boolean;
  enableSubfolderImport?: boolean;
  registerSubfolderCameras?: (assignments: {
    cameraName: string;
    sourcePath: string;
    files: File[];
  }[]) => void;
  unregisterSubfolderCamera?: (sourcePath: string) => void;
  renameSubfolderCamera?: (oldSourcePath: string, newSourcePath: string) => void;
}

export function useImportMultiCamDialog(
  props: UseImportMultiCamDialogProps,
  emit: (event: 'begin-multicam-import', args: MultiCamImportFolderArgs | MultiCamImportKeywordArgs) => void,
) {
  const {
    openFromDisk,
    getLastCalibration,
    saveCalibration,
    stashCalibrationFile,
    stashTransformFile,
    listParentFolderCameras,
    resolveMulticamCameraSourcePath,
    findParentFolderCalibrationFile,
    findParentFolderTransformFiles,
  } = useApi();
  const importType: Ref<MulticamImportType> = ref('');
  const folderList: Ref<Record<string, {
    /** What the import receives: a path on desktop, a key into the picked files on web. */
    sourcePath: string;
    /** Folder or file name to show, when sourcePath is an opaque web key. */
    sourceName?: string;
    trackFile: string;
    transformFile: string;
    /**
     * Optional camera-local metadata attachment. `value` is what the import receives (an
     * absolute path on desktop, an opaque registry key on web); `name` is what the dialog
     * shows. Absent until the user picks one.
     */
    metadata?: MetadataSelection;
    type?: DatasetType;
    /** Filename glob when cameras share one folder (per-modality suffixes). */
    glob?: string;
  }>> = ref({});
  const parentFolderName = ref('');
  const subfolderLayoutLabel = ref('');
  const keywordFolder = ref('');
  const pendingImportPayloads: Ref<Record<string, MediaImportResponse | null>> = ref({});
  const globList: Ref<Record<string, { glob: string; trackFile: string }>> = ref({});
  const calibrationFile = ref('');
  const lastCalibrationPath = ref('');
  const calibrationAutoDiscoveryFailed = ref(false);
  // Optional per-dataset metadata file (e.g. sea-lion flight log). Not gated to
  // stereo; applies to any multicam import.
  const metadata: Ref<MetadataSelection | null> = ref(null);
  const datasetName = ref('');
  /** The last name the dialog filled in; a datasetName that differs was typed by the user. */
  let suggestedDatasetName = '';
  const subfolderOriginalNames: Ref<Record<string, string>> = ref({});
  const cameraOrder: Ref<string[]> = ref([]);
  const defaultDisplay = ref('left');
  const importAnnotationFilesCheck = ref(false);
  // When set, cameras may have differing frame counts; frames are aligned downstream
  // by their filename-encoded timestamps instead of by exact positional index. Enables
  // importing datasets with dropped frames. See validateMulticamImageSets.
  const inferFrameIndexFromFilename = ref(false);
  const { error: importError, request: importRequest } = useRequest();

  onMounted(async () => {
    if (props.stereo && getLastCalibration) {
      const lastCalibration = await getLastCalibration();
      if (lastCalibration) {
        lastCalibrationPath.value = lastCalibration;
      }
    }
  });

  const lastCalibrationFileName = computed(() => {
    if (!lastCalibrationPath.value) {
      return '';
    }
    return lastCalibrationPath.value.replace(/^.*[\\/]/, '');
  });

  const showLastCalibrationSuggestion = computed(
    () => props.stereo
      && !calibrationFile.value
      && !!lastCalibrationPath.value,
  );

  // Per-camera transform pickers: multicam only (stereo uses calibration),
  // folder-based modes only, and never for the first (reference) camera.
  const transformImportEnabled = computed(
    () => !!props.enableTransformImport && !props.stereo,
  );

  const orderedCameraKeys = computed(() => {
    const keys = Object.keys(folderList.value);
    const ordered = cameraOrder.value.filter((key) => keys.includes(key));
    const remaining = keys.filter((key) => !ordered.includes(key));
    return [...ordered, ...remaining];
  });

  const syncDefaultDisplay = () => {
    const keys = orderedCameraKeys.value.length
      ? orderedCameraKeys.value
      : Object.keys(folderList.value);
    if (!keys.length) {
      return;
    }
    if (!keys.includes(defaultDisplay.value)) {
      defaultDisplay.value = pickDefaultMulticamCamera(keys, { preferLeftForStereo: props.stereo });
    }
  };

  /** Modes whose cameras are entries of folderList. */
  const usesFolderList = () => importType.value === 'multi'
    || importType.value === 'subfolders'
    || importType.value === 'stitched';
  /** Stereo modes that start from fixed left/right entries. */
  const seedsStereoPair = () => importType.value === 'stitched'
    || (!!props.stereo && importType.value === 'multi');

  const clearCameraSet = () => {
    keywordFolder.value = '';
    parentFolderName.value = '';
    subfolderLayoutLabel.value = '';
    datasetName.value = '';
    suggestedDatasetName = '';
    calibrationFile.value = '';
    calibrationAutoDiscoveryFailed.value = false;
    subfolderOriginalNames.value = {};
    cameraOrder.value = [];
    defaultDisplay.value = props.stereo ? 'left' : 'center';
    if (seedsStereoPair()) {
      folderList.value = {
        left: { sourcePath: '', trackFile: '', transformFile: '' },
        right: { sourcePath: '', trackFile: '', transformFile: '' },
      };
    } else {
      folderList.value = {};
    }
    if (props.stereo && importType.value === 'keyword') {
      globList.value = {
        left: { glob: '', trackFile: '' },
        right: { glob: '', trackFile: '' },
      };
    } else {
      globList.value = {};
    }

    if (usesFolderList()) {
      if (seedsStereoPair()) {
        pendingImportPayloads.value = {
          left: null,
          right: null,
        };
        cameraOrder.value = ['left', 'right'];
      } else {
        pendingImportPayloads.value = {};
      }
    } else if (importType.value === 'keyword') {
      pendingImportPayloads.value = { keyword: null };
      if (props.stereo) {
        cameraOrder.value = ['left', 'right'];
        defaultDisplay.value = 'left';
      }
    }
  };
  clearCameraSet();

  if (props.dataType === VideoType && !props.enableSubfolderImport && !props.stereo) {
    importType.value = 'multi';
  }

  const displayKeys = computed(() => {
    if (usesFolderList()) {
      return orderedCameraKeys.value;
    }
    if (importType.value === 'keyword') return Object.keys(globList.value);
    return [];
  });

  const canMoveCamera = (key: string, delta: number) => {
    const order = orderedCameraKeys.value;
    const index = order.indexOf(key);
    if (index === -1) {
      return false;
    }
    const target = index + delta;
    return target >= 0 && target < order.length;
  };

  const moveCamera = (key: string, delta: number) => {
    const order = [...orderedCameraKeys.value];
    const index = order.indexOf(key);
    if (index === -1) {
      return;
    }
    const target = index + delta;
    if (target < 0 || target >= order.length) {
      return;
    }
    order.splice(index, 1);
    order.splice(target, 0, key);
    cameraOrder.value = order;
  };

  const displayKeysKey = computed(() => displayKeys.value.join('|'));

  const camerasReady = computed(() => {
    if (!usesFolderList()) {
      return false;
    }
    const keys = Object.keys(folderList.value);
    if (!keys.length) {
      return false;
    }
    return keys.every(
      (key) => folderList.value[key].sourcePath !== ''
        && pendingImportPayloads.value[key] !== null,
    );
  });

  const globImages = computed(() => {
    const filtered: Record<string, string[]> = {};
    Object.entries(globList.value).forEach(([cameraName, val]) => {
      const payload = pendingImportPayloads.value.keyword;
      filtered[cameraName] = filterByGlob(val.glob, payload?.jsonConfig.originalImageFiles);
    });
    return filtered;
  });

  const folderImages = computed(() => {
    const filtered: Record<string, string[]> = {};
    Object.entries(folderList.value).forEach(([cameraName, entry]) => {
      const payload = pendingImportPayloads.value[cameraName];
      const images = payload?.jsonConfig.originalImageFiles || [];
      filtered[cameraName] = entry.glob ? filterByGlob(entry.glob, images) : images;
    });
    return filtered;
  });

  const filteredImages = computed(() => (importType.value === 'keyword'
    ? globImages.value : folderImages.value));

  const errorMessage = computed(() => {
    if (importError.value) {
      return importError.value;
    }

    if (
      Object.values(pendingImportPayloads.value).length === 0
      || Object.values(pendingImportPayloads.value).some((v) => v === null)
      || importType.value === ''
    ) {
      return null;
    }

    return validateMulticamImageSets(
      importType.value,
      filteredImages.value,
      Object.keys(globList.value).length,
      props.dataType,
      inferFrameIndexFromFilename.value,
    );
  });

  const nextSteps = computed(() => {
    if (errorMessage.value !== null) {
      return false;
    }
    if (usesFolderList()) {
      return camerasReady.value && datasetName.value.trim().length > 0;
    }
    if (importType.value === 'keyword' && keywordFolder.value) {
      return true;
    }
    return false;
  });

  /** Why Begin Import is disabled, when the cause is something the user can fix here. */
  const nextStepsBlocker = computed(() => {
    if (nextSteps.value || errorMessage.value !== null) {
      return '';
    }
    if (usesFolderList() && camerasReady.value && !datasetName.value.trim()) {
      return 'Dataset name is required';
    }
    return '';
  });

  const showFinalizeStep = computed(() => {
    if (importType.value === 'subfolders') {
      return false;
    }
    if (importType.value === 'multi' || importType.value === 'stitched') {
      return camerasReady.value;
    }
    if (importType.value === 'keyword') {
      return nextSteps.value;
    }
    return false;
  });

  /**
   * Flat view-folder fallback for parent-folder import: the chosen folder has
   * no camera subfolders but holds *_rgb / *_ir / *_uv images directly (e.g.
   * a center_view/ or CENT/ swathe folder). Splits it into one camera per
   * modality sharing the folder via per-camera filename globs. Returns false
   * when the folder does not follow the modality-suffix convention.
   */
  async function openFlatViewFolder(
    parentPath: string,
    fileList?: File[],
    root?: string,
  ): Promise<boolean> {
    let rootImages: File[] = [];
    let sharedPayload: MediaImportResponse | null = null;
    let imageNames: string[] = [];
    if (fileList?.length) {
      rootImages = rootLevelImageFiles(fileList, root || parentPath);
      imageNames = rootImages.map((file) => file.name);
    } else {
      try {
        sharedPayload = await props.importMedia(parentPath);
      } catch {
        // Not importable as a flat image folder; fall back to subfolder handling
        return false;
      }
      imageNames = sharedPayload.jsonConfig.originalImageFiles || [];
    }
    const modalities = detectFolderModalities(imageNames);
    if (!modalities.length) {
      return false;
    }

    const parentLabel = parentPath.split(/[/\\]/).pop() || parentPath || 'parent folder';
    parentFolderName.value = parentLabel;
    subfolderLayoutLabel.value = `${modalities.join(', ')} (flat view folder)`;
    if (!datasetName.value.trim()) {
      datasetName.value = viewFolderDatasetName(parentPath);
    }

    // Cameras share the folder, so stash the full selection once; globs filter later
    if (props.registerSubfolderCameras && rootImages.length) {
      props.registerSubfolderCameras([{
        cameraName: modalities[0],
        sourcePath: parentPath,
        files: rootImages,
      }]);
    }

    folderList.value = {};
    pendingImportPayloads.value = {};
    subfolderOriginalNames.value = {};
    cameraOrder.value = [...modalities];
    const grouped = groupByModality(imageNames);

    for (let i = 0; i < modalities.length; i += 1) {
      const modality = modalities[i];
      const glob = modalityGlob(modality);
      const modalityNames = grouped.get(modality) ?? [];
      setRecordKey(subfolderOriginalNames, modality, `${parentLabel} (${glob})`);
      setRecordKey(folderList, modality, {
        sourcePath: parentPath,
        trackFile: '',
        transformFile: '',
        glob,
        type: props.registerSubfolderCameras
          ? inferSubfolderImportType(
            modalityNames.map((name) => ({ name })),
            { largeImageForTiff: true },
          )
          : props.dataType,
      });
      // eslint-disable-next-line no-await-in-loop -- shared payload reused after first load
      const mediaPayload = sharedPayload ?? await props.importMedia(parentPath);
      sharedPayload = mediaPayload;
      setRecordKey(pendingImportPayloads, modality, mediaPayload);
    }
    [defaultDisplay.value] = modalities;
    // Modalities may drop frames independently; align by filename timestamps downstream
    inferFrameIndexFromFilename.value = true;
    // Registration .json files in the view folder attach to modality cameras
    await discoverParentFolderTransform(parentPath, fileList, root || parentPath);
    return true;
  }

  async function openParentFolder() {
    const ret = await openFromDisk(props.dataType, true);
    if (ret.canceled) {
      return;
    }
    const useDesktopDiscovery = !ret.fileList?.length && !!ret.filePaths?.[0]
      && !!listParentFolderCameras;
    if (!ret.fileList?.length && !useDesktopDiscovery) {
      return;
    }

    await importRequest(async () => {
      let parentPath = '';
      let grouped: Map<string, File[]> | undefined;
      let folderNames: string[] = [];
      let desktopCameras: { name: string; sourcePath: string }[] | undefined;
      const mediaType = props.dataType === VideoType ? 'video' : 'image-sequence';

      if (ret.fileList?.length) {
        const paths = ret.fileList.map((f) => f.webkitRelativePath || f.name);
        parentPath = ret.root || commonPathPrefix(paths);
        grouped = groupParentFolderByCamera(ret.fileList, {
          allowRootLevelVideos: props.dataType === VideoType,
          mediaType,
        }, parentPath);
        folderNames = [...grouped.keys()];
      } else {
        const [firstPath] = ret.filePaths;
        parentPath = firstPath;
        desktopCameras = await listParentFolderCameras!(parentPath, mediaType);
        folderNames = desktopCameras.map((camera) => camera.name);
      }

      if (!folderNames.length && !props.stereo && props.dataType === ImageSequenceType) {
        const flatViewHandled = await openFlatViewFolder(parentPath, ret.fileList, ret.root);
        if (flatViewHandled) {
          return;
        }
      }

      const organized = organizeSubfolderCameras(folderNames, {
        preferLeftForStereo: props.stereo,
      });
      if (organized.error) {
        throw new Error(organized.error);
      }

      const parentLabel = parentPath.split(/[/\\]/).pop() || parentPath || 'parent folder';
      parentFolderName.value = parentLabel;
      subfolderLayoutLabel.value = organized.layoutLabel;
      if (!datasetName.value.trim()) {
        datasetName.value = parentFolderName.value;
      }

      await discoverParentFolderCalibration(
        parentPath,
        ret.fileList,
        ret.root || parentPath,
      );

      let { assignments } = organized;
      if (useDesktopDiscovery) {
        if (desktopCameras?.length) {
          assignments = assignments.map((assignment) => {
            const discovered = desktopCameras?.find(
              (camera) => camera.name === assignment.folderName,
            );
            return discovered
              ? { ...assignment, sourcePath: discovered.sourcePath }
              : assignment;
          });
        } else {
          assignments = applyParentPathToAssignments(parentPath, assignments);
        }
        if (resolveMulticamCameraSourcePath) {
          assignments = await Promise.all(assignments.map(async (assignment) => ({
            ...assignment,
            sourcePath: await resolveMulticamCameraSourcePath(assignment.sourcePath, mediaType),
          })));
        }
      }

      const registryPayload = assignments.map((assignment) => ({
        cameraName: assignment.cameraName,
        sourcePath: assignment.sourcePath,
        files: grouped?.get(assignment.folderName) ?? [],
      }));
      if (props.registerSubfolderCameras) {
        props.registerSubfolderCameras(registryPayload);
      }

      folderList.value = {};
      pendingImportPayloads.value = {};
      subfolderOriginalNames.value = {};
      cameraOrder.value = registryPayload.map((item) => item.cameraName);

      for (let i = 0; i < registryPayload.length; i += 1) {
        const { cameraName, sourcePath, files } = registryPayload[i];
        if (grouped && !files.length) {
          throw new Error(`Camera "${organized.assignments[i].folderName}" has no media files`);
        }
        setRecordKey(
          subfolderOriginalNames,
          cameraName,
          subfolderSourceDisplayLabel(
            sourcePath,
            organized.assignments[i].folderName,
            files,
          ),
        );
        setRecordKey(folderList, cameraName, {
          sourcePath,
          trackFile: '',
          transformFile: '',
          type: props.registerSubfolderCameras && props.dataType !== VideoType
            ? inferSubfolderImportType(files, { largeImageForTiff: true })
            : props.dataType,
        });
        // eslint-disable-next-line no-await-in-loop -- import each camera media sequentially
        const mediaPayload = await props.importMedia(sourcePath);
        setRecordKey(pendingImportPayloads, cameraName, mediaPayload);
      }
      defaultDisplay.value = pickDefaultMulticamCamera(
        registryPayload.map((item) => item.cameraName),
        { preferLeftForStereo: props.stereo },
      );
      syncDefaultDisplay();
      await discoverParentFolderTransform(parentPath, ret.fileList, ret.root || parentPath);
    });
  }

  function renameCamera(oldKey: string, newName: string) {
    const newKey = (typeof newName === 'string' ? newName : '').trim();
    if (!newKey || newKey === oldKey) {
      return;
    }
    if (!isValidCameraName(newKey)) {
      throw new Error('Camera name must be letters, numbers, and underscores only');
    }
    if (folderList.value[newKey]) {
      throw new Error(`Camera name "${newKey}" already exists`);
    }
    const entry = folderList.value[oldKey];
    const payload = pendingImportPayloads.value[oldKey];
    const original = subfolderOriginalNames.value[oldKey];
    const { sourcePath } = entry;

    // Glob cameras share their folder (and registry key) with sibling cameras
    if (importType.value === 'subfolders' && props.renameSubfolderCamera && !entry.glob) {
      props.renameSubfolderCamera(sourcePath, newKey);
    }

    setRecordKey(folderList, newKey, {
      sourcePath: (importType.value === 'subfolders' && !listParentFolderCameras && !entry.glob)
        ? newKey : sourcePath,
      ...(entry.sourceName ? { sourceName: entry.sourceName } : {}),
      trackFile: entry.trackFile,
      transformFile: entry.transformFile,
      ...(entry.metadata ? { metadata: entry.metadata } : {}),
      ...(entry.type ? { type: entry.type } : {}),
      ...(entry.glob ? { glob: entry.glob } : {}),
    });
    deleteRecordKey(folderList, oldKey);

    if (payload !== undefined) {
      setRecordKey(pendingImportPayloads, newKey, payload);
      deleteRecordKey(pendingImportPayloads, oldKey);
    }
    if (original) {
      setRecordKey(subfolderOriginalNames, newKey, original);
      deleteRecordKey(subfolderOriginalNames, oldKey);
    }
    if (defaultDisplay.value === oldKey) {
      defaultDisplay.value = newKey;
    }
    cameraOrder.value = cameraOrder.value.map((k) => (k === oldKey ? newKey : k));
    syncDefaultDisplay();
  }

  async function updateSubfolderCameraSource(
    cameraKey: string,
    sourcePath: string,
    displayRoot?: string,
    files: File[] = [],
  ) {
    const mediaType = props.dataType === VideoType ? 'video' : 'image-sequence';
    let resolvedPath = sourcePath;
    if (resolveMulticamCameraSourcePath) {
      resolvedPath = await resolveMulticamCameraSourcePath(sourcePath, mediaType);
    }
    const oldEntry = folderList.value[cameraKey];
    const oldSourcePath = oldEntry?.sourcePath;
    const oldSourceShared = Object.entries(folderList.value)
      .some(([otherKey, entry]) => otherKey !== cameraKey && entry.sourcePath === oldSourcePath);
    if (oldSourcePath && props.unregisterSubfolderCamera && !oldSourceShared) {
      props.unregisterSubfolderCamera(oldSourcePath);
    }
    const displayName = props.dataType === VideoType
      ? subfolderSourceDisplayLabel(resolvedPath, cameraKey, files)
      : ((displayRoot || sourcePath).split(/[/\\]/).pop() || cameraKey);
    setRecordKey(subfolderOriginalNames, cameraKey, displayName);
    // Rebuild the entry: choosing a real folder drops any modality glob
    setRecordKey(folderList, cameraKey, {
      sourcePath: resolvedPath,
      trackFile: '',
      transformFile: '',
      ...(oldEntry?.type ? { type: oldEntry.type } : {}),
    });
    if (props.registerSubfolderCameras && files.length) {
      props.registerSubfolderCameras([{
        cameraName: cameraKey,
        sourcePath: resolvedPath,
        files,
      }]);
    }
    setRecordKey(
      pendingImportPayloads,
      cameraKey,
      await props.importMedia(resolvedPath),
    );
  }

  /** Names of picked annotation and transform files, by the opaque key web gives each pick. */
  const pickedFileNames: Ref<Record<string, string>> = ref({});

  /** What a picked file is imported as: its path on desktop, its registry key on web. */
  function pickedFileValue(ret: { filePaths: string[]; selectionId?: string }): string {
    const [path] = ret.filePaths;
    if (!ret.selectionId) {
      return path;
    }
    setRecordKey(pickedFileNames, ret.selectionId, path);
    return ret.selectionId;
  }

  /** The text to show for a trackFile or transformFile value. */
  function pickedFileName(value: string): string {
    return pickedFileNames.value[value] ?? value;
  }

  async function openAnnotationFile(folder: string) {
    const ret = await openFromDisk('annotation');
    if (!ret.canceled) {
      if (ret.filePaths?.length) {
        folderList.value[folder].trackFile = pickedFileValue(ret);
      }
    }
  }

  function showTransformFileField(folder: string) {
    return transformImportEnabled.value
      && (importType.value === 'multi' || importType.value === 'subfolders')
      && orderedCameraKeys.value.indexOf(folder) > 0;
  }

  async function openTransformFile(folder: string) {
    const ret = await openFromDisk('transform');
    if (!ret.canceled && ret.filePaths?.length) {
      folderList.value[folder].transformFile = pickedFileValue(ret);
    }
  }

  function clearTransformFile(folder: string) {
    folderList.value[folder].transformFile = '';
  }

  async function openCameraMetadataFile(folder: string) {
    const ret = await openFromDisk('metadata');
    if (!ret.canceled && ret.filePaths?.length) {
      setRecordKey(folderList, folder, { ...folderList.value[folder], metadata: metadataSelection(ret) });
    }
  }

  function clearCameraMetadataFile(folder: string) {
    const entry = { ...folderList.value[folder] };
    delete entry.metadata;
    setRecordKey(folderList, folder, entry);
  }

  async function open(
    dstype: DatasetType | 'calibration' | 'text' | 'metadata',
    folder: string | 'calibration' | 'metadata',
    directory = false,
  ) {
    const ret = await openFromDisk(dstype, directory || dstype === 'image-sequence');
    if (!ret.canceled) {
      const path = ret.filePaths[0];
      const sourceName = ret.root || path;
      const sourcePath = ret.selectionId || sourceName;
      if (folder === 'calibration') {
        calibrationFile.value = path;
        calibrationAutoDiscoveryFailed.value = false;
        lastCalibrationPath.value = path;
        if (saveCalibration) {
          saveCalibration(path);
        }
      } else if (folder === 'metadata') {
        metadata.value = metadataSelection(ret);
      } else if (importType.value === 'multi') {
        folderList.value[folder].sourcePath = sourcePath;
        folderList.value[folder].sourceName = sourceName;
        folderList.value[folder].trackFile = '';
        folderList.value[folder].transformFile = '';
        if (props.registerSubfolderCameras && ret.fileList?.length) {
          props.registerSubfolderCameras([{
            cameraName: folder,
            sourcePath,
            files: ret.fileList,
          }]);
        }
        setRecordKey(
          pendingImportPayloads,
          folder,
          await importRequest(() => props.importMedia(sourcePath)),
        );
        syncSuggestedDatasetNameFromCameraPaths();
      } else if (importType.value === 'stitched') {
        const cameras = Object.keys(folderList.value);
        cameras.forEach((camera) => {
          folderList.value[camera].sourcePath = sourcePath;
          folderList.value[camera].sourceName = sourceName;
          folderList.value[camera].trackFile = '';
        });
        if (props.registerSubfolderCameras && ret.fileList?.length) {
          props.registerSubfolderCameras([{
            cameraName: cameras[0],
            sourcePath,
            files: ret.fileList,
          }]);
        }
        const payload = await importRequest(() => props.importMedia(sourcePath));
        cameras.forEach((camera) => setRecordKey(pendingImportPayloads, camera, payload));
        if (!datasetName.value.trim()) {
          const label = sourceName.split(/[\\/]/).filter((part) => part).pop() || '';
          datasetName.value = props.dataType !== VideoType ? label : label.replace(/\.[^.]+$/, '');
        }
      } else if (importType.value === 'subfolders') {
        await importRequest(() => updateSubfolderCameraSource(
          folder,
          sourcePath,
          sourceName,
          ret.fileList ?? [],
        ));
      } else if (importType.value === 'keyword') {
        keywordFolder.value = sourceName;
        pendingImportPayloads.value.keyword = await importRequest(
          () => props.importMedia(ret.selectionId || path),
        );
      }
    }
  }

  const deleteSet = (key: string) => {
    if (importType.value === 'multi' || importType.value === 'subfolders') {
      const { sourcePath } = folderList.value[key];
      const sharedByAnother = Object.entries(folderList.value)
        .some(([otherKey, entry]) => otherKey !== key && entry.sourcePath === sourcePath);
      if (importType.value === 'subfolders' && props.unregisterSubfolderCamera && !sharedByAnother) {
        props.unregisterSubfolderCamera(sourcePath);
      }
      deleteRecordKey(folderList, key);
      deleteRecordKey(pendingImportPayloads, key);
      deleteRecordKey(subfolderOriginalNames, key);
      cameraOrder.value = cameraOrder.value.filter((k) => k !== key);
      syncDefaultDisplay();
    } else if (importType.value === 'keyword') {
      deleteRecordKey(globList, key);
    }
  };

  async function onRenameCamera(oldKey: string, newName: string) {
    try {
      renameCamera(oldKey, newName);
    } catch (err) {
      await importRequest(() => Promise.reject(err));
    }
  }

  const addNewSet = (name: string) => {
    if (importType.value === 'multi') {
      const pickDefault = () => pickDefaultMulticamCamera(
        orderedCameraKeys.value,
        { preferLeftForStereo: props.stereo },
      );
      // Re-pick the default as cameras arrive, unless the user chose a different one.
      const isAutomatic = !folderList.value[defaultDisplay.value]
        || defaultDisplay.value === pickDefault();
      setRecordKey(folderList, name, {
        sourcePath: '',
        trackFile: '',
        transformFile: '',
      });
      setRecordKey(pendingImportPayloads, name, null);
      cameraOrder.value = [...cameraOrder.value, name];
      if (isAutomatic) {
        defaultDisplay.value = pickDefault();
      }
    } else if (importType.value === 'keyword') {
      setRecordKey(globList, name, { glob: '', trackFile: '' });
    }
  };

  const prepForImport = () => {
    if (!importAnnotationFilesCheck.value) {
      Object.keys(folderList.value).forEach((key) => {
        folderList.value[key].trackFile = '';
      });
    }
    if (usesFolderList()) {
      const sourceList: MultiCamImportFolderArgs['sourceList'] = {};
      orderedCameraKeys.value.forEach((key) => {
        if (folderList.value[key]) {
          const {
            sourcePath, trackFile, transformFile, metadata: cameraMetadata, type, glob,
          } = folderList.value[key];
          if (type === 'multi') {
            // Sub Cameras shouldn't be multi types
            return;
          }
          sourceList[key] = {
            sourcePath,
            trackFile,
            ...(type ? { type } : {}),
            ...(glob ? { glob } : {}),
            ...(cameraMetadata ? { metadataFile: cameraMetadata.value } : {}),
          };
          // Transforms only apply to cameras after the first (reference) one.
          if (transformFile && showTransformFileField(key)) {
            sourceList[key].transformFile = transformFile;
          }
        }
      });
      const args: MultiCamImportFolderArgs = {
        datasetName: datasetName.value.trim(),
        defaultDisplay: defaultDisplay.value,
        cameraOrder: orderedCameraKeys.value,
        sourceList,
        calibrationFile: calibrationFile.value,
        metadataFile: metadata.value?.value,
        type: props.dataType,
        ...(importType.value === 'stitched' ? { stitched: true } : {}),
      };
      emit('begin-multicam-import', args);
    } else if (importType.value === 'keyword') {
      const args: MultiCamImportKeywordArgs = {
        defaultDisplay: defaultDisplay.value,
        sourcePath: keywordFolder.value,
        globList: globList.value,
        calibrationFile: calibrationFile.value,
        metadataFile: metadata.value?.value,
        type: 'image-sequence',
      };
      emit('begin-multicam-import', args);
    }
  };

  const datasetNameRules = [
    (val: string) => (val || '').trim().length > 0 || 'Dataset name is required',
  ];

  function syncSuggestedDatasetNameFromCameraPaths() {
    if (importType.value !== 'multi') {
      return;
    }
    if (datasetName.value.trim() && datasetName.value !== suggestedDatasetName) {
      return;
    }
    const entries = Object.values(folderList.value);
    const paths = entries
      .map((entry) => entry.sourceName || entry.sourcePath)
      .filter((path) => path);
    if (paths.length !== entries.length) {
      return;
    }
    const label = suggestedDatasetNameFromCameraPaths(paths, props.dataType === VideoType);
    if (label) {
      suggestedDatasetName = label;
      datasetName.value = label;
    }
  }

  function clearCalibration() {
    calibrationFile.value = '';
  }

  function clearMetadataFile() {
    metadata.value = null;
  }

  function applyLastCalibration() {
    if (!lastCalibrationPath.value) {
      return;
    }
    calibrationFile.value = lastCalibrationPath.value;
    calibrationAutoDiscoveryFailed.value = false;
  }

  function subfolderSourceDisplayLabel(
    sourcePath: string,
    folderName: string,
    files: File[] = [],
  ): string {
    if (props.dataType === VideoType) {
      return subfolderVideoDisplayLabel(sourcePath, folderName, files);
    }
    return folderName;
  }

  /**
   * Auto-attach the DIVE camera-registration .json files found in the parent
   * folder root as the import's transform files (desktop multicam subfolder
   * imports only). A per-camera <camera>_to_<reference>_registration.json
   * (or <camera>_registration.json) is attached to its matching camera slot;
   * any other self-identified registration file goes to the first free
   * camera after the reference -- the file's pairs name their own cameras,
   * so which slot carries it doesn't matter. Each shows in that camera's
   * (clearable) transform field.
   */
  async function discoverParentFolderTransform(
    parentPath: string,
    fileList?: File[],
    root?: string,
  ) {
    if (!transformImportEnabled.value) {
      return;
    }
    let discovered: string[] = [];
    if (fileList?.length) {
      // Web: scan the selected folder's root-level files; keep each File for
      // upload time (paths are not filesystem paths in the browser).
      const found = await findRegistrationFilesInFileList(
        fileList,
        root || parentPath,
        commonPathPrefix,
      );
      found.forEach((match) => stashTransformFile?.(match.path, match.file));
      discovered = found.map((match) => match.path);
    } else if (findParentFolderTransformFiles) {
      discovered = await findParentFolderTransformFiles(parentPath);
    } else {
      return;
    }
    const { assignments } = assignRegistrationFilesToCameras(
      discovered,
      orderedCameraKeys.value.filter((key) => folderList.value[key]),
    );
    assignments.forEach(({ camera, filePath }) => {
      folderList.value[camera].transformFile = filePath;
    });
  }

  async function discoverParentFolderCalibration(
    parentPath: string,
    fileList?: File[],
    root?: string,
  ) {
    if (!props.stereo) {
      return;
    }
    let discoveredPath: string | null = null;
    let discoveredFile: File | undefined;
    if (fileList?.length) {
      const found = findStereoCalibrationInFileList(fileList, root || parentPath, commonPathPrefix);
      if (found) {
        discoveredPath = found.path;
        discoveredFile = found.file;
      }
    } else if (findParentFolderCalibrationFile) {
      discoveredPath = await findParentFolderCalibrationFile(parentPath);
    }
    if (!discoveredPath) {
      calibrationAutoDiscoveryFailed.value = true;
      return;
    }
    calibrationAutoDiscoveryFailed.value = false;
    calibrationFile.value = discoveredPath;
    if (discoveredFile && stashCalibrationFile) {
      stashCalibrationFile(discoveredPath, discoveredFile);
    }
  }

  return {
    importType,
    folderList,
    keywordFolder,
    pendingImportPayloads,
    globList,
    filteredImages,
    calibrationFile,
    lastCalibrationFileName,
    calibrationAutoDiscoveryFailed,
    showLastCalibrationSuggestion,
    applyLastCalibration,
    defaultDisplay,
    displayKeys,
    displayKeysKey,
    orderedCameraKeys,
    camerasReady,
    canMoveCamera,
    moveCamera,
    importAnnotationFilesCheck,
    inferFrameIndexFromFilename,
    parentFolderName,
    subfolderLayoutLabel,
    subfolderOriginalNames,
    datasetName,
    datasetNameRules,
    errorMessage,
    nextSteps,
    nextStepsBlocker,
    showFinalizeStep,
    open,
    openParentFolder,
    prepForImport,
    addNewSet,
    clearCameraSet,
    deleteSet,
    onRenameCamera,
    openAnnotationFile,
    transformImportEnabled,
    showTransformFileField,
    openTransformFile,
    pickedFileName,
    clearTransformFile,
    openCameraMetadataFile,
    clearCameraMetadataFile,
    clearCalibration,
    metadata,
    clearMetadataFile,
  };
}
