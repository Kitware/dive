import { defineComponent, h, ref } from 'vue';
import { mount } from 'vue-media-annotator/testing/testUtils';
import { provideAnnotator, dummyState, dummyHandler } from 'vue-media-annotator/provides';
import { provideApi } from 'dive-common/apispec';
import ImportAnnotations from './ImportAnnotations.vue';

const promptMock = vi.fn();
vi.mock('dive-common/vue-utilities/prompt-service', () => ({
  usePrompt: () => ({ prompt: promptMock }),
}));

/**
 * The Import menu's contents are lazy: v-menu does not render them until the
 * menu is opened, so `sets` is first evaluated from outside a render pass.
 * inject() only resolves while a component instance is current -- which,
 * outside setup(), holds solely during render -- so resolving the annotation
 * sets inside the computed threw "Missing provided object for symbol
 * Symbol(annotationSets)" for every such caller. Mounting with the menu closed
 * reproduces that; touching `sets` here must not throw.
 */
function mountImportAnnotations({
  annotationSets = [],
  annotationSet = '',
  fileName,
  cameras = [],
  selectedCamera,
  getLastAnnotationImport,
}: {
  annotationSets?: string[];
  annotationSet?: string;
  /** File the OS picker returns for openUpload(); omit for tests that never open it. */
  fileName?: string;
  /** Camera names of a multicam dataset; empty leaves the single default camera. */
  cameras?: string[];
  selectedCamera?: string;
  /** Platform record of the last import (web); omit for platforms without one. */
  getLastAnnotationImport?: ReturnType<typeof vi.fn>;
} = {}) {
  const state = dummyState();
  state.annotationSets = ref(annotationSets);
  state.annotationSet = ref(annotationSet);
  cameras.forEach((camera) => state.cameraStore.addCamera(camera));
  const activeCamera = ref(selectedCamera ?? 'singleCam');
  if (selectedCamera !== undefined) {
    state.selectedCamera = activeCamera;
  }

  const importAnnotationFile = vi.fn(async () => true);
  const openFromDisk = vi.fn(async () => ({
    canceled: fileName === undefined,
    filePaths: fileName === undefined ? [] : [fileName],
    fileList: fileName === undefined ? [] : [new File(['a'], fileName)],
  }));

  let child: InstanceType<typeof ImportAnnotations> | undefined;

  const Parent = defineComponent({
    setup() {
      provideApi({
        openFromDisk,
        importAnnotationFile,
        getLastAnnotationImport,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
      provideAnnotator(
        state,
        dummyHandler(() => {}),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {} as any,
      );
      return () => h(ImportAnnotations, {
        datasetId: cameras.length ? `dataset-1/${cameras[0]}` : 'dataset-1',
        ref: (instance) => {
          if (instance && !(instance instanceof Element)) {
            child = instance as InstanceType<typeof ImportAnnotations>;
          }
        },
      });
    },
  });

  mount(Parent, {
    global: {
      stubs: {
        'v-menu': true,
        'v-tooltip': true,
        'v-card': true,
        'v-btn': true,
        'v-icon': true,
        'v-snackbar': true,
      },
      mocks: { $vuetify: { breakpoint: { mdAndDown: false } } },
    },
  });
  if (!child) {
    throw new Error('ImportAnnotations did not mount');
  }
  return {
    vm: child, state, importAnnotationFile, activeCamera,
  };
}

describe('ImportAnnotations annotation sets', () => {
  it('exposes sets without requiring a render pass', () => {
    const { vm } = mountImportAnnotations({ annotationSets: ['setA', 'setB'] });
    // Reading from outside render is what regressed: it must not throw.
    expect(() => vm.sets).not.toThrow();
    expect(vm.sets).toEqual(['setA', 'setB', 'default']);
  });

  it('always offers the default set when none are defined', () => {
    const { vm } = mountImportAnnotations();
    expect(vm.sets).toEqual(['default']);
  });

  it('does not mutate the provided annotation sets', () => {
    const provided = ['only'];
    const { vm } = mountImportAnnotations({ annotationSets: provided });
    expect(vm.sets).toEqual(['only', 'default']);
    expect(provided).toEqual(['only']);
  });

  it('seeds currentSet from the provided annotation set, falling back to default', () => {
    expect(mountImportAnnotations().vm.currentSet).toBe('default');
    expect(mountImportAnnotations({ annotationSets: ['a'], annotationSet: 'a' }).vm.currentSet)
      .toBe('a');
  });

  it('does not alias the injected annotationSet ref', () => {
    const { vm, state } = mountImportAnnotations({ annotationSets: ['a'], annotationSet: 'a' });
    vm.currentSet = 'other';
    expect(state.annotationSet.value).toBe('a');
  });
});

/**
 * A reserved-name frame metadata attachment picked in the annotations dialog is not
 * annotations. The reject has to happen before the import call: web's importAnnotationFile
 * uploads the file and postprocesses afterwards, so anything later would leave it already in
 * the dataset folder.
 */
describe('ImportAnnotations frame metadata reject', () => {
  beforeEach(() => {
    promptMock.mockClear();
  });

  // Every reserved basename, including the JSON pair: those are never readable as frame metadata
  // but are still claimed by the name, so importing one as annotations is the same mistake.
  it.each([
    'frame-metadata.csv',
    'frame-metadata.json',
    'frame-metadata.txt',
    'frame_metadata.csv',
    'frame_metadata.json',
    'frame_metadata.txt',
    'FRAME-METADATA.CSV',
  ])('never imports %s as annotations', async (fileName) => {
    const { vm, importAnnotationFile } = mountImportAnnotations({ fileName });

    await vm.openUpload();

    expect(importAnnotationFile).not.toHaveBeenCalled();
    expect(promptMock).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Not an Annotation File',
    }));
  });

  it('names a remedy that exists on this platform', async () => {
    const { vm } = mountImportAnnotations({ fileName: 'frame-metadata.csv' });

    await vm.openUpload();

    const { text } = promptMock.mock.calls[0][0];
    // The creation-time picker is the one surface that accepts an attachment.
    expect(text.join(' ')).toContain('"Metadata File (Optional)"');
    // Arbitrary names work through that path, so renaming is the wrong advice.
    expect(text.join(' ')).not.toContain('rename');
  });

  it('still imports a normally named annotation file', async () => {
    const { vm, importAnnotationFile } = mountImportAnnotations({ fileName: 'tracks.csv' });

    await vm.openUpload();

    expect(importAnnotationFile).toHaveBeenCalled();
    expect(promptMock).not.toHaveBeenCalled();
  });
});

