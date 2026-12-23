import { defineComponent } from 'vue';
import { mount } from 'vue-media-annotator/testing/testUtils';
import { provideApi } from 'dive-common/apispec';
import type { MultiCamImportFolderArgs } from 'dive-common/apispec';
import { useImportMultiCamDialog } from './useImportMultiCamDialog';

/** Mounts the dialog logic for a multi-folder import; `web` mimics the browser picker. */
function mountDialog({ web = true, stereo = true, dataType = 'image-sequence' as 'image-sequence' | 'video' } = {}) {
  const openFromDisk = vi.fn();
  const registered = new Map<string, File[]>();
  const emit = vi.fn();
  let ctx!: ReturnType<typeof useImportMultiCamDialog>;
  const Child = defineComponent({
    setup() {
      ctx = useImportMultiCamDialog({
        stereo,
        dataType,
        importMedia: async (key) => ({
          jsonConfig: { originalImageFiles: (registered.get(key) ?? []).map((f) => f.name) },
          globPattern: '',
          mediaConvertList: [],
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any),
        ...(web ? {
          registerSubfolderCameras: (cameras) => cameras.forEach(
            ({ sourcePath, files }) => registered.set(sourcePath, files),
          ),
        } : {}),
      }, emit);
      return () => null;
    },
  });
  mount(defineComponent({
    components: { Child },
    setup() {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      provideApi({ openFromDisk } as any);
    },
    template: '<Child />',
  }));
  ctx.importType.value = 'multi';
  ctx.clearCameraSet();
  let picks = 0;
  const pick = async (camera: string, root: string, fileName = 'a.png') => {
    picks += 1;
    openFromDisk.mockResolvedValueOnce(web ? {
      canceled: false,
      filePaths: [dataType === 'video' ? root : `${root}/${fileName}`],
      root: dataType === 'video' ? undefined : root,
      fileList: [new File(['x'], fileName)],
      selectionId: `media-selection-${picks}`,
    } : { canceled: false, filePaths: [root] });
    await ctx.open(dataType, camera);
  };
  return {
    ctx, emit, openFromDisk, pick, registered,
  };
}

describe('useImportMultiCamDialog camera sources', () => {
  it('imports each camera from its own folder when the folders share a name', async () => {
    const {
      ctx, emit, pick, registered,
    } = mountDialog();
    await pick('left', 'images', 'left1.png');
    await pick('right', 'images', 'right1.png');

    expect(ctx.folderList.value.left.sourceName).toBe('images');
    ctx.prepForImport();
    const args = emit.mock.calls[0][1] as MultiCamImportFolderArgs;
    const names = (camera: string) => registered.get(args.sourceList[camera].sourcePath)?.map((f) => f.name);
    expect(names('left')).toEqual(['left1.png']);
    expect(names('right')).toEqual(['right1.png']);
  });

  it('keeps real paths as the source on desktop', async () => {
    const { ctx, pick } = mountDialog({ web: false });
    await pick('left', '/data/scene/left');
    await pick('right', '/data/scene/right');

    expect(ctx.folderList.value.left.sourcePath).toBe('/data/scene/left');
    expect(ctx.datasetName.value).toBe('scene');
  });
});

describe('useImportMultiCamDialog per-camera files', () => {
  it('keeps same-named files apart and shows their names', async () => {
    const { ctx, openFromDisk } = mountDialog({ stereo: false });
    ctx.addNewSet('port');
    ctx.addNewSet('starboard');
    const answer = (name: string, selectionId: string) => openFromDisk.mockResolvedValueOnce({
      canceled: false, filePaths: [name], fileList: [new File(['x'], name)], selectionId,
    });
    answer('annotations.csv', 'annotation-selection-1');
    await ctx.openAnnotationFile('port');
    answer('annotations.csv', 'annotation-selection-2');
    await ctx.openAnnotationFile('starboard');
    answer('registration.json', 'transform-selection-3');
    await ctx.openTransformFile('starboard');

    const { port, starboard } = ctx.folderList.value;
    expect(port.trackFile).not.toBe(starboard.trackFile);
    expect(ctx.pickedFileName(port.trackFile)).toBe('annotations.csv');
    expect(ctx.pickedFileName(starboard.trackFile)).toBe('annotations.csv');
    expect(ctx.pickedFileName(starboard.transformFile)).toBe('registration.json');
    // Cleared fields, desktop paths and auto-discovered files are shown as they are.
    expect(ctx.pickedFileName('')).toBe('');
    expect(ctx.pickedFileName('/data/scene/tracks.csv')).toBe('/data/scene/tracks.csv');
  });
});

describe('useImportMultiCamDialog dataset name', () => {
  it('follows a re-picked source while the name is still the suggestion', async () => {
    const { ctx, pick } = mountDialog();
    await pick('left', 'left');
    expect(ctx.datasetName.value).toBe('');
    await pick('right', 'wrong');
    expect(ctx.datasetName.value).toBe('left_wrong');
    await pick('right', 'right');
    expect(ctx.datasetName.value).toBe('left_right');
  });

  it('never replaces a name the user typed', async () => {
    const { ctx, pick } = mountDialog();
    await pick('left', 'left');
    await pick('right', 'right');
    ctx.datasetName.value = 'my dive';
    await pick('right', 'other');
    expect(ctx.datasetName.value).toBe('my dive');
  });

  it('drops extensions from web video names', async () => {
    const { ctx, pick } = mountDialog({ dataType: 'video' });
    await pick('left', 'left.mp4', 'left.mp4');
    await pick('right', 'right.mp4', 'right.mp4');
    expect(ctx.datasetName.value).toBe('left_right');
  });
});

describe('useImportMultiCamDialog default camera', () => {
  it('is always one of the added cameras', () => {
    const { ctx } = mountDialog({ stereo: false });
    ctx.addNewSet('port');
    ctx.addNewSet('starboard');
    expect(['port', 'starboard']).toContain(ctx.defaultDisplay.value);
  });

  it('still prefers a center camera added later', () => {
    const { ctx } = mountDialog({ stereo: false });
    ctx.addNewSet('port');
    ctx.addNewSet('center');
    expect(ctx.defaultDisplay.value).toBe('center');
  });

  it('keeps the camera the user chose', () => {
    const { ctx } = mountDialog({ stereo: false });
    ctx.addNewSet('port');
    ctx.addNewSet('starboard');
    const other = ctx.defaultDisplay.value === 'port' ? 'starboard' : 'port';
    ctx.defaultDisplay.value = other;
    ctx.addNewSet('center');
    expect(ctx.defaultDisplay.value).toBe(other);
  });
});
