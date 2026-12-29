import { readFileSync } from 'fs';
import { join } from 'path';
import { mount } from 'vue-media-annotator/testing/testUtils';
import {
  defineComponent, h, nextTick, SetupContext,
} from 'vue';

import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';

import type { ValidatedUploadRoleMap, ValidationResponse } from 'platform/web-girder/api';
import type { DatasetType } from 'dive-common/apispec';
import { openFromDisk } from 'platform/web-girder/utils';
import {
  createGirderFolder,
  finalizeMulticamDataset,
  validateUploadGroup,
} from 'platform/web-girder/api';
import Upload from './Upload.vue';

const prompt = vi.hoisted(() => vi.fn());

vi.mock('platform/web-girder/api', () => ({
  createGirderFolder: vi.fn(),
  deleteResources: vi.fn(),
  finalizeMulticamDataset: vi.fn(),
  uploadAndSetMetadataFile: vi.fn(),
  uploadCalibrationItem: vi.fn(),
  uploadMetadataFileItem: vi.fn(),
  validateUploadGroup: vi.fn(),
}));

vi.mock('platform/web-girder/store/useJobs', () => ({
  useJobs: () => ({
    setJobState: vi.fn(),
    setDatasetStatus: vi.fn(),
  }),
  isJobFinished: (status: number) => [3, 4, 5].includes(status),
  jobSucceeded: (status: number) => status === 3,
}));

vi.mock('platform/web-girder/utils', () => ({
  openFromDisk: vi.fn(),
  GirderUploadManager: class {},
}));

vi.mock('dive-common/vue-utilities/prompt-service', () => ({
  usePrompt: () => ({ prompt }),
}));

const Stub = {
  render() {
    return h('div');
  },
};

/** Renders the row slot the way UploadGirder does, with a spy for the upload action. */
function uploadGirderStub(upload: () => Promise<void>) {
  return {
    name: 'UploadGirder',
    setup(_: unknown, { slots }: SetupContext) {
      return () => h('div', slots.default?.({ upload }));
    },
  };
}

function multicamUploadGirderStub(uploadCameraDataset: () => Promise<unknown>) {
  return {
    name: 'UploadGirder',
    methods: { uploadCameraDataset },
    setup(_: unknown, { slots }: SetupContext) {
      return () => h('div', slots.default?.({ upload: () => Promise.resolve() }));
    },
  };
}

function file(name: string): File {
  return new File([name], name, { type: 'application/octet-stream' });
}

/** A File holding one of the shared TIFF fixtures in testutils/tiff. */
function tiffFixture(fixture: string, name: string): File {
  const bytes = readFileSync(join(__dirname, '..', '..', '..', '..', 'testutils', 'tiff', fixture));
  return new File([bytes], name, { type: 'image/tiff' });
}

const emptyRoles: ValidatedUploadRoleMap = {
  media: [], annotations: [], datasetConfig: [], frameMetadata: [], ignored: [],
};

/** A passing validation response; unnamed roles default to empty. */
function validation(overrides: {
  type?: DatasetType;
  roles?: Partial<ValidatedUploadRoleMap>;
  reasons?: Record<string, string>;
  tiffFrames?: string[];
} = {}): ValidationResponse {
  const {
    roles, type = 'video', reasons = {}, tiffFrames,
  } = overrides;
  return {
    ok: true, type, message: '', reasons, roles: { ...emptyRoles, ...roles }, tiffFrames,
  };
}

/** A rejected selection: a blocking message, and no media type at all. */
function rejection(message: string): ValidationResponse {
  return {
    ok: false, message, roles: { ...emptyRoles }, reasons: {},
  };
}

/**
 * @vue/test-utils' `mount()` typings do not resolve a setup-returned instance shape, so the
 * component is mounted through a host that captures the real, fully-typed instance via `ref`.
 */