/**
 * Testers could not tell which file a dataset's annotations came from, or which camera of a
 * stereo pair an import had gone to: nothing was shown once the menu closed.
 */
describe('ImportAnnotations import target and provenance', () => {
  beforeEach(() => {
    promptMock.mockClear();
  });

  it('reports the imported file and remembers it for the menu', async () => {
    const { vm } = mountImportAnnotations({ fileName: '/data/tracks.csv' });

    await vm.openUpload();

    expect(vm.importNoticeOpen).toBe(true);
    expect(vm.importNotice).toBe('Imported tracks.csv.');
    expect(vm.lastImport).toMatchObject({ fileName: 'tracks.csv' });
  });

  it('imports into the selected camera only and says so', async () => {
    const { vm, importAnnotationFile } = mountImportAnnotations({
      fileName: 'left.csv',
      cameras: ['left', 'right'],
      selectedCamera: 'right',
    });

    await vm.openUpload();

    // The file name plays no part: the active camera is the target.
    expect(importAnnotationFile).toHaveBeenCalledWith(
      'dataset-1/right',
      'left.csv',
      expect.anything(),
      false,
      '',
      undefined,
    );
    expect(vm.importNotice).toBe(
      'Imported left.csv into camera "right". Annotations on other cameras were not changed.',
    );
  });

  it('keeps the original import target when the active camera changes during file selection', async () => {
    const { vm, activeCamera, importAnnotationFile } = mountImportAnnotations({
      fileName: 'left.csv', cameras: ['left', 'right'], selectedCamera: 'left',
    });
    const pending = vm.openUpload();
    activeCamera.value = 'right';
    await pending;
    expect(importAnnotationFile.mock.calls[0]).toEqual([
      'dataset-1/left', 'left.csv', expect.anything(), false, '', undefined,
    ]);
    expect(vm.importNotice).toContain('into camera "left"');
    expect(vm.lastImport).toBeNull();
  });

  it('keeps each camera\'s last import apart', async () => {
    const { vm, activeCamera } = mountImportAnnotations({
      fileName: 'left.csv',
      cameras: ['left', 'right'],
      selectedCamera: 'left',
    });

    await vm.openUpload();
    expect(vm.lastImport).toMatchObject({ fileName: 'left.csv' });

    activeCamera.value = 'right';
    expect(vm.lastImport).toBeNull();
  });

  it('shows the platform record of the last import when the menu opens', async () => {
    const getLastAnnotationImport = vi.fn(async () => ({
      fileName: 'earlier.csv',
      created: '2026-11-13T16:20:15Z',
      changedSince: true,
    }));
    const { vm } = mountImportAnnotations({
      cameras: ['left', 'right'],
      selectedCamera: 'left',
      getLastAnnotationImport,
    });

    vm.menuOpen = true;
    await vi.waitFor(() => expect(vm.lastImport).not.toBeNull());

    expect(getLastAnnotationImport).toHaveBeenCalledWith('dataset-1/left', undefined);
    expect(vm.lastImport).toMatchObject({ fileName: 'earlier.csv', changedSince: true });
  });

  it('does not fail the menu when the record cannot be read', async () => {
    const getLastAnnotationImport = vi.fn(async () => { throw new Error('offline'); });
    const { vm } = mountImportAnnotations({ getLastAnnotationImport });

    vm.menuOpen = true;
    await vi.waitFor(() => expect(getLastAnnotationImport).toHaveBeenCalled());

    expect(vm.lastImport).toBeNull();
  });
});