function mountUpload(
  upload: () => Promise<void> = () => Promise.resolve(),
  uploadGirder = uploadGirderStub(upload),
) {
  let child: InstanceType<typeof Upload> | undefined;
  const Host = defineComponent({
    setup: () => () => h(Upload, {
      location: { _id: 'folder-id', _modelType: 'folder' },
      ref: (instance) => {
        if (instance && !(instance instanceof Element)) {
          child = instance as InstanceType<typeof Upload>;
        }
      },
    }),
  });
  const wrapper = mount(Host, {
    global: {
      stubs: {
        ImportButton: Stub,
        ImportMultiCamDialog: Stub,
        ImportMultiCamBatchDialog: Stub,
        UploadGirder: uploadGirder,
        'v-dialog': true,
        'v-tooltip': true,
      },
    },
  });
  if (!child) {
    throw new Error('Upload did not mount');
  }
  return { wrapper, vm: child };
}

function pick(files: File[]) {
  const fileList = files;
  vi.mocked(openFromDisk).mockResolvedValue({
    canceled: false,
    filePaths: fileList.map((f) => f.name),
    fileList,
  });
}

describe('Upload pending rows', () => {
  beforeEach(() => {
    vi.mocked(openFromDisk).mockReset();
    vi.mocked(validateUploadGroup).mockReset();
    prompt.mockReset();
  });

  it('derives fan-out from the server media role, not the client slot guess', async () => {
    // camera.npz cannot be classified, so it stays in the media slot; only the server knows
    // it is not media. Counting the slot instead would fan one video out into subfolders.
    pick([file('dive.mp4'), file('camera.npz')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({
        roles: { media: ['dive.mp4'], ignored: ['camera.npz'] },
        reasons: { 'camera.npz': 'Unsupported side file' },
      }),
    } as never);

    const { vm } = mountUpload();
    await vm.openImport('video');

    const [row] = vm.pendingUploads;
    expect(row.createSubFolders).toBe(false);
    expect(row.name).toBe('dive.mp4');
    expect(row.uploadFiles.map((f: File) => f.name)).toEqual(['dive.mp4']);
    expect(row.ignored).toEqual([{ name: 'camera.npz', reason: 'Unsupported side file' }]);
  });

  it('reports, rather than drops, a metadata attachment on a multi-video upload', async () => {
    pick([file('a.mp4'), file('b.mp4'), file('frame-metadata.csv')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ roles: { media: ['a.mp4', 'b.mp4'] } }),
    } as never);

    const { wrapper, vm } = mountUpload();
    await vm.openImport('video');
    await nextTick();

    const [row] = vm.pendingUploads;
    expect(row.createSubFolders).toBe(true);
    expect(row.ignored).toEqual([{
      name: 'frame-metadata.csv',
      reason: 'Frame metadata is not supported when multiple videos are uploaded',
    }]);
    // The notice renders on a fan-out row, which has no slot editor to hide behind.
    expect(wrapper.text()).toContain('Ignored (not uploaded):');
    expect(wrapper.text()).toContain('frame-metadata.csv');
  });

  it('creates a row in an error state when validation rejects the selection', async () => {
    pick([file('img001.png'), file('tracks.csv')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: rejection('Can only upload a single CSV Annotation per import'),
    } as never);

    const { wrapper, vm } = mountUpload();
    await vm.openImport('image-sequence');
    await nextTick();

    expect(vm.pendingUploads).toHaveLength(1);
    const [row] = vm.pendingUploads;
    expect(row.error).toBe('Can only upload a single CSV Annotation per import');
    expect(row.uploadFiles).toEqual([]);
    // The slot editor stays usable so the user can correct the selection in place.
    expect(row.createSubFolders).toBe(false);
    expect(row.mediaList.map((f: File) => f.name)).toEqual(['img001.png']);
    expect(wrapper.text()).toContain('Can only upload a single CSV Annotation per import');
  });

  it('leaves the media slot unfiltered while a row is in an error state', async () => {
    // Until the server accepts a selection the row's type is only the menu the user opened.
    // A TIFF folder picked from Import > Image Sequence validates as large-image, but a
    // rejected one keeps the image-sequence guess, whose accept filter excludes TIFF -- so
    // filtering by the guess would refuse the very files the user must re-pick.
    pick([file('a.tif'), file('tracks.csv'), file('nav.csv')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: rejection('Can only upload a single CSV Annotation per import'),
    } as never);

    const { vm } = mountUpload();
    await vm.openImport('image-sequence');
    await nextTick();

    const [row] = vm.pendingUploads;
    expect(vm.mediaSlotAccept(row)).toBeUndefined();
    row.error = null;
    expect(row.type).not.toBe('zip');
    expect(vm.mediaSlotAccept(row)).toEqual(row.type === 'zip' ? undefined : vm.filterFileUpload(row.type));
  });

  it('names a corrected row when Start upload finally validates it', async () => {
    // The row exists only so the slot editor can fix the selection; until it validates the
    // server has named no media, so the row has no folder name to upload into.
    pick([file('a.mp4'), file('img.png')]);
    vi.mocked(validateUploadGroup).mockResolvedValueOnce({
      data: rejection('Do not upload images and videos in the same batch.'),
    } as never);
    const upload = vi.fn().mockResolvedValue(undefined);

    const { vm } = mountUpload(upload);
    await vm.openImport('video');

    const [row] = vm.pendingUploads;
    expect(row.name).toBe('');

    // The user drops the stray image in the slot editor, then starts the upload.
    row.mediaList = [file('a.mp4')];
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ roles: { media: ['a.mp4'] } }),
    } as never);
    await vm.prepAndUpload(upload);

    expect(row.error).toBeNull();
    expect(row.name).toBe('a.mp4');
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('updates type from the server when Start upload validates a corrected error row', async () => {
    // Error rows leave the media slot unfiltered, so the user can replace a mixed
    // video pick with images. The folder must be created as image-sequence, not video.
    pick([file('a.mp4'), file('img.png')]);
    vi.mocked(validateUploadGroup).mockResolvedValueOnce({
      data: rejection('Do not upload images and videos in the same batch.'),
    } as never);
    const upload = vi.fn().mockResolvedValue(undefined);

    const { vm } = mountUpload(upload);
    await vm.openImport('video');

    const [row] = vm.pendingUploads;
    expect(row.type).toBe('video');

    row.mediaList = [file('img.png')];
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({
        type: 'image-sequence',
        roles: { media: ['img.png'] },
      }),
    } as never);
    await vm.prepAndUpload(upload);

    expect(row.error).toBeNull();
    expect(row.type).toBe('image-sequence');
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('lists every ignored file, including two that share a basename', async () => {
    // A selection spanning subfolders repeats basenames, and both copies are dropped, so the
    // notice has to name both — the list is keyed by position for that reason.
    pick([file('dive.mp4'), file('tracks.csv'), file('notes.csv'), file('notes.csv')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ roles: { media: ['dive.mp4'], annotations: ['tracks.csv'] } }),
    } as never);

    const { wrapper, vm } = mountUpload();
    await vm.openImport('video');
    await nextTick();

    const [row] = vm.pendingUploads;
    expect(row.ignored.map((entry: { name: string }) => entry.name)).toEqual(['notes.csv', 'notes.csv']);
    expect(wrapper.text().match(/notes\.csv/g)).toHaveLength(2);
  });

  it('retires the row the child names, not whichever row is last in the queue', async () => {
    vi.mocked(validateUploadGroup).mockImplementation(async (names: string[]) => ({
      data: validation({ roles: { media: names } }),
    }) as never);

    const { wrapper, vm } = mountUpload();
    pick([file('a.mp4')]);
    await vm.openImport('video');
    pick([file('b.mp4')]);
    await vm.openImport('video');

    wrapper.findComponent({ name: 'UploadGirder' }).vm.$emit('remove-upload', vm.pendingUploads[0]);

    expect(vm.pendingUploads.map((row: { name: string }) => row.name)).toEqual(['b.mp4']);
  });

  it('opens image-sequence as a multi-file picker and keeps multi-dot frame names', async () => {
    pick([file('20171027.214830.208.029135.png'), file('meta.json')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({
        type: 'image-sequence',
        roles: {
          media: ['20171027.214830.208.029135.png'],
          datasetConfig: ['meta.json'],
        },
      }),
    } as never);

    const { vm } = mountUpload();
    await vm.openImport('image-sequence');

    expect(openFromDisk).toHaveBeenCalledWith('image-sequence', false);
    const [row] = vm.pendingUploads;
    expect(row.name).toBe('20171027.214830.208.029135.png');
    expect(row.type).toBe('image-sequence');
    expect(row.uploadFiles.map((f: File) => f.name)).toEqual([
      '20171027.214830.208.029135.png',
      'meta.json',
    ]);
  });

  it('names a directory import after the folder, even once a rejected row is corrected', async () => {
    const inFolder = (path: string) => {
      const f = file(path.split('/').pop() as string);
      Object.defineProperty(f, 'webkitRelativePath', { value: path });
      return f;
    };
    pick([inFolder('scene/001.png'), inFolder('scene/002.png'), inFolder('scene/thumbs/001.png')]);
    vi.mocked(validateUploadGroup).mockResolvedValueOnce({ data: rejection('Rejected') } as never);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ type: 'image-sequence', roles: { media: ['001.png', '002.png'] } }),
    } as never);
    const upload = vi.fn().mockResolvedValue(undefined);

    const { vm } = mountUpload(upload);
    await vm.openImport('image-sequence', true);
    expect(openFromDisk).toHaveBeenCalledWith('image-sequence', true);
    await vm.prepAndUpload(upload);

    const [row] = vm.pendingUploads;
    expect(row.name).toBe('scene');
    expect(row.uploadFiles.map((f: File) => f.name)).toEqual(['001.png', '002.png']);
    expect(row.ignored.map((entry: { name: string }) => entry.name)).toEqual(['thumbs/']);
  });

  it('explains a directory with no files of its own instead of adding a row', async () => {
    const nested = file('a.png');
    Object.defineProperty(nested, 'webkitRelativePath', { value: 'scene/left/a.png' });
    pick([nested]);

    const { vm } = mountUpload();
    await vm.openImport('image-sequence', true);

    expect(vm.pendingUploads).toHaveLength(0);
    expect(vm.preUploadErrorMessage).toContain('"scene" has no files directly inside it');
  });

  it('keeps a validated type hierarchy configuration in the upload package', async () => {
    pick([file('dive.mp4'), file('hierarchy.config.json')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({
        roles: {
          media: ['dive.mp4'],
          datasetConfig: ['hierarchy.config.json'],
        },
      }),
    } as never);

    const { vm } = mountUpload();
    await vm.openImport('video');

    const [row] = vm.pendingUploads;
    expect(row.uploadFiles.map((entry: File) => entry.name)).toEqual([
      'dive.mp4',
      'hierarchy.config.json',
    ]);
  });

  it('starts only one upload when Start upload is clicked twice', async () => {
    pick([file('dive.mp4')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ roles: { media: ['dive.mp4'] } }),
    } as never);
    const upload = vi.fn().mockResolvedValue(undefined);

    const { vm } = mountUpload(upload);
    await vm.openImport('video');

    // Both clicks land before the awaited validation round-trip resolves.
    await Promise.all([vm.prepAndUpload(upload), vm.prepAndUpload(upload)]);

    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('schedules server multicam finalize after camera uploads', async () => {
    const uploadCameraDataset = vi.fn().mockResolvedValue({
      folder: { _id: 'camera-folder' },
      jobIds: ['job-1'],
    });
    vi.mocked(createGirderFolder).mockResolvedValue({ data: { _id: 'dataset-folder' } } as never);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ roles: { media: ['left.mp4'] } }),
    } as never);
    vi.mocked(finalizeMulticamDataset).mockResolvedValue({
      data: { _id: 'finalize-job', status: 0 },
    } as never);
    const { vm } = mountUpload(
      () => Promise.resolve(),
      multicamUploadGirderStub(uploadCameraDataset),
    );
    vm.registerSubfolderCameras([{
      cameraName: 'left', sourcePath: 'left-source', files: [file('left.mp4')],
    }]);

    await vm.multiCamImport({
      datasetName: 'multicam',
      defaultDisplay: 'left',
      type: 'video',
      sourceList: {
        left: { sourcePath: 'left-source', trackFile: '', type: 'video' },
      },
    });

    expect(finalizeMulticamDataset).toHaveBeenCalledWith(expect.objectContaining({
      parentFolderId: 'dataset-folder',
      name: 'multicam',
      waitJobIds: ['job-1'],
      cameras: { left: { folderId: 'camera-folder', type: 'video' } },
    }));
  });

  it('sends what it read from each TIFF header, and revalidates when TIFF handling changes', async () => {
    pick([file('a.jpg'), tiffFixture('geotiff.tif', 'geo.tif')]);
    vi.mocked(validateUploadGroup).mockResolvedValueOnce({
      data: {
        ...validation(), ok: false, type: undefined, message: 'geo.tif is georeferenced',
      },
    } as never);

    const { wrapper, vm } = mountUpload();
    await vm.openImport('image-sequence');
    await nextTick();

    expect(validateUploadGroup).toHaveBeenLastCalledWith(['a.jpg', 'geo.tif'], {
      tiffs: { 'geo.tif': { kind: 'tiled', reason: 'georeferenced' } },
      tiffMode: 'auto',
    });
    const [row] = vm.pendingUploads;
    expect(row.error).toBe('geo.tif is georeferenced');
    expect(wrapper.find('[data-testid="upload-tiff-mode"]').exists()).toBe(true);

    vi.mocked(validateUploadGroup).mockResolvedValueOnce({
      data: validation({
        type: 'image-sequence',
        roles: { media: ['a.jpg', 'geo.tif'] },
        tiffFrames: ['geo.tif'],
      }),
    } as never);
    await vm.setTiffMode(row, 'frames');

    expect(vi.mocked(validateUploadGroup).mock.lastCall?.[1]?.tiffMode).toBe('frames');
    expect(row.error).toBeNull();
    expect(row.type).toBe('image-sequence');
    expect(row.tiffFrames).toEqual(['geo.tif']);
    expect(vm.tiffModeHint(row)).toContain('1 TIFF will be converted to PNG frames');
  });

  it('hides TIFF handling and keeps the old request when there are no TIFFs', async () => {
    pick([file('a.jpg'), file('b.png')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ type: 'image-sequence', roles: { media: ['a.jpg', 'b.png'] } }),
    } as never);

    const { wrapper, vm } = mountUpload();
    await vm.openImport('image-sequence');
    await nextTick();

    expect(validateUploadGroup).toHaveBeenLastCalledWith(['a.jpg', 'b.png'], undefined);
    expect(wrapper.find('[data-testid="upload-tiff-mode"]').exists()).toBe(false);
  });

  it('opens TIFFs from the Tiled Image menu in the large-image viewer', async () => {
    pick([tiffFixture('plain_8bit_gray.tif', 'a.tif')]);
    vi.mocked(validateUploadGroup).mockResolvedValue({
      data: validation({ type: 'large-image', roles: { media: ['a.tif'] } }),
    } as never);

    const { vm } = mountUpload();
    await vm.openImport('large-image');

    expect(vi.mocked(validateUploadGroup).mock.lastCall?.[1]?.tiffMode).toBe('tiled');
    expect(vm.pendingUploads[0].type).toBe('large-image');
  });
});
