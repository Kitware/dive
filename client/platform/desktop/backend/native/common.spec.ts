import mockfs from 'mock-fs';
import npath from 'path';
import fs from 'fs-extra';
import { Console } from 'console';

import {
  AnnotationsCurrentVersion, DesktopJob,
  DesktopJobUpdate, JobType, JsonConfig, ProjectsFolderName, RunTraining, Settings,
} from 'platform/desktop/constants';
import { makeEmptyAnnotationFile } from 'platform/desktop/backend/serializers/dive';

import { CameraObservations, MultiTrackRecord } from 'dive-common/apispec';
import { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import { getResponseError } from 'vue-media-annotator/utils';
import * as common from './common';
import { createWorkingDirectory, buildTrainingExitManifest } from './utils';
import beginMultiCamImport from './multiCamImport';

/**
 * mock-fs doesn't emulate opendir, which fs-extra's copy walks directories with. Serve it from
 * readdir, which mock-fs does emulate. fs-extra binds fs methods on load, so patch them first.
 */
vi.hoisted(() => {
  const nodeFs = process.getBuiltinModule('fs');
  nodeFs.opendir = ((path: string, callback: (err: Error | null, dir?: unknown) => void) => {
    nodeFs.readdir(path, { withFileTypes: true }, (err, entries) => {
      callback(err, entries && { async* [Symbol.asyncIterator]() { yield* entries; } });
    });
  }) as unknown as typeof nodeFs.opendir;
});

vi.mock('fs-extra', async () => {
  const actual = await vi.importActual<typeof import('fs-extra') & { default: typeof import('fs-extra') }>('fs-extra');
  const fsNode = await import('node:fs');
  const existsByStat = (targetPath: Parameters<typeof fsNode.statSync>[0]) => {
    try {
      fsNode.statSync(targetPath);
      return true;
    } catch {
      return false;
    }
  };

  const patchedDefault = {
    ...actual.default,
    existsSync: existsByStat,
    pathExistsSync: existsByStat,
  };

  return {
    ...actual,
    default: patchedDefault,
    existsSync: existsByStat,
    pathExistsSync: existsByStat,
  };
});

const pipelines = {
  'classify_detections_svm.pipe': '',
  'common_generic_detector_with_filter.pipe': '',
  'common_image_stabilizer.pipe': '',
  'common_short_term_tracker.pipe': '',
  'common_stabilized_iou_tracker.pipe': '',
  'database_apply_svm_models.pipe': '',
  'detector_default.pipe': '',
  'detector_extract_chips.pipe': '',
  'detector_generic.pipe': '',
  'detector_local.pipe': '',
  'detector_local_left.pipe': '',
  'detector_simple_hough.pipe': '',
  'detector_svm_models.pipe': '',
  'display_annotations.pipe': '',
  'draw_detections_on_images.pipe': '',
  'extract_chips_from_detections.pipe': '',
  'filter_debayer_and_enhance.pipe': '',
  'filter_enhance.pipe': '',
  'filter_extract_left.pipe': '',
  'filter_split_and_debayer.pipe': '',
  'full_frame_classifier_local.pipe': '',
  'full_frame_classifier_svm.pipe': '',
  'utility_empty_frame_lbls_1fr.pipe': '',
  'utility_empty_frame_lbls_10fr.pipe': '',
  'utility_empty_frame_lbls_100fr.pipe': '',
  'utility_empty_frame_lbls_1000fr.pipe': '',
  'index_default.pipe': '',
  'index_default.svm.pipe': '',
  'index_default.trk.pipe': '',
  'index_existing.pipe': '',
  'smqtk_query.pipe': '',
  'smqtk_train_itq.json': '',
  'sql_init_table.sql': '',
  'tracker_default.pipe': '',
  'tracker_default.sfd.pipe': '',
  'tracker_generic.pipe': '',
  'tracker_local.pipe': '',
  'tracker_short_term.pipe': '',
  'tracker_stabilized_iou.pipe': '',
  'tracker_svm_models.pipe': '',
  'train_color_freq_aug.pipe': '',
  'train_hue_shifting_only_aug.pipe': '',
  'train_intensity_color_freq_motion_aug.pipe': '',
  'train_intensity_hue_motion_aug.pipe': '',
  'train_mmdet_cascade.habcam.conf': '',
  'train_mmdet_cascade.viame_csv.conf': '',
  'train_mmdet_cascade_icm.viame_csv.conf': '',
  'train_mmdet_cascade_ihm.viame_csv.conf': '',
  'train_motion_and_color_freq_aug.pipe': '',
  'train_motion_aug.pipe': '',
  'train_netharn_cascade.habcam.conf': '',
  'train_netharn_cascade.viame_csv.conf': '',
};

const settings: Settings = {
  version: 1,
  dataPath: '/home/user/viamedata',
  viamePath: '/opt/viame',
  readonlyMode: false,
  nativeVideoPlayback: false,
  overrides: {},
};
const urlMapper = (a: string) => `http://localhost:8888/api/media?path=${a}`;
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const updater = (update: DesktopJobUpdate) => undefined;

vi.mock('./mediaJobs', () => ({
  checkMedia: vi.fn((file: string) => Promise.resolve({
    websafe: file.includes('mp4'),
    originalFpsString: '30/1',
    originalFps: 30,
    videoDimensions: { width: 1920, height: 1080 },
  })),
  convertMedia: vi.fn(() => ({
    key: 'jobKey',
    title: 'title',
    command: 'command',
    args: {},
    jobType: 'conversion',
    datasetIds: ['datasetId'],
    pid: 1234,
    workingDir: 'workingdir',
    exitCode: null,
    startTime: new Date(),
  } as DesktopJob)),
}));
// https://github.com/tschaub/mock-fs/issues/234
const console = new Console(process.stdout, process.stderr);

const emptyCsvString = '# comment line\n# metadata,fps: 32,"whatever"\n#comment line';

const scoringTrackFixture = {
  version: AnnotationsCurrentVersion,
  groups: {},
  tracks: {
    1: {
      id: 1,
      begin: 0,
      end: 0,
      attributes: {},
      confidencePairs: [['shark', 0.9]],
      features: [{ frame: 0, bounds: [0, 0, 1, 1] }],
    },
  },
};

/** A current-schema track file holding one single-frame track. */
function trackFileFixture(id: number, frame: number) {
  return JSON.stringify({
    version: AnnotationsCurrentVersion,
    groups: {},
    tracks: {
      [id]: {
        id,
        begin: frame,
        end: frame,
        attributes: {},
        confidencePairs: [['fish', 1]],
        features: [{ frame, bounds: [0, 0, 1, 1] }],
      },
    },
  });
}

const scoringResultFixture = {
  version: 1,
  id: 'ignored-on-load',
  datasetId: 'projectidScoring',
  created: '2026-01-02T03:04:05.000Z',
  title: 'current vs old',
  pairs: [{
    computed: { datasetId: 'projectidScoring' },
    truth: { datasetId: 'projectidScoring', file: '/home/user/viamedata/DIVE_Projects/projectidScoring/auxiliary/result_old.json' },
  }],
  params: {
    iouThreshold: 0.5,
    confidenceThreshold: 0,
    matchMode: 'box',
    perClass: true,
    topClass: false,
    auxConfidence: false,
    tracking: true,
    keypointThreshold: 0.1,
    sweep: false,
    sweepInterval: 50,
    filterEstimator: 'min',
  },
  metrics: { precision: 0.5, recall: 1, per_class: { shark: { precision: 0.5 } } },
};

/** Written before results recorded their storage dataset, and scoring two sequences. */
const legacyScoringResultFixture = {
  version: 1,
  id: 'ignored-on-load',
  created: '2025-12-31T00:00:00.000Z',
  title: 'two sequences',
  pairs: [
    { computed: { datasetId: 'projectidScoring2' }, truth: { datasetId: 'projectidScoring' } },
    { computed: { datasetId: 'projectidScoring' }, truth: { datasetId: 'projectidScoring2' } },
  ],
  params: scoringResultFixture.params,
  metrics: { precision: 0.25 },
};

function cocoWithRle(trackId: number, categoryName = 'fish') {
  return JSON.stringify({
    images: [{ id: 1, file_name: 'frame_000001.jpg', frame_index: 0 }],
    annotations: [{
      id: trackId,
      image_id: 1,
      category_id: 5,
      bbox: [10, 20, 30, 40],
      track_id: trackId,
      iscrowd: 1,
      segmentation: { size: [100, 100], counts: 'abc' },
    }],
    categories: [{ id: 5, name: categoryName }],
  });
}

function cocoWithHierarchy(trackId: number, child: string, parent: string) {
  return {
    images: [{ id: 1, file_name: 'frame_000001.jpg', frame_index: 0 }],
    annotations: [{
      id: trackId,
      image_id: 1,
      category_id: 2,
      bbox: [10, 20, 30, 40],
      track_id: trackId,
    }],
    categories: [
      { id: 1, name: parent },
      { id: 2, name: child, supercategory: parent },
    ],
  };
}

// Below sets up data in the mockfs
type testPairs = [string[], MultiTrackRecord, Record<string, Attribute>];
/* Viame.spec.json is an array in the format [CSV row Array, MultiTrackRecord, Attributes Object][]
   This is restructured to be images and annotations files within a folder for the mockfs system
   test[index] (folder):
      -1.png
      -2.png
      -3.png
      -annotations.csv
  This is then used to run a complete load of a folder and then compare
  with the results located in the MultiTrackRecord and Attributes for the corresponding index
*/
const testData: testPairs[] = fs.readJSONSync('../testutils/viame.spec.json');
const images: Record<string, string> = {};
//Create a list of numbers 0-9
const imageList = Array.from(Array(10).keys());
imageList.shift(); //remove 0 to line up with source data images list
// eslint-disable-next-line no-return-assign
imageList.forEach((item) => images[`${item}.png`] = ''); // 1.png, 2.png,...
//Create a mockfs file struction of a list of images and a root annotations.csv file
const fileSystemData: Record<string, Record<string, string>> = { };
testData.forEach((triplet, index) => {
  fileSystemData[`test${index}`] = {
    ...images, //list of images [1-9].png
    'annotations.csv': triplet[0].join('\n'), //join csv string[] into a string for mockfs
  };
});

beforeEach(() => {
  mockfs({
    '/opt/viame': {
      configs: {
        pipelines: {
          models: {},
          templates: {},
          ...pipelines,
        },
      },
    },
    '/home/user/testPairs': { ...fileSystemData },
    '/home/user/output': {},
    '/home/user/transformDiscovery': {
      exactName: {
        'aaa-stamped.json': JSON.stringify({ type: 'dive-camera-registration', version: 2, pairs: [] }),
        'calibration.json': JSON.stringify({ type: 'dive-camera-registration', version: 2, pairs: [] }),
      },
      otherName: {
        'a-rig-calibration.json': JSON.stringify({ calibrations: {} }),
        'broken.json': '{not json',
        'z-transforms.json': JSON.stringify({ type: 'dive-camera-registration', version: 2, pairs: [] }),
      },
      perCamera: {
        'uv_to_eo_registration.json': JSON.stringify({ type: 'dive-camera-registration', version: 2, pairs: [] }),
        'ir_to_eo_registration.json': JSON.stringify({ type: 'dive-camera-registration', version: 2, pairs: [] }),
        'stray.json': JSON.stringify({ some: 'thing' }),
      },
      untypedPerCamera: {
        'uv_to_eo_registration.json': JSON.stringify({ version: 2, pairs: [] }),
        'no_pairs_registration.json': JSON.stringify({ version: 2 }),
        'untyped-other-name.json': JSON.stringify({ version: 2, pairs: [] }),
      },
      none: {
        'rig.json': JSON.stringify({ some: 'thing' }),
        'notes.txt': 'not json',
      },
    },
    '/home/user/data': {
      annotationImport: {
        'viame.csv': emptyCsvString,
        'foreign.meta.json': '{ "confidenceFilters": {"default": 0.8}, "type": "invalidtype" }',
        'foreign.meta.withExtras.json': JSON.stringify({
          confidenceFilters: { default: 0.8 },
          customTypeStyling: { fish: { color: 'green' } },
          imageEnhancements: { brightness: 1.1 },
          cameraHomographies: {
            'left::right': {
              AtoB: [[9, 0, 0], [0, 9, 0], [0, 0, 1]],
              BtoA: [[9, 0, 0], [0, 9, 0], [0, 0, 1]],
            },
          },
          cameraCorrespondences: { 'left::right': [{ id: 9, a: [9, 9], b: [8, 8] }] },
          cameraTransformTypes: { 'left::right': 'affine' },
          cameraRegistrationSource: { model: 'from-import' },
        }),
        'dataset-info.config.json': JSON.stringify({
          datasetInfo: {
            year: '2025',
            gfishsite_id: '2024TXN012',
          },
        }),
        // This file will be migrated
        'dive.json': '{ "0": { "trackId": 0 } }', // fake track file
      },
      imageSuccess: {
        'foo.png': '',
        'bar.png': '',
        notanimage: '',
        'notanimage.txt': '',
      },
      imageLists: {
        success: {
        // bad sort order
          'image_list.txt': 'image3.png\r\n/home/user/data/imageLists/success/image2.png\n\n\nimage4.png\n../success/image1.png',
          'image1.png': '',
          'image3.png': '',
          'image2.png': '',
          'image4.png': '',
        },
        successGlob: {
          'image_list.txt': './2018-image2.png\n./nested/2018-image1.png\n./2019-image0.png',
          '2018-image2.png': '',
          '2019-image0.png': '',
          nested: {
            '2018-image1.png': '',
          },
        },
        failEmptyRelative: {
          'image_list.txt': '\nimage1.png\nimage2.png',
        },
        failEmptyAbsolute: {
          'name-not-important.txt': 'image1.png\n/bad/path/image2.png',
          'image1.png': '',
          'image2.png': '',
        },
        failEmptyList: {
          'image_list.txt': '\n\n\r\n',
        },
        failInvalidImageMIME: {
          'image_list.txt': '\nimage1.png\nimage2.txt',
          'image1.png': '',
          'image2.txt': '',
        },
      },
      metaAttributesID: {
        'foo.png': '',
        'bar.png': '',
        notanimage: '',
        'notanimage.txt': '',
      },
      imageSuccessWithAnnotations: {
        'foo.png': '',
        'bar.png': '',
        'file1.csv': emptyCsvString,
      },
      videoSuccess: {
        'video1.avi': '',
        'video1.mp4': '',
        'otherfile.txt': '',
        nomime: '',
      },
      metaJsonIncluded: {
        'video1.avi': '',
        'video1.mp4': '',
        'meta.json': '{ "confidenceFilters": {"default": 0.8}, "customTypeStyling": {"other": { "color": "blue"}}, "attributes": {"track_NewTrackAttribute":{"belongs":"track","datatype":"text","values":[],"name":"NewTrackAttribute","key":"track_NewTrackAttribute"}}}',
        nomime: '',
      },
      annotationEmptySuccess: {
        'video1.mp4': '',
        'result_foo.json': '',
      },
      multiCSV: {
        'video1.mp4': '',
        'file1.csv': '',
        'file2.csv': '',
      },
      frameMetadataSource: {
        'image_0001.jpg': '',
        'image_0002.jpg': '',
        'image_0003.jpg': '',
        'frame-metadata.txt': [
          'filename,depth,temperature',
          'image_0001.jpg,192.80,4.0',
          'image_0002.jpg,193.10,4.1',
          'image_0003.jpg,193.40,4.2',
          '',
        ].join('\n'),
      },
      videoMetadataSource: {
        'movie.mp4': '',
        'frame_metadata.csv': 'frame,depth\n0,10\n2,30\n',
      },
      multicamVideoMetadata: {
        'frame_metadata.csv': 'frame,depth\n0,shared\n2,long-camera\n',
        left: {
          'left.mp4': '',
        },
        right: {
          'right.mp4': '',
        },
      },
      // Two reserved-name attachments in one folder: read-time discovery reports the
      // ambiguity instead of choosing one or merging them.
      frameMetadataAmbiguous: {
        'image_0001.jpg': '',
        'frame-metadata.txt': 'filename,depth\nimage_0001.jpg,10\n',
        'frame_metadata.csv': 'filename,depth\nimage_0001.jpg,99\n',
      },
      // An exported dataset folder: the attachment travels under metadata/ and meta.json
      // carries only the exporting server's item id, which import must ignore.
      archiveDataset: {
        'image_0001.jpg': '',
        'meta.json': JSON.stringify({ metadataFileItemId: '64b8f0c2e1d3a40001abcdef' }),
        metadata: {
          'flight_log.csv': 'filename,altitude\nimage_0001.jpg,120\n',
        },
      },
      // An ordinary media folder that keeps its own metadata/ subdirectory. It is not an export
      // archive -- no meta.json -- so the archive contract must not be applied to its contents.
      metadataSubdirectory: {
        'image_0001.jpg': '',
        metadata: {
          'exif.xml': '<exif/>',
          'notes.xml': '<notes/>',
        },
      },
      // An attachment the user picks in the dialog, named nothing like a reserved sidecar.
      explicitMetadata: {
        'flight_log.json': '{"rows": []}',
      },
      // Keyword multicam import: originalBasePath holds the image-list FILE, not a directory.
      multicamImageList: {
        'image_list.txt': 'img_l1.jpg\nimg_r1.jpg\n',
        'img_l1.jpg': '',
        'img_r1.jpg': '',
        'frame_metadata.csv': 'filename,depth\nimg_l1.jpg,10\n',
      },
      // Multicam with an explicit shared attachment and a camera-local reserved-name one.
      multicamExplicitShared: {
        left: { 'img_l1.jpg': '' },
        right: {
          'img_r1.jpg': '',
          'frame_metadata.csv': 'filename,depth\nimg_r1.jpg,300\n',
        },
      },
      frameMetadataDoubleExt: {
        'photo.jpg.png': '',
        'frame_metadata.csv': [
          'filename,depth',
          'photo.jpg.png,10',
          '',
        ].join('\n'),
      },
      frameMetadataNoSource: {
        'image_0001.jpg': '',
        'notes.txt': 'note,value\nhello,world\n',
      },
      // Duplicate image basename across subfolders: the read path keys last-wins instead of
      // throwing like the import-path validator.
      frameMetadataDupSource: {
        'frame_metadata.csv': [
          'filename,depth',
          'image_0001.jpg,10',
          'image_0002.jpg,20',
          '',
        ].join('\n'),
      },
      // Multicam whose root (originalBasePath) is also the 'left' camera's media dir; the shared
      // sidecar must be listed once for 'left' and 'right' names other images so it joins nothing.
      multicamRootDedup: {
        'frame_metadata.csv': [
          'filename,depth',
          'img_l1.jpg,100',
          'img_l2.jpg,200',
          '',
        ].join('\n'),
        right: {
          'img_r1.jpg': '',
        },
      },
      // Multicam whose parent root holds one wide sidecar naming both cameras' images; each
      // camera's media lives in its own subfolder, so the shared root file binds both cameras.
      multicamSharedRoot: {
        'frame_metadata.csv': [
          'filename,depth',
          'img_l1.jpg,100',
          'img_l2.jpg,110',
          'img_r1.jpg,300',
          'img_r2.jpg,310',
          '',
        ].join('\n'),
        left: {
          'img_l1.jpg': '',
          'img_l2.jpg': '',
        },
        right: {
          'img_r1.jpg': '',
          'img_r2.jpg': '',
        },
      },
      // Import-gate fixtures.
      fmGateMixed: {
        'image_0001.jpg': '',
        // Sorts first but is declared frame metadata: skipped as a track-file candidate, left on disk.
        'frame_metadata.csv': 'filename,depth\nimage_0001.jpg,10\n',
        'zzz_annotations.csv': '# comment line\n# metadata,fps: 32,"whatever"\n#comment line',
      },
      fmGateFrameMetadataOnly: {
        'image_0001.jpg': '',
        'frame_metadata.csv': 'filename,depth\nimage_0001.jpg,10\n',
      },
      fmGateMultipleMetadata: {
        'image_0001.jpg': '',
        'frame_metadata.csv': 'filename,depth\nimage_0001.jpg,10\n',
        'frame-metadata.json': '{}',
      },
      fmGateExplicit: {
        'frame_metadata.csv': 'filename,depth\nimage_0001.jpg,10\n',
      },
      // A plain CSV (not declared) whose contents fail to parse as VIAME annotations: the error
      // gains the rename hint. The unterminated quote makes csv-parse reject.
      fmGateViameFail: {
        'nav.csv': 'filename,depth\n"unterminated,10\n',
      },
    },
    '/home/user/viamedata': {
      DIVE_Jobs: {
        goodTrainingJob: {
          trained_model: {
            'detector.pipe': '',
            'trained_detector.zip': '',
          },
        },
        badTrainingJob: {
          missingModelFolder: {},
        },
        monitoredTrainingJob: {
          trained_model: {
            'detector.pipe': '',
            'trained_detector.zip': '',
            'train.log': 'TRAIN DONE (exit 0)',
            'monitor.json': '{}',
            'monitor.pid': '1',
            'monitor_status.log': '',
          },
        },
        missingPipeTrainingJob: {
          trained_model: {
            'trained_detector.zip': '',
          },
        },
        detectorAndTrackerTrainingJob: {
          trained_model: {
            'detector.pipe': '',
            'tracker.pipe': '',
            'trained_detector.zip': '',
          },
        },
      },
      DIVE_Jobs_Output: {
        shared: { 'frame.png': 'png' },
        sharedCams: { 'frame.png': 'png' },
        sharedParent: {
          nested: { 'frame.png': 'png' },
        },
      },
      DIVE_Pipelines: {
      /* Empty */
      },
      DIVE_Projects: {
        projectid1: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectid1',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/projectid1data',
            originalImageFiles: [
              'foo_20230615_143022.png',
              'bar.png',
            ],
          } as JsonConfig),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectid1VideoGood: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectid1',
            type: 'video',
            fps: 5,
            originalBasePath: '/home/user/data/videoMetadataSource',
            originalVideoFile: 'whatever.mp4',
            transcodedVideoFile: 'whatever-transcoded.mp4',
          } as JsonConfig),
          'result_whatever.json': JSON.stringify({}),
          'whatever-transcoded.mp4': '',
          auxiliary: {},
        },
        projectidMulticamVideoMetadata: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamVideoMetadata',
            type: 'multi',
            fps: 5,
            originalBasePath: '/home/user/data/multicamVideoMetadata',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'video',
                  originalBasePath: '/home/user/data/multicamVideoMetadata/left',
                  originalVideoFile: 'left.mp4',
                  metadataFile: 'auxiliary/left/local.csv',
                  metadataOriginalName: 'left-local.csv',
                },
                right: {
                  type: 'video',
                  originalBasePath: '/home/user/data/multicamVideoMetadata/right',
                  originalVideoFile: 'right.mp4',
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {
            left: {
              'local.csv': 'frame,depth\n0,local\n',
            },
          },
        },
        projectidMulticamMovedSource: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamMovedSource',
            name: 'movedStereo',
            type: 'multi',
            fps: 5,
            originalBasePath: '',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/movedStereo/left',
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/movedStereo/right',
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
        },
        projectidFrameMetadata: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidFrameMetadata',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataSource',
            originalImageFiles: [
              'image_0001.jpg',
              'image_0002.jpg',
              'image_0003.jpg',
            ],
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidFrameMetadataAmbiguous: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidFrameMetadataAmbiguous',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataAmbiguous',
            originalImageFiles: ['image_0001.jpg'],
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidMulticamImageList: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamImageList',
            type: 'multi',
            fps: 5,
            originalBasePath: '/home/user/data/multicamImageList/image_list.txt',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '',
                  imageListPath: '/home/user/data/multicamImageList/image_list.txt',
                  originalImageFiles: ['/home/user/data/multicamImageList/img_l1.jpg'],
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '',
                  imageListPath: '/home/user/data/multicamImageList/image_list.txt',
                  originalImageFiles: ['/home/user/data/multicamImageList/img_r1.jpg'],
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidMulticamExplicitShared: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamExplicitShared',
            type: 'multi',
            fps: 5,
            originalBasePath: '/home/user/data/multicamExplicitShared',
            metadataFile: 'auxiliary/flight_log.csv',
            metadataOriginalName: 'flight_log.csv',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamExplicitShared/left',
                  originalImageFiles: ['img_l1.jpg'],
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamExplicitShared/right',
                  originalImageFiles: ['img_r1.jpg'],
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {
            'flight_log.csv': 'filename,altitude\nimg_l1.jpg,120\n',
          },
        },
        projectidFrameMetadataNoSource: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidFrameMetadataNoSource',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataNoSource',
            originalImageFiles: [
              'image_0001.jpg',
            ],
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidFrameMetadataDoubleExt: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidFrameMetadataDoubleExt',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataDoubleExt',
            originalImageFiles: [
              'photo.jpg.png',
            ],
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidFrameMetadataDup: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidFrameMetadataDup',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataDupSource',
            // Two files share the basename image_0001.jpg (different subfolders).
            originalImageFiles: [
              'a/image_0001.jpg',
              'b/image_0001.jpg',
              'a/image_0002.jpg',
            ],
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidMetadataAttachment: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMetadataAttachment',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/data/frameMetadataSource',
            originalImageFiles: [
              'image_0001.jpg',
              'image_0002.jpg',
              'image_0003.jpg',
            ],
            metadataFile: '/home/user/viamedata/DIVE_Projects/projectidMetadataAttachment/flight_log.csv',
          }),
          'result_whatever.json': JSON.stringify({}),
          'flight_log.csv': [
            'filename,altitude',
            'image_0001.jpg,120',
            '',
          ].join('\n'),
          auxiliary: {},
        },
        projectidMulticamRootDedup: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamRootDedup',
            type: 'multi',
            fps: 5,
            originalBasePath: '/home/user/data/multicamRootDedup',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamRootDedup',
                  originalImageFiles: ['img_l1.jpg', 'img_l2.jpg'],
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamRootDedup/right',
                  originalImageFiles: ['img_r1.jpg'],
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidMulticamSharedRoot: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'projectidMulticamSharedRoot',
            type: 'multi',
            fps: 5,
            originalBasePath: '/home/user/data/multicamSharedRoot',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamSharedRoot/left',
                  originalImageFiles: ['img_l1.jpg', 'img_l2.jpg'],
                  metadataFile: 'auxiliary/left/local.csv',
                  metadataOriginalName: 'left-local.csv',
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/data/multicamSharedRoot/right',
                  originalImageFiles: ['img_r1.jpg', 'img_r2.jpg'],
                },
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {
            left: {
              'local.csv': [
                'filename,depth',
                'other.jpg,999',
                '',
              ].join('\n'),
            },
          },
        },
        projectid2Bad: {
          'meta.json': '{}',
          // Won't match
          'results_invalid.json': '',
          auxiliary: {},
        },
        projectid3Bad: {},
        projectid4Bad: {
          'meta.json': '{}',
          // Too many results: the newest wins
          'result_1.json': mockfs.file({ content: '', mtime: new Date('2026-01-01T00:00:00Z') }),
          'result_2.json': mockfs.file({ content: '', mtime: new Date('2026-01-02T00:00:00Z') }),
          auxiliary: {},
        },
        projectidTwoResults: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'projectidTwoResults',
            name: 'Two Results',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/tworesults',
            originalImageFiles: ['a.png', 'b.png', 'c.png', 'd.png'],
          } as JsonConfig),
          // Left behind by a save that wrote result_b but never retired result_a.
          'result_a.json': mockfs.file({
            content: trackFileFixture(1, 1),
            mtime: new Date('2026-01-01T00:00:00Z'),
          }),
          'result_b.json': mockfs.file({
            content: trackFileFixture(2, 2),
            mtime: new Date('2026-01-02T00:00:00Z'),
          }),
          auxiliary: {
            // An older retired copy that happens to share result_a's name.
            'result_a.json': 'old retired copy',
          },
        },
        projectidMultiRevisions: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'projectidMultiRevisions',
            name: 'Multi Revisions',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/multirev',
            originalImageFiles: ['a.png', 'b.png'],
          } as JsonConfig),
          'result_parent.json': mockfs.file({
            content: JSON.stringify({ version: 2, tracks: {}, groups: {} }),
            mtime: new Date('2025-12-31T00:00:00Z'),
          }),
          left: {
            'dataset.json': JSON.stringify({
              version: 1,
              id: 'left',
              name: 'left',
              type: 'image-sequence',
              fps: 5,
              originalBasePath: '/home/user/media/multirev',
              originalImageFiles: ['a.png'],
            } as JsonConfig),
            'result_new.json': mockfs.file({
              content: trackFileFixture(2, 2),
              mtime: new Date('2026-01-03T00:00:00Z'),
            }),
            auxiliary: {
              'result_old.json': mockfs.file({
                content: trackFileFixture(1, 1),
                mtime: new Date('2026-01-01T00:00:00Z'),
              }),
            },
          },
          right: {
            'dataset.json': JSON.stringify({
              version: 1,
              id: 'right',
              name: 'right',
              type: 'image-sequence',
              fps: 5,
              originalBasePath: '/home/user/media/multirev',
              originalImageFiles: ['a.png'],
            } as JsonConfig),
            'result_only.json': mockfs.file({
              content: trackFileFixture(5, 1),
              mtime: new Date('2026-01-02T00:00:00Z'),
            }),
          },
        },
        projectidEmptyResult: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'projectidEmptyResult',
            name: 'Empty Result',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/emptyresult',
            originalImageFiles: ['a.png'],
          } as JsonConfig),
          // What a write that ran out of disk space leaves behind.
          'result_truncated.json': '',
          auxiliary: {
            'result_previous.json': trackFileFixture(1, 0),
          },
        },
        projectid5Bad: {
        // Missing Track JSON File
          'meta.json': '{}',
          auxiliary: {},
        },
        projectid6Delete: {
          'meta.json': '{}',
          'result_1.json': '',
          'result_2.json': '',
          auxiliary: {},
        },
        sharedOutputSingle: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputSingle',
            name: 'Shared Single',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/shared',
            originalImageFiles: ['frame.png'],
          } as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        sharedOutputMulti: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputMulti',
            name: 'Shared Multi',
            type: 'multi',
            fps: 5,
            originalBasePath: '',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/shared',
                  originalImageFiles: ['frame.png'],
                },
              },
            },
          } as unknown as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        sharedOutputMultiA: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputMultiA',
            name: 'Shared Multi A',
            type: 'multi',
            fps: 5,
            originalBasePath: '',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/sharedCams',
                  originalImageFiles: ['frame.png'],
                },
              },
            },
          } as unknown as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        sharedOutputMultiB: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputMultiB',
            name: 'Shared Multi B',
            type: 'multi',
            fps: 5,
            originalBasePath: '',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/sharedCams',
                  originalImageFiles: ['frame.png'],
                },
              },
            },
          } as unknown as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        sharedOutputNested: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputNested',
            name: 'Shared Nested',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/sharedParent/nested',
            originalImageFiles: ['frame.png'],
          } as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        sharedOutputParent: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'sharedOutputParent',
            name: 'Shared Parent',
            type: 'multi',
            fps: 5,
            originalBasePath: '',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Jobs_Output/sharedParent',
                  originalImageFiles: ['nested/frame.png'],
                },
              },
            },
          } as unknown as JsonConfig),
          'result_1.json': JSON.stringify({ version: 2, tracks: {}, groups: {} }),
        },
        stereoDataset: {
          'meta.json': JSON.stringify({
            type: 'multi',
            multiCam: {
              defaultDisplay: 'left',
              cameras: {
                left: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Projects/stereoDataset/left',
                  originalImageFiles: ['left_20230615_143022.png', 'left_00002.png'],
                },
                right: {
                  type: 'image-sequence',
                  originalBasePath: '/home/user/viamedata/DIVE_Projects/stereoDataset/right',
                  originalImageFiles: ['right_00001.png', 'right_00002.png'],
                },
              },
            },
          }),
          'result_1.json': '',
          auxiliary: {},
          left: {
            'meta.json': JSON.stringify({ originalBasePath: '/home/user/viamedata/DIVE_Projects/stereoDataset/left' }),
            'result_1.json': '',
          },
          right: {
            'meta.json': JSON.stringify({ originalBasePath: '/home/user/viamedata/DIVE_Projects/stereoDataset/right' }),
            'result_1.json': '',
          },
        },
        metaAttributesID: {
          'meta.json': JSON.stringify({
            version: 1,
            id: 'metaAttributesID',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/metaAttributesID',
            originalImageFiles: [
              'foo.png',
              'bar.png',
            ],
            attributes: {
              track_attribute1: {
                belongs: 'track',
                datatype: 'text',
                values: ['value1', 'value2', 'value3'],
                name: 'attribute1',
                key: 'track_attribute1',
              },
              detection_attribute1: {
                belongs: 'detection',
                datatype: 'number',
                name: 'attribute1',
                key: 'detection_attribute1',
              },
            },
          }),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },
        projectidScoring: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'projectidScoring',
            name: 'Scoring Project',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/scoring',
            originalImageFiles: ['a.png'],
          } as JsonConfig),
          'result_current.json': JSON.stringify(scoringTrackFixture),
          auxiliary: {
            'scoring_2026-01-02_03-04-05.000.json': JSON.stringify(scoringResultFixture),
            'scoring_broken.json': '{not json',
            'result_old.json': mockfs.file({
              content: JSON.stringify(scoringTrackFixture),
              mtime: new Date('2026-01-01T00:00:00Z'),
            }),
            'imported_annotations.csv': mockfs.file({
              content: emptyCsvString,
              mtime: new Date('2026-01-03T00:00:00Z'),
            }),
            'flight_log.csv': '',
          },
        },
        projectidScoring2: {
          'dataset.json': JSON.stringify({
            version: 1,
            id: 'projectidScoring2',
            name: 'Second Scoring Project',
            type: 'image-sequence',
            fps: 5,
            originalBasePath: '/home/user/media/scoring2',
            originalImageFiles: ['a.png'],
          } as JsonConfig),
          'result_current.json': JSON.stringify(scoringTrackFixture),
          auxiliary: {
            'scoring_2025-12-31_00-00-00.000.json': JSON.stringify(legacyScoringResultFixture),
          },
        },
        projectid5missingMultiCam: {
          'meta.json': JSON.stringify({
            version: 1,
            name: 'missingMulti',
            id: 'projectid5',
            type: 'multi',
            fps: 5,
            originalVideoFile: 'whatever.mp4',
            transcodedVideoFile: 'whatever-transcoded.mp4',
          } as JsonConfig),
          'result_whatever.json': JSON.stringify({}),
          auxiliary: {},
        },

      },
    },
  });
});

describe('native.common', () => {
  it('imports COCO annotations and applies valid producer hierarchy separately', async () => {
    const imported = '/home/user/output/hierarchy.coco.json';
    await fs.writeJSON(imported, cocoWithHierarchy(41, 'shark', 'fish'));

    const result = await common.dataFileImport(settings, 'projectid1', imported);

    expect(result.warnings).toEqual([]);
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).typeHierarchy)
      .toEqual({ shark: 'fish' });
    expect((await common.loadDetections(settings, 'projectid1')).tracks[41].confidencePairs)
      .toEqual([['shark', 1]]);
  });

  it('imports a KWCOCO species list as a declaration, not as annotations', async () => {
    const imported = '/home/user/output/rockfish.species.json';
    await fs.writeJSON(imported, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 2, name: 'Sebastes melanops', supercategory: 'Sebastes' },
        { id: 3, name: 'Sebastes flavidus', supercategory: 'Sebastes' },
      ],
    });
    const before = Object.keys((await common.loadDetections(settings, 'projectid1')).tracks);

    const result = await common.dataFileImport(settings, 'projectid1', imported);

    expect(result.warnings).toEqual([]);
    const meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    // A species with no style of its own costs an empty entry and renders in the
    // ordinal palette; the keys are the declared type list.
    expect(meta.customTypeStyling).toEqual({
      Sebastes: {},
      'Sebastes melanops': {},
      'Sebastes flavidus': {},
    });
    expect(meta.typeHierarchy).toEqual({
      'Sebastes melanops': 'Sebastes',
      'Sebastes flavidus': 'Sebastes',
    });
    // A declaration is not an observation.
    expect(Object.keys((await common.loadDetections(settings, 'projectid1')).tracks))
      .toEqual(before);
  });

  it.each([
    ['rockfish.species.txt', 'Sebastes rockfish\n"Sebastes melanops" :parent=rockfish\n'],
    ['rockfish.species.csv', 'Sebastes,rockfish\nSebastes melanops,:parent=rockfish\n'],
  ])('imports %s as a species list', async (name, contents) => {
    const imported = `/home/user/output/${name}`;
    await fs.writeFile(imported, contents);
    await common.saveConfig(settings, 'projectid1', {
      customTypeStyling: { Sebastes: { color: '#ff0000' }, retired: {} },
    });
    const before = Object.keys((await common.loadDetections(settings, 'projectid1')).tracks);

    const result = await common.dataFileImport(settings, 'projectid1', imported);

    expect(result.warnings).toEqual([expect.stringContaining('Synonyms')]);
    const config = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(config.customTypeStyling)
      .toEqual({ Sebastes: { color: '#ff0000' }, 'Sebastes melanops': {} });
    expect(config.typeHierarchy).toEqual({ 'Sebastes melanops': 'Sebastes' });
    expect(Object.keys((await common.loadDetections(settings, 'projectid1')).tracks))
      .toEqual(before);
  });

  it.each([
    ['cyclic.species.txt', 'a :parent=b\nb :parent=a', 'Type hierarchy is invalid: cycle a -> b -> a. No configuration was changed.'],
    ['broken.species.csv', '"unterminated', 'Failed to import broken.species.csv: Unterminated quoted label.'],
  ])('rejects %s without changing anything', async (name, contents, message) => {
    const imported = `/home/user/output/${name}`;
    await fs.writeFile(imported, contents);
    const project = await common.getValidatedProjectDir(settings, 'projectid1');
    const before = await fs.readFile(project.datasetFileAbsPath, 'utf8');

    await expect(common.dataFileImport(settings, 'projectid1', imported)).rejects.toThrow(message);

    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(before);
  });

  it('prefers the species list named after the media and skips one named after another', async () => {
    const dir = '/home/user/output/shared';
    await fs.ensureDir(dir);
    await Promise.all([
      'reef.mp4', 'lagoon.mp4', 'cove.mp4', 'lagoon.species.csv', 'reef.species.txt',
    ].map((name) => fs.writeFile(npath.join(dir, name), 'x')));

    expect(await common.discoverSpeciesList(dir, 'reef.mp4')).toBe(npath.join(dir, 'reef.species.txt'));
    expect(await common.discoverSpeciesList(dir, 'lagoon.mp4')).toBe(npath.join(dir, 'lagoon.species.csv'));
    expect(await common.discoverSpeciesList(dir, 'cove.mp4')).toBeUndefined();

    // A list named after no media file there is shared by all of them.
    await fs.writeFile(npath.join(dir, 'rockfish.species.json'), 'x');
    expect(await common.discoverSpeciesList(dir, 'cove.mp4')).toBe(npath.join(dir, 'rockfish.species.json'));
  });

  it('overwrites the declared species list and adds to it on an additive import', async () => {
    const imported = '/home/user/output/overwrite.species.json';
    await common.saveConfig(settings, 'projectid1', {
      customTypeStyling: {
        Sebastes: { color: '#ff0000' },
        'retired species': { color: '#00ff00' },
      },
    });
    await fs.writeJSON(imported, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 2, name: 'Sebastes flavidus', supercategory: 'Sebastes' },
      ],
    });

    await common.dataFileImport(settings, 'projectid1', imported);

    // Overwrite is the whole declaration: the type it omits is gone, the style of the
    // type it names is kept.
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).customTypeStyling)
      .toEqual({ Sebastes: { color: '#ff0000' }, 'Sebastes flavidus': {} });

    const added = '/home/user/output/additive.species.json';
    await fs.writeJSON(added, { categories: [{ id: 1, name: 'Anoplopoma fimbria' }] });
    await common.dataFileImport(settings, 'projectid1', added, true);

    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).customTypeStyling)
      .toEqual({
        Sebastes: { color: '#ff0000' },
        'Sebastes flavidus': {},
        'Anoplopoma fimbria': {},
      });
  });

  it('clears the hierarchy for a flat Overwrite list and leaves it for an additive one', async () => {
    const flat = '/home/user/output/flat.species.json';
    await fs.writeJSON(flat, { categories: [{ id: 1, name: 'Sebastes' }] });
    await common.saveConfig(settings, 'projectid1', { typeHierarchy: { shark: 'fish' } });

    await common.dataFileImport(settings, 'projectid1', flat, true);
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).typeHierarchy)
      .toEqual({ shark: 'fish' });

    await common.dataFileImport(settings, 'projectid1', flat);
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).typeHierarchy)
      .toBeUndefined();
  });

  it('rejects a species list whose hierarchy is unusable without changing anything', async () => {
    // A species list is imported for its classes, so a cycle is an error rather than a
    // warning that silently degrades the list to a flat one.
    const cyclic = '/home/user/output/cyclic.species.json';
    await fs.writeJSON(cyclic, {
      categories: [
        { id: 1, name: 'a', supercategory: 'b' },
        { id: 2, name: 'b', supercategory: 'a' },
      ],
    });
    const project = await common.getValidatedProjectDir(settings, 'projectid1');
    const before = await fs.readFile(project.datasetFileAbsPath, 'utf8');

    await expect(common.dataFileImport(settings, 'projectid1', cyclic))
      .rejects.toThrow('Type hierarchy is invalid: cycle a -> b -> a. No configuration was changed.');

    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(before);
  });

  it('rejects a species list that repeats a name without changing anything', async () => {
    // A repeated name is ambiguous and would silently cost the file its hierarchy, so the
    // list is refused outright rather than declared with the repeats folded together.
    const repeated = '/home/user/output/repeated.species.json';
    await fs.writeJSON(repeated, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 2, name: 'Sebastes melanops', supercategory: 'Sebastes' },
        { id: 3, name: 'Sebastes' },
        { id: 4, name: 'Sebastes melanops', supercategory: 'Sebastodes' },
      ],
    });
    await common.saveConfig(settings, 'projectid1', { typeHierarchy: { salmon: 'fish' } });
    const project = await common.getValidatedProjectDir(settings, 'projectid1');
    const before = await fs.readFile(project.datasetFileAbsPath, 'utf8');

    await expect(common.dataFileImport(settings, 'projectid1', repeated)).rejects.toThrow(
      'Species list repeats category names: Sebastes, Sebastes melanops. '
      + 'No configuration was changed.',
    );

    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(before);
  });

  it('warns and skips a conflicting COCO hierarchy without dropping annotations', async () => {
    const imported = '/home/user/output/conflict.coco.json';
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'animal' },
    });
    await fs.writeJSON(imported, cocoWithHierarchy(42, 'shark', 'fish'));

    const result = await common.dataFileImport(settings, 'projectid1', imported);

    expect(result.warnings).toEqual([
      'The category hierarchy in the COCO file could not be applied: conflicting parents for '
      + '"shark": "animal" and "fish". Annotations were imported without changing the dataset '
      + 'type hierarchy.',
    ]);
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).typeHierarchy)
      .toEqual({ shark: 'animal' });
    expect((await common.loadDetections(settings, 'projectid1')).tracks[42]).toBeDefined();
  });

  it('promotes the first multicamera COCO hierarchy and warns on later conflicts', async () => {
    const left = '/home/user/output/left-hierarchy.coco.json';
    const right = '/home/user/output/right-hierarchy.coco.json';
    await fs.writeJSON(left, cocoWithHierarchy(51, 'shark', 'fish'));
    await fs.writeJSON(right, cocoWithHierarchy(52, 'shark', 'animal'));

    const result = await common.ingestDataFiles(
      settings,
      'stereoDataset',
      [],
      { left, right },
    );

    expect(result.meta.typeHierarchy).toEqual({ shark: 'fish' });
    expect(result.warnings).toEqual([
      'The category hierarchy in the COCO file could not be applied: conflicting parents for '
      + '"shark": "fish" and "animal". Annotations were imported without changing the dataset '
      + 'type hierarchy.',
    ]);
  });

  it('preserves warnings from primary COCO files in input order', async () => {
    const first = '/home/user/output/first.coco.json';
    const second = '/home/user/output/second.coco.json';
    await fs.writeFile(first, cocoWithRle(1, 'fish'));
    await fs.writeFile(second, cocoWithRle(2, 'shark'));

    const result = await common.ingestDataFiles(settings, 'projectid1', [first, second]);

    expect(result.processedFiles).toEqual([first, second]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.every((warning) => warning.includes('segmentation masks'))).toBe(true);
  });

  it('does not let an empty warning list erase earlier primary warnings', async () => {
    const first = '/home/user/output/first.coco.json';
    const empty = '/home/user/output/config.json';
    const third = '/home/user/output/third.csv';
    await fs.writeFile(first, cocoWithRle(1));
    await fs.writeJSON(empty, { confidenceFilters: { default: 0.8 } });
    await fs.writeFile(third, '# metadata,fps: 30,dataset_info: 42');

    const result = await common.ingestDataFiles(settings, 'projectid1', [first, empty, third]);

    expect(result.processedFiles).toEqual([first, empty, third]);
    expect(result.warnings).toEqual([
      'The COCO file included run-length encoded segmentation masks that could not be decoded. '
        + 'Bounding boxes and other annotation data were imported, but those masks were skipped.',
      'Ignored dataset_info entry: expected a JSON object but got number',
    ]);
  });

  it('preserves identical warnings from separate primary files', async () => {
    const first = '/home/user/output/first.coco.json';
    const second = '/home/user/output/second.coco.json';
    const input = cocoWithRle(1);
    await fs.writeFile(first, input);
    await fs.writeFile(second, input);

    const result = await common.ingestDataFiles(settings, 'projectid1', [first, second]);

    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toBe(result.warnings[1]);
  });

  it('places primary warnings before multicam warnings', async () => {
    const primary = '/home/user/output/primary.coco.json';
    const multicam = '/home/user/output/left.csv';
    await fs.writeFile(primary, cocoWithRle(1));
    await fs.writeFile(multicam, '# metadata,fps: 30,dataset_info: 42');

    const result = await common.ingestDataFiles(
      settings,
      'stereoDataset',
      [primary],
      { left: multicam },
    );

    expect(result.processedFiles).toEqual([primary, multicam]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('segmentation masks');
    expect(result.warnings[1]).toContain('expected a JSON object but got number');
  });

  it('rejects when a COCO annotation has no bbox and no usable polygon segmentation', async () => {
    const rejectedFile = '/home/user/output/rejected.coco.json';
    await fs.writeJSON(rejectedFile, {
      images: [{ id: 1, file_name: 'frame_000001.jpg', frame_index: 0 }],
      annotations: [{
        id: 2,
        image_id: 1,
        category_id: 5,
        iscrowd: 1,
        segmentation: { size: [100, 100], counts: 'abc' },
      }],
      categories: [{ id: 5, name: 'fish' }],
    });

    await expect(common.ingestDataFiles(
      settings,
      'projectid1',
      [rejectedFile],
    )).rejects.toThrow('no bbox and no usable polygon segmentation');
  });

  it.each([
    ['malformed', '{broken'],
    ['null', 'null'],
    ['number', '5'],
    ['string', '"annotation"'],
  ])('keeps an earlier annotation write when later %s JSON is invalid', async (kind, contents) => {
    const valid = '/home/user/output/valid-before-malformed.coco.json';
    const malformed = `/home/user/output/${kind}-later.json`;
    const project = common.getProjectDir(settings, 'projectid1');
    await fs.writeFile(valid, cocoWithRle(1));
    await fs.writeFile(malformed, contents);
    const writeFile = vi.spyOn(fs, 'writeFile');

    try {
      await common.ingestDataFiles(
        settings,
        'projectid1',
        [valid, malformed],
      ).catch(() => undefined);

      expect(await fs.pathExists(
        npath.join(project.auxDirAbsPath, `imported_${npath.basename(valid)}`),
      )).toBe(true);
      // Track files are written under a temporary name and renamed into place.
      const annotationWrites = writeFile.mock.calls.filter(([path, data]) => (
        /^\.?result_.*\.json((\.\d+)+\.tmp)?$/.test(npath.basename(String(path)))
        && Object.prototype.hasOwnProperty.call(JSON.parse(String(data)).tracks, '1')
      ));
      expect(annotationWrites).toHaveLength(1);
    } finally {
      writeFile.mockRestore();
    }
  });

  it('getPipelineList lists pipelines', async () => {
    const exists = await fs.pathExists(settings.viamePath);
    expect(exists).toBe(true);
    const pipes = await common.getPipelineList(settings);
    expect(pipes).toBeTruthy();
    expect(pipes.detector.pipes).toHaveLength(4);
    expect(pipes.tracker.pipes).toHaveLength(5);
    expect(pipes.utility.pipes).toHaveLength(4);
    expect(pipes.trained).toBeUndefined();
  });

  it('getValidatedProjectDir loads correct project directory', async () => {
    const basedir = 'DIVE_Projects/projectid1';
    const dir = await common.getValidatedProjectDir(settings, 'projectid1');
    expect(dir.basePath).toBe(npath.join(settings.dataPath, basedir));
    // Fixtures still use legacy meta.json; resolve falls back until a save migrates.
    expect(dir.datasetFileAbsPath).toBe(npath.join(settings.dataPath, basedir, 'meta.json'));
    expect(dir.auxDirAbsPath).toBe(npath.join(settings.dataPath, basedir, 'auxiliary'));
    expect(dir.trackFileAbsPath).toBe(npath.join(settings.dataPath, basedir, 'result_whatever.json'));
  });

  it('saveProjectConfig migrates legacy meta.json to dataset.json', async () => {
    const basedir = npath.join(settings.dataPath, 'DIVE_Projects/projectid1');
    const legacy = npath.join(basedir, 'meta.json');
    const preferred = npath.join(basedir, 'dataset.json');
    expect(await fs.pathExists(legacy)).toBe(true);
    const existing = await fs.readJSON(legacy);
    await common.saveProjectConfig(basedir, existing);
    expect(await fs.pathExists(preferred)).toBe(true);
    expect(await fs.pathExists(legacy)).toBe(false);
    const dir = await common.getValidatedProjectDir(settings, 'projectid1');
    expect(dir.datasetFileAbsPath).toBe(preferred);
  });

  it('sets and clears the training split through saveConfig', async () => {
    await common.saveConfig(settings, 'projectid1', { trainingSplit: 'validation' });
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).trainingSplit)
      .toBe('validation');
    // An unrelated save leaves it alone.
    await common.saveConfig(settings, 'projectid1', { confidenceFilters: { default: 0.5 } });
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).trainingSplit)
      .toBe('validation');
    await common.saveConfig(settings, 'projectid1', { trainingSplit: null });
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).trainingSplit)
      .toBeUndefined();
  });

  it('saveConfig works on legacy meta.json-only projects and migrates', async () => {
    // Regression: locking dataset.json before it exists caused ENOENT 500s on
    // POST /dataset/:id/meta for projects still on meta.json.
    const basedir = npath.join(settings.dataPath, 'DIVE_Projects/projectid1VideoGood');
    const legacy = npath.join(basedir, 'meta.json');
    const preferred = npath.join(basedir, 'dataset.json');
    expect(await fs.pathExists(legacy)).toBe(true);
    expect(await fs.pathExists(preferred)).toBe(false);

    await common.saveConfig(settings, 'projectid1VideoGood', {
      imageEnhancements: {
        brightness: 1.2, contrast: 1, saturation: 1, sharpen: 0,
      },
    });

    expect(await fs.pathExists(preferred)).toBe(true);
    expect(await fs.pathExists(legacy)).toBe(false);
    const saved = await fs.readJSON(preferred);
    expect(saved.imageEnhancements.brightness).toBe(1.2);
  });
  it('getValidatedProjectDir loads the newest track.json', async () => {
    const basedir = 'DIVE_Projects/projectid4Bad';
    const dir = await common.getValidatedProjectDir(settings, 'projectid4Bad');
    expect(dir.trackFileAbsPath).toBe(npath.join(settings.dataPath, basedir, 'result_2.json'));
  });

  it('getValidatedProjectDir fails to load project directory for invalid contents', async () => {
    await expect(common.getValidatedProjectDir(settings, 'projectid2Bad'))
      .rejects.toThrow('missing track json file');
    await expect(common.getValidatedProjectDir(settings, 'projectid3Bad'))
      .rejects.toThrow('missing dataset json file');
  });

  it('loadJsonConfig loads configuration from file', async () => {
    const data = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(data.id).toBe('projectid1');
    expect(data.imageData.map(({ filename }) => filename)).toEqual([
      'foo_20230615_143022.png', 'bar.png',
    ]);
    expect(data.imageData[0].timestamp).toBe(1686839422);
    expect(data.imageData[1].timestamp).toBeUndefined();
  });

  it('persists WoRMS provenance across desktop save and reload', async () => {
    const taxonomySources = { 126175: { aphiaId: 126175, scientificName: 'Sebastes', rank: 'Genus' } };
    await common.saveConfig(settings, 'projectid1', { taxonomySources });
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).taxonomySources).toEqual(taxonomySources);
    await common.saveConfig(settings, 'projectid1', { confidenceFilters: { default: 0.5 } });
    expect((await common.loadConfig(settings, 'projectid1', urlMapper)).taxonomySources).toEqual(taxonomySources);
  });

  it('saveConfig sets, clears, and atomically rejects a type hierarchy', async () => {
    const legacyProject = common.getProjectDir(settings, 'projectid1');
    await common.saveProjectConfig(
      legacyProject.basePath,
      await fs.readJSON(legacyProject.datasetFileAbsPath),
    );
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'fish' },
    });
    let meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toEqual({ shark: 'fish' });

    const project = common.getProjectDir(settings, 'projectid1');
    const beforeInvalid = await fs.readFile(project.datasetFileAbsPath, 'utf8');
    await expect(common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { fish: 'fish' },
      confidenceFilters: { default: 0.9 },
    })).rejects.toThrow(
      'Type hierarchy is invalid: self edge "fish -> fish". No configuration was changed.',
    );
    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(beforeInvalid);

    await common.saveConfig(settings, 'projectid1', { typeHierarchy: null });
    meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toBeUndefined();
  });

  it('an unrelated direct save preserves invalid hierarchy storage until repaired', async () => {
    let project = common.getProjectDir(settings, 'projectid1');
    const raw = await fs.readJSON(project.datasetFileAbsPath);
    raw.typeHierarchy = ['corrupt'];
    await common.saveProjectConfig(project.basePath, raw);
    project = common.getProjectDir(settings, 'projectid1');

    await common.saveConfig(settings, 'projectid1', {
      confidenceFilters: { default: 0.7 },
    });
    let saved = await fs.readJSON(common.getProjectDir(settings, 'projectid1').datasetFileAbsPath);
    expect(saved.typeHierarchy).toEqual(['corrupt']);

    await common.saveConfig(settings, 'projectid1', { typeHierarchy: {} });
    saved = await fs.readJSON(common.getProjectDir(settings, 'projectid1').datasetFileAbsPath);
    expect(saved.typeHierarchy).toBeUndefined();
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { tuna: 'fish' },
    });
    saved = await fs.readJSON(common.getProjectDir(settings, 'projectid1').datasetFileAbsPath);
    expect(saved.typeHierarchy).toEqual({ tuna: 'fish' });
  });

  it('imports overwrite, additive, and explicit-empty hierarchy instructions', async () => {
    const overwrite = '/home/user/output/hierarchy-overwrite.json';
    const additive = '/home/user/output/hierarchy-additive.json';
    const empty = '/home/user/output/hierarchy-empty.json';
    const cleared = '/home/user/output/hierarchy-null.json';
    await fs.writeJSON(overwrite, { typeHierarchy: { shark: 'fish' } });
    await fs.writeJSON(additive, { typeHierarchy: { tuna: 'fish' } });
    await fs.writeJSON(empty, { typeHierarchy: {} });
    await fs.writeJSON(cleared, { typeHierarchy: null });

    await common.dataFileImport(settings, 'projectid1', overwrite);
    await common.dataFileImport(settings, 'projectid1', additive, true);
    let meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toEqual({ shark: 'fish', tuna: 'fish' });

    await common.dataFileImport(settings, 'projectid1', empty, true);
    meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toEqual({ shark: 'fish', tuna: 'fish' });
    await common.dataFileImport(settings, 'projectid1', cleared, true);
    meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toBeUndefined();

    await common.dataFileImport(settings, 'projectid1', overwrite);
    await common.dataFileImport(settings, 'projectid1', empty);
    meta = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(meta.typeHierarchy).toBeUndefined();
  });

  it('rejects additive hierarchy conflicts without writes and allows corrected retry', async () => {
    const imported = '/home/user/output/hierarchy-conflict.json';
    const legacyProject = common.getProjectDir(settings, 'projectid1');
    await common.saveProjectConfig(
      legacyProject.basePath,
      await fs.readJSON(legacyProject.datasetFileAbsPath),
    );
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'fish' },
      confidenceFilters: { default: 0.2 },
    });
    await fs.writeJSON(imported, {
      typeHierarchy: { shark: 'animal' },
      confidenceFilters: { default: 0.9 },
    });
    const project = await common.getValidatedProjectDir(settings, 'projectid1');
    const before = await fs.readFile(project.datasetFileAbsPath, 'utf8');

    await expect(common.dataFileImport(
      settings,
      'projectid1',
      imported,
      true,
    )).rejects.toThrow(
      'Type hierarchy is invalid: conflicting parents for "shark": "fish" and "animal". '
      + 'No configuration was changed.',
    );
    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(before);
    expect(await fs.pathExists(npath.join(project.auxDirAbsPath, 'imported_hierarchy-conflict.json')))
      .toBe(false);

    await fs.writeJSON(imported, { typeHierarchy: { tuna: 'fish' } });
    await common.dataFileImport(settings, 'projectid1', imported, true);
    const saved = await common.loadConfig(settings, 'projectid1', urlMapper);
    expect(saved.typeHierarchy).toEqual({ shark: 'fish', tuna: 'fish' });
  });

  it('preflights ordered hierarchy config batches and cleans every auxiliary copy on failure', async () => {
    const annotation = '/home/user/output/annotation-before-config.json';
    const first = '/home/user/output/hierarchy-first.json';
    const second = '/home/user/output/hierarchy-second.json';
    await fs.writeJSON(annotation, { 0: { trackId: 0 } });
    await fs.writeJSON(first, {
      typeHierarchy: { shark: 'fish' },
      datasetInfo: { first: true, replaced: 'first' },
    });
    await fs.writeJSON(second, { typeHierarchy: { fish: 'shark' } });
    const project = await common.getValidatedProjectDir(settings, 'projectid1');
    const before = await fs.readFile(project.datasetFileAbsPath, 'utf8');
    const annotationsBefore = await fs.readFile(project.trackFileAbsPath, 'utf8');

    await expect(common.ingestDataFiles(
      settings,
      'projectid1',
      [annotation, first, second],
      undefined,
      undefined,
      true,
    )).rejects.toThrow(
      'Type hierarchy is invalid: cycle fish -> shark -> fish. No configuration was changed.',
    );
    expect(await fs.readFile(project.datasetFileAbsPath, 'utf8')).toBe(before);
    expect(await fs.readFile(project.trackFileAbsPath, 'utf8')).toBe(annotationsBefore);
    expect(await fs.pathExists(npath.join(project.auxDirAbsPath, 'imported_hierarchy-first.json')))
      .toBe(false);
    expect(await fs.pathExists(npath.join(project.auxDirAbsPath, 'imported_hierarchy-second.json')))
      .toBe(false);

    await fs.writeJSON(second, {
      typeHierarchy: { tuna: 'fish' },
      datasetInfo: { second: true, replaced: 'second' },
    });
    const result = await common.ingestDataFiles(
      settings,
      'projectid1',
      [first, second],
      undefined,
      undefined,
      true,
    );
    expect(result.meta.typeHierarchy).toEqual({ shark: 'fish', tuna: 'fish' });
    expect(result.meta.datasetInfo).toEqual({
      first: true,
      second: true,
      replaced: 'second',
    });

    const overwriteResult = await common.ingestDataFiles(
      settings,
      'projectid1',
      [first, second],
    );
    expect(overwriteResult.meta.typeHierarchy).toEqual({ tuna: 'fish' });
    expect(overwriteResult.meta.datasetInfo).toEqual({ second: true, replaced: 'second' });
  });

  it('parses each config once and executes the exact ordered hierarchy candidate', async () => {
    const first = '/home/user/output/parse-once-first.json';
    const second = '/home/user/output/parse-once-second.json';
    const legacyProject = common.getProjectDir(settings, 'projectid1');
    await common.saveProjectConfig(
      legacyProject.basePath,
      await fs.readJSON(legacyProject.datasetFileAbsPath),
    );
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'fish' },
    });
    await fs.writeJSON(first, {
      typeHierarchy: { tuna: 'fish' },
      datasetInfo: { sequence: 'first' },
    });
    await fs.writeJSON(second, {
      typeHierarchy: { mako: 'shark' },
      datasetInfo: { sequence: 'second' },
    });
    const readFile = vi.spyOn(fs, 'readFile');

    try {
      const result = await common.ingestDataFiles(
        settings,
        'projectid1',
        [first, second],
        undefined,
        undefined,
        true,
      );

      expect(result.meta.typeHierarchy).toEqual({
        mako: 'shark',
        shark: 'fish',
        tuna: 'fish',
      });
      expect(result.meta.datasetInfo).toEqual({ sequence: 'second' });
      expect(readFile.mock.calls.filter(([path]) => path === first)).toHaveLength(1);
      expect(readFile.mock.calls.filter(([path]) => path === second)).toHaveLength(1);
    } finally {
      readFile.mockRestore();
    }
  });

  it('surfaces the exact hierarchy error through the desktop public import boundary', async () => {
    const imported = '/home/user/output/public-import-conflict.json';
    const expected = 'Type hierarchy is invalid: conflicting parents for "shark": "fish" and '
      + '"animal". No configuration was changed.';
    const legacyProject = common.getProjectDir(settings, 'projectid1');
    await common.saveProjectConfig(
      legacyProject.basePath,
      await fs.readJSON(legacyProject.datasetFileAbsPath),
    );
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'fish' },
    });
    await fs.writeJSON(imported, { typeHierarchy: { shark: 'animal' } });
    let surfacedError: unknown;

    try {
      await common.dataFileImport(settings, 'projectid1', imported, true);
    } catch (error) {
      surfacedError = error;
    }

    expect(surfacedError).toBeInstanceOf(Error);
    expect((surfacedError as Error).message).toBe(expected);
    expect(getResponseError(surfacedError)).toBe(expected);
  });

  it('exports only a valid non-empty type hierarchy and writes no invalid export', async () => {
    const output = '/home/user/output/exported-config.json';
    const legacyProject = common.getProjectDir(settings, 'projectid1');
    await common.saveProjectConfig(
      legacyProject.basePath,
      await fs.readJSON(legacyProject.datasetFileAbsPath),
    );
    await common.saveConfig(settings, 'projectid1', {
      typeHierarchy: { shark: 'fish' },
    });
    await common.exportConfiguration(settings, { id: 'projectid1', path: output });
    expect((await fs.readJSON(output)).typeHierarchy).toEqual({ shark: 'fish' });

    await common.saveConfig(settings, 'projectid1', { typeHierarchy: null });
    await common.exportConfiguration(settings, { id: 'projectid1', path: output });
    expect((await fs.readJSON(output)).typeHierarchy).toBeUndefined();

    const project = common.getProjectDir(settings, 'projectid1');
    const raw = await fs.readJSON(project.datasetFileAbsPath);
    raw.typeHierarchy = { fish: 'fish' };
    await fs.writeJSON(project.datasetFileAbsPath, raw);
    await fs.remove(output);
    await expect(common.exportConfiguration(
      settings,
      { id: 'projectid1', path: output },
    )).rejects.toThrow(
      'Type hierarchy is invalid: self edge "fish -> fish". '
      + 'No configuration file was exported.',
    );
    expect(await fs.pathExists(output)).toBe(false);
  });

  it('uses the parent hierarchy when exporting COCO from a selected multicam camera', async () => {
    const parentId = 'coco-export-parent';
    const parentDir = common.getProjectDir(settings, parentId);
    const cameraDir = common.getProjectDir(settings, `${parentId}/left`);
    const seed = await common.loadJsonConfig(
      common.getProjectDir(settings, 'projectid1').datasetFileAbsPath,
    );
    await fs.ensureDir(cameraDir.basePath);
    await fs.writeJSON(parentDir.datasetFileAbsPath, {
      ...seed,
      id: parentId,
      typeHierarchy: { shark: 'fish' },
    });
    await fs.writeJSON(cameraDir.datasetFileAbsPath, {
      ...seed,
      id: `${parentId}/left`,
      typeHierarchy: { shark: 'animal' },
    });
    await fs.writeJSON(npath.join(cameraDir.basePath, 'result.json'), {
      version: AnnotationsCurrentVersion,
      groups: {},
      tracks: {
        1: {
          id: 1,
          begin: 0,
          end: 0,
          attributes: {},
          confidencePairs: [['shark', 0.9]],
          features: [{ frame: 0, bounds: [0, 0, 1, 1] }],
        },
      },
    });

    const output = '/home/user/output/selected-camera.coco.json';
    await common.exportDataset(settings, {
      id: `${parentId}/left`,
      path: output,
      type: 'coco',
      exclude: false,
      typeFilter: new Set(),
    });

    const exported = await fs.readJSON(output);
    expect(exported.categories).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'shark', supercategory: 'fish' }),
    ]));

    const corruptParent = await fs.readJSON(parentDir.datasetFileAbsPath);
    corruptParent.typeHierarchy = { fish: 'fish' };
    await fs.writeJSON(parentDir.datasetFileAbsPath, corruptParent);
    await fs.remove(output);
    await expect(common.exportDataset(settings, {
      id: `${parentId}/left`,
      path: output,
      type: 'coco',
      exclude: false,
      typeFilter: new Set(),
    })).rejects.toThrow(
      'Type hierarchy is invalid: self edge "fish -> fish". '
      + 'No COCO file was exported.',
    );
    expect(await fs.pathExists(output)).toBe(false);
  });

  it('loadJsonConfig parses per-camera frame timestamps for multicam datasets', async () => {
    const data = await common.loadConfig(settings, 'stereoDataset', urlMapper);
    expect(data.multiCamMedia).not.toBeNull();
    const { cameras } = data.multiCamMedia!;
    expect(cameras.left.imageData.map(({ timestamp }) => timestamp)).toEqual([
      1686839422, undefined,
    ]);
    expect(cameras.right.imageData.map(({ timestamp }) => timestamp)).toEqual([
      undefined, undefined,
    ]);
  });

  it('loadJsonConfig prefers transcoded media when it exists', async () => {
    const data = await common.loadConfig(settings, 'projectid1VideoGood', urlMapper);
    const videoPath = npath.join(settings.dataPath, 'DIVE_Projects', 'projectid1VideoGood', 'whatever-transcoded.mp4');
    expect(data.videoUrl).toBe(`http://localhost:8888/api/media?path=${videoPath}`);
  });

  it('loadJsonConfig type multi without multiCam', async () => {
    await expect(common.loadConfig(settings, 'projectid5missingMultiCam', urlMapper))
      .rejects.toThrow('Dataset: missingMulti is of type multiCam or stereo but contains no multiCam data');
  });

  it('createWorkingDirectory creates pipeline run directories', async () => {
    await expect(createWorkingDirectory(settings, [], 'whatever.pipe'))
      .rejects.toThrow('At least 1 jsonConfig item');
    const jsonConfig: JsonConfig = {
      version: 1,
      type: 'image-sequence',
      fps: 100,
      originalFps: 0,
      name: 'myproject1_name',
      createdAt: (new Date()).toString(),
      originalBasePath: '/foo/bar/baz',
      id: 'myproject1_name_tktfgyv2g9',
      originalImageFiles: [],
      transcodedImageFiles: [],
      originalVideoFile: '',
      transcodedVideoFile: '',
      multiCam: null,
      subType: null,
    };
    const result = await createWorkingDirectory(settings, [jsonConfig], 'mypipeline.pipe');
    const stat = fs.statSync(result);
    const contents = fs.readdirSync(result);
    expect(stat.isDirectory()).toBe(true);
    expect(contents).toEqual([]);
    // Every interpolated component is path-sanitized, pipeline included:
    // whitespace, dots and slashes collapse to underscores.
    expect(result).toMatch(/DIVE_Jobs\/myproject1_name_tktfgyv2g9_mypipeline_pipe_/);

    // Pipeline display names carry spaces ("utility align cameras 3 cam"),
    // which used to land verbatim in the job folder name.
    const spaced = await createWorkingDirectory(settings, [jsonConfig], 'utility align cameras 3 cam');
    expect(spaced).toMatch(
      /DIVE_Jobs\/myproject1_name_tktfgyv2g9_utility_align_cameras_3_cam_/,
    );
    expect(spaced).not.toMatch(/ /);
  });

  it('beginMediaImport image sequence success', async () => {
    const payload = await common.beginMediaImport('/home/user/data/imageSuccess');
    expect(payload.jsonConfig.name).toBe('imageSuccess');
    expect(payload.jsonConfig.originalImageFiles).toEqual(['bar.png', 'foo.png']);
    expect(payload.jsonConfig.originalVideoFile).toBe('');
    expect(payload.jsonConfig.originalBasePath).toBe('/home/user/data/imageSuccess');
  });

  it('offers one reserved metadata attachment on the media import response', async () => {
    const payload = await common.beginMediaImport('/home/user/data/frameMetadataSource');

    // The dialog binds metadataFileAbsPath, so a discovered attachment must land there rather
    // than on jsonConfig, where the user could neither see nor clear it.
    expect(payload.metadataFileAbsPath)
      .toBe('/home/user/data/frameMetadataSource/frame-metadata.txt');
    expect(payload.jsonConfig.metadataFile).toBeUndefined();
  });

  it('offers an exported folder\'s archive attachment on the media import response', async () => {
    const payload = await common.beginMediaImport('/home/user/data/archiveDataset');

    expect(payload.metadataFileAbsPath)
      .toBe('/home/user/data/archiveDataset/metadata/flight_log.csv');
  });

  it('stores the explicitly chosen attachment under its own name', async () => {
    // The folder holds frame-metadata.txt, but the user picked flight_log.json in the import
    // dialog. Storing it under the discovered name would both mislabel it in the panel and,
    // because readability is decided by name, feed a JSON body to the CSV parser.
    const payload = await common.beginMediaImport('/home/user/data/frameMetadataSource');
    payload.metadataFileAbsPath = '/home/user/data/explicitMetadata/flight_log.json';

    const { meta } = await common.finalizeMediaImport(settings, payload);
    const projectDir = npath.join(settings.dataPath, ProjectsFolderName, meta.id);
    expect(meta.metadataOriginalName).toBe('flight_log.json');
    expect(meta.metadataFile).toBe(npath.join(projectDir, 'auxiliary', 'flight_log.json'));

    const loaded = await common.loadFrameMetadata(settings, meta.id);
    expect(loaded.shared?.name).toBe('flight_log.json');
    expect(loaded.shared?.text).toBeUndefined();
  });

  it('refuses a metadata attachment the platforms do not accept', async () => {
    const payload = await common.beginMediaImport('/home/user/data/imageSuccess');
    payload.metadataFileAbsPath = '/home/user/data/imageSuccess/foo.png';

    await expect(common.finalizeMediaImport(settings, payload))
      .rejects.toThrow('Metadata attachment must be a JSON, TXT, or CSV file');
  });

  it('stores shared and camera-local multicam attachments under auxiliary', async () => {
    const shared = '/home/user/data/videoMetadataSource/frame_metadata.csv';
    const local = '/home/user/data/frameMetadataSource/frame-metadata.txt';
    const payload = await beginMultiCamImport({
      datasetName: 'metadata_multicam',
      defaultDisplay: 'left',
      sourceList: {
        left: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: '',
          metadataFile: local,
        },
        right: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: '',
        },
      },
      metadataFile: shared,
      type: 'image-sequence',
    });

    expect(payload.metadataFileAbsPath).toBe(shared);
    expect(payload.jsonConfig.metadataFile).toBeUndefined();

    const { meta } = await common.finalizeMediaImport(settings, payload);
    const projectDir = npath.join(settings.dataPath, ProjectsFolderName, meta.id);
    expect(meta.metadataFile).toBe(npath.join(projectDir, 'auxiliary', 'frame_metadata.csv'));
    expect(meta.multiCam?.cameras.left.metadataFile)
      .toBe(npath.join(projectDir, 'auxiliary', 'left', 'frame-metadata.txt'));
    expect(await fs.pathExists(meta.metadataFile as string)).toBe(true);
    expect(await fs.pathExists(meta.multiCam?.cameras.left.metadataFile as string)).toBe(true);

    const leftMeta = await fs.readJSON(npath.join(projectDir, 'left', 'dataset.json'));
    expect(leftMeta.metadataFile).toBe(meta.multiCam?.cameras.left.metadataFile);
    expect(leftMeta.metadataOriginalName).toBe('frame-metadata.txt');
    const rightMeta = await fs.readJSON(npath.join(projectDir, 'right', 'dataset.json'));
    expect(rightMeta.metadataFile).toBeUndefined();
    expect(rightMeta.metadataOriginalName).toBeUndefined();
  });

  it('promotes the first camera COCO hierarchy and reports a later conflict', async () => {
    const leftTrackFile = '/home/user/output/finalize-left.coco.json';
    const rightTrackFile = '/home/user/output/finalize-right.coco.json';
    await fs.writeJSON(leftTrackFile, cocoWithHierarchy(61, 'shark', 'fish'));
    await fs.writeJSON(rightTrackFile, cocoWithHierarchy(62, 'shark', 'animal'));
    const payload = await beginMultiCamImport({
      datasetName: 'hierarchy_multicam',
      defaultDisplay: 'left',
      sourceList: {
        left: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: leftTrackFile,
        },
        right: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: rightTrackFile,
        },
      },
      type: 'image-sequence',
    });

    const result = await common.finalizeMediaImport(settings, payload);

    expect(result.meta.typeHierarchy).toEqual({ shark: 'fish' });
    expect(result.importWarnings).toContain(
      'Camera "right" type hierarchy was skipped: conflicting parents for "shark": "fish" '
      + 'and "animal"',
    );
    const project = common.getProjectDir(settings, result.meta.id);
    const leftMeta = await fs.readJSON(npath.join(project.basePath, 'left', 'dataset.json'));
    const rightMeta = await fs.readJSON(npath.join(project.basePath, 'right', 'dataset.json'));
    expect(leftMeta.typeHierarchy).toBeUndefined();
    expect(rightMeta.typeHierarchy).toBeUndefined();
  });

  it('promotes hierarchies in stored camera order and still imports unlisted cameras', async () => {
    const leftTrackFile = '/home/user/output/ordered-left.coco.json';
    const rightTrackFile = '/home/user/output/ordered-right.coco.json';
    await fs.writeJSON(leftTrackFile, cocoWithHierarchy(63, 'shark', 'fish'));
    await fs.writeJSON(rightTrackFile, cocoWithHierarchy(64, 'shark', 'animal'));
    const payload = await beginMultiCamImport({
      datasetName: 'ordered_hierarchy_multicam',
      defaultDisplay: 'left',
      sourceList: {
        left: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: leftTrackFile,
        },
        right: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: rightTrackFile,
        },
      },
      type: 'image-sequence',
    });
    // Simulate a legacy/partial stored order: unknown names are ignored and cameras omitted
    // from the list are appended after the explicitly ordered cameras.
    if (payload.jsonConfig.multiCam) {
      payload.jsonConfig.multiCam.cameraOrder = ['missing', 'right'];
    }

    const result = await common.finalizeMediaImport(settings, payload);

    expect(result.meta.typeHierarchy).toEqual({ shark: 'animal' });
    expect(result.importWarnings).toContain(
      'Camera "left" type hierarchy was skipped: conflicting parents for "shark": "animal" '
      + 'and "fish"',
    );
    const project = common.getProjectDir(settings, result.meta.id);
    expect(await fs.pathExists(npath.join(project.basePath, 'right', 'dataset.json'))).toBe(true);
    expect(await fs.pathExists(npath.join(project.basePath, 'left', 'dataset.json'))).toBe(true);
  });

  it('warns instead of refusing when a folder holds two reserved metadata attachments', async () => {
    // The dialog's "Metadata File (Optional)" picker is the only place the user can settle
    // this, and it opens only once beginMediaImport returns, so the import must survive.
    const payload = await common.beginMediaImport('/home/user/data/fmGateMultipleMetadata');

    expect(payload.metadataFileAbsPath).toBeUndefined();
    expect(payload.importWarnings).toEqual([
      'More than one metadata file was found in /home/user/data/fmGateMultipleMetadata.'
      + ' Keep one and try again.',
    ]);
  });

  it('leaves a plain folder\'s own metadata/ subdirectory alone', async () => {
    // Only exported dataset folders carry the archive contract. Applying it here would make
    // any dataset with a metadata/ directory of its own impossible to import.
    const payload = await common.beginMediaImport('/home/user/data/metadataSubdirectory');

    expect(payload.metadataFileAbsPath).toBeUndefined();
    expect(payload.importWarnings).toBeUndefined();
  });

  it('beginMediaImport image lists success', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    expect(payload.jsonConfig.originalBasePath).toBe('');
    expect(payload.jsonConfig.originalImageFiles).toEqual([
      '/home/user/data/imageLists/success/image3.png',
      '/home/user/data/imageLists/success/image2.png',
      '/home/user/data/imageLists/success/image4.png',
      '/home/user/data/imageLists/success/image1.png',
    ]);
    expect(payload.jsonConfig.name).toBe('success');
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    expect(final.originalImageFiles.length).toBe(4);
    expect(final.name).toBe('success');
    expect(final.imageListPath).toBe('/home/user/data/imageLists/success/image_list.txt');
    expect(final.originalBasePath).toBe('');
  });

  it('beginMediaImport image lists glob success', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/successGlob/image_list.txt',
    );
    expect(payload.jsonConfig.originalBasePath).toBe('');
    payload.globPattern = '2018*';
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const expectedImageFiles = [
      '/home/user/data/imageLists/successGlob/2018-image2.png',
      '/home/user/data/imageLists/successGlob/nested/2018-image1.png',
    ];
    expect(final.originalImageFiles).toEqual(expectedImageFiles);
    expect(final.originalBasePath).toBe('');
    const reload = await common.loadConfig(settings, final.id, urlMapper);
    expect(reload.originalImageFiles).toEqual(expectedImageFiles);
    expect(reload.imageListPath).toBe('/home/user/data/imageLists/successGlob/image_list.txt');
  });

  it('beginMediaImport image list fail empty relative', async () => {
    await expect(common.beginMediaImport(
      '/home/user/data/imageLists/failEmptyRelative/image_list.txt',
    )).rejects.toThrowError('Image from image list /home/user/data/imageLists/failEmptyRelative/image1.png was not found');
  });

  it('beginMediaImport image list fail empty absolute', async () => {
    await expect(common.beginMediaImport(
      '/home/user/data/imageLists/failEmptyAbsolute/name-not-important.txt',
    )).rejects.toThrowError('Image from image list /bad/path/image2.png was not found');
  });

  it('beginMediaImport image list fail empty text file', async () => {
    await expect(common.beginMediaImport(
      '/home/user/data/imageLists/failEmptyList/image_list.txt',
    )).rejects.toThrowError('No images in input image list');
  });

  it('beginMediaImport image list fail invalid mime', async () => {
    await expect(common.beginMediaImport(
      '/home/user/data/imageLists/failInvalidImageMIME/image_list.txt',
    )).rejects.toThrowError('Found non-image type data in image list file');
  });

  it('finds a species CSV beside the media without taking it for annotations', async () => {
    const list = '/home/user/data/imageLists/success/rockfish.species.csv';
    await fs.writeFile(list, 'Sebastes\n');
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    await fs.remove(list);
    expect(payload.speciesFileAbsPath).toBe(list);
    expect(payload.trackFileAbsPath).not.toBe(list);
  });

  it('reads the file in the species slot as a species list whatever its name', async () => {
    const list = '/home/user/data/ehu_species.csv';
    await fs.writeFile(list, 'Etelis\nEtelis carbunculus,:parent=Etelis\n');
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    payload.speciesFileAbsPath = list;

    const { meta } = await common.finalizeMediaImport(settings, payload);

    const config = await common.loadConfig(settings, meta.id, urlMapper);
    expect(config.customTypeStyling).toEqual({ Etelis: {}, 'Etelis carbunculus': {} });
    expect(config.typeHierarchy).toEqual({ 'Etelis carbunculus': 'Etelis' });
  });

  it('imports media with a species list as the annotation file and still has a track file', async () => {
    const list = '/home/user/data/rockfish.species.json';
    await fs.writeJSON(list, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 2, name: 'Sebastes melanops', supercategory: 'Sebastes' },
      ],
    });
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    payload.trackFileAbsPath = list;

    const { meta } = await common.finalizeMediaImport(settings, payload);

    // The list declares types but writes no annotations, so the dataset gets the empty
    // track file every later step expects, the same as an import with no annotation file.
    const annotations = await common.loadDetections(settings, meta.id);
    expect(Object.keys(annotations.tracks)).toEqual([]);
    const config = await common.loadConfig(settings, meta.id, urlMapper);
    expect(config.customTypeStyling).toEqual({ Sebastes: {}, 'Sebastes melanops': {} });
    expect(config.typeHierarchy).toEqual({ 'Sebastes melanops': 'Sebastes' });
  });

  it('imports media with a configuration file as the annotation file and still has a track file', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    payload.trackFileAbsPath = '/home/user/data/annotationImport/foreign.meta.json';

    const { meta } = await common.finalizeMediaImport(settings, payload);

    const annotations = await common.loadDetections(settings, meta.id);
    expect(Object.keys(annotations.tracks)).toEqual([]);
    const config = await common.loadConfig(settings, meta.id, urlMapper);
    expect(config.confidenceFilters).toStrictEqual({ default: 0.8 });
  });

  it('dataFileImport', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const annotations = await common.loadDetections(settings, final.id);
    expect(Object.keys(annotations.tracks)).toHaveLength(0);

    await common.dataFileImport(settings, final.id, '/home/user/data/annotationImport/dive.json');
    const annotations1 = await common.loadDetections(settings, final.id);
    expect(Object.keys(annotations1.tracks)).toHaveLength(1);

    await common.dataFileImport(settings, final.id, '/home/user/data/annotationImport/viame.csv');
    const annotations2 = await common.loadDetections(settings, final.id);
    console.log(annotations2);
    expect(Object.keys(annotations2.tracks)).toHaveLength(0);
    const meta = await common.loadConfig(settings, final.id, urlMapper);
    expect(meta.fps).toBe(32);

    await common.dataFileImport(settings, final.id, '/home/user/data/annotationImport/foreign.meta.json');
    const meta2 = await common.loadConfig(settings, final.id, urlMapper);
    expect(meta2.confidenceFilters).toStrictEqual({ default: 0.8 });
    expect(meta2.type).toBe('image-sequence'); // Ensure meta import cannot change immutable fields.
  });

  it('dataFileImport resolves datasetInfo from DIVE configuration imports', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const existingDatasetInfo = { cruise: '2403', sta_lat: '26.8195', year: '2024' };
    const importedDatasetInfo = { year: '2025', gfishsite_id: '2024TXN012' };

    await common.saveConfig(settings, final.id, { datasetInfo: existingDatasetInfo });
    await common.dataFileImport(
      settings,
      final.id,
      '/home/user/data/annotationImport/dataset-info.config.json',
    );
    const overwriteMeta = await common.loadConfig(settings, final.id, urlMapper);
    expect(overwriteMeta.datasetInfo).toStrictEqual(importedDatasetInfo);

    await common.saveConfig(settings, final.id, { datasetInfo: existingDatasetInfo });
    await common.dataFileImport(
      settings,
      final.id,
      '/home/user/data/annotationImport/dataset-info.config.json',
      true,
    );
    const additiveMeta = await common.loadConfig(settings, final.id, urlMapper);
    expect(additiveMeta.datasetInfo).toStrictEqual({
      ...existingDatasetInfo,
      ...importedDatasetInfo,
    });
  });

  it('dataFileImport config targeted at a multicam camera updates the base metadata', async () => {
    const basePayload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const baseRes = await common.finalizeMediaImport(settings, basePayload);
    const baseId = baseRes.meta.id;
    const cameraPayload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const cameraRes = await common.finalizeMediaImport(settings, cameraPayload);
    // Relocate the second project to be a camera subfolder of the first,
    // forming the `<base>/<camera>` composite layout of a multicam dataset.
    const projects = npath.join(settings.dataPath, ProjectsFolderName);
    await fs.move(
      npath.join(projects, cameraRes.meta.id),
      npath.join(projects, baseId, 'left'),
    );

    // Seed parent registration so a config import must not clobber it.
    const baseDir = common.getProjectDir(settings, baseId);
    const seededBase = await common.loadJsonConfig(baseDir.datasetFileAbsPath);
    seededBase.cameraHomographies = {
      'left::right': {
        AtoB: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
        BtoA: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      },
    };
    seededBase.cameraCorrespondences = {
      'left::right': [{
        imageA: 'left_0001.png',
        imageB: 'right_0001.png',
        frame: 1,
        enabled: true,
        source: 'manual',
        points: [{ id: 1, a: [0, 0], b: [1, 1] }],
      }],
    };
    seededBase.cameraTransformTypes = { 'left::right': 'similarity' };
    seededBase.cameraRegistrationSource = { model: 'seeded' };
    seededBase.typeHierarchy = { shark: 'fish' };
    await fs.writeJSON(baseDir.datasetFileAbsPath, seededBase);
    const cameraDir = common.getProjectDir(settings, `${baseId}/left`);
    const seededCamera = await common.loadJsonConfig(cameraDir.datasetFileAbsPath);
    seededCamera.typeHierarchy = { whale: 'mammal' };
    await fs.writeJSON(cameraDir.datasetFileAbsPath, seededCamera);

    await common.dataFileImport(
      settings,
      `${baseId}/left`,
      '/home/user/data/annotationImport/foreign.meta.withExtras.json',
    );
    // The camera's own metadata receives the full imported config,
    const cameraMeta = await common.loadConfig(settings, `${baseId}/left`, urlMapper);
    expect(cameraMeta.confidenceFilters).toStrictEqual({ default: 0.8 });
    expect(cameraMeta.imageEnhancements).toStrictEqual({ brightness: 1.1 });
    // Shared keys land on the base metadata the viewer reads,
    const baseMeta = await common.loadConfig(settings, baseId, urlMapper);
    expect(baseMeta.confidenceFilters).toStrictEqual({ default: 0.8 });
    expect(baseMeta.customTypeStyling).toStrictEqual({ fish: { color: 'green' } });
    // but per-camera enhancements and registration must stay untouched on the parent.
    expect(baseMeta.imageEnhancements).toBeUndefined();
    expect(baseMeta.cameraHomographies).toStrictEqual(seededBase.cameraHomographies);
    expect(baseMeta.cameraCorrespondences).toStrictEqual(seededBase.cameraCorrespondences);
    expect(baseMeta.cameraTransformTypes).toStrictEqual(seededBase.cameraTransformTypes);
    expect(baseMeta.cameraRegistrationSource).toStrictEqual(seededBase.cameraRegistrationSource);

    const hierarchyImport = '/home/user/output/multicam-hierarchy.json';
    await fs.writeJSON(hierarchyImport, { typeHierarchy: { shark: 'animal' } });
    const parentBeforeConflict = await fs.readFile(baseDir.datasetFileAbsPath, 'utf8');
    const cameraBeforeConflict = await fs.readFile(cameraDir.datasetFileAbsPath, 'utf8');
    await expect(common.dataFileImport(
      settings,
      `${baseId}/left`,
      hierarchyImport,
      true,
    )).rejects.toThrow(
      'Type hierarchy is invalid: conflicting parents for "shark": "fish" and "animal". '
      + 'No configuration was changed.',
    );
    expect(await fs.readFile(baseDir.datasetFileAbsPath, 'utf8')).toBe(parentBeforeConflict);
    expect(await fs.readFile(cameraDir.datasetFileAbsPath, 'utf8')).toBe(cameraBeforeConflict);

    await fs.writeJSON(hierarchyImport, { typeHierarchy: { tuna: 'fish' } });
    await common.dataFileImport(settings, `${baseId}/left`, hierarchyImport, true);
    const resolvedHierarchy = { shark: 'fish', tuna: 'fish' };
    expect((await common.loadConfig(settings, baseId, urlMapper)).typeHierarchy)
      .toEqual(resolvedHierarchy);
    expect((await common.loadConfig(settings, `${baseId}/left`, urlMapper)).typeHierarchy)
      .toEqual(resolvedHierarchy);
  });

  it('adds a species list to a multicam parent on an additive camera-scoped import', async () => {
    const basePayload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const baseRes = await common.finalizeMediaImport(settings, basePayload);
    const baseId = baseRes.meta.id;
    const cameraPayload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const cameraRes = await common.finalizeMediaImport(settings, cameraPayload);
    const projects = npath.join(settings.dataPath, ProjectsFolderName);
    await fs.move(
      npath.join(projects, cameraRes.meta.id),
      npath.join(projects, baseId, 'EO'),
    );
    const rockfish = '/home/user/output/rockfish.species.json';
    await fs.writeJSON(rockfish, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 2, name: 'Sebastes melanops', supercategory: 'Sebastes' },
        { id: 3, name: 'Sebastes flavidus', supercategory: 'Sebastes' },
        { id: 4, name: 'Anoplopoma fimbria' },
      ],
    });
    await common.dataFileImport(settings, baseId, rockfish);
    const rockfishHierarchy = {
      'Sebastes flavidus': 'Sebastes',
      'Sebastes melanops': 'Sebastes',
    };
    expect((await common.loadConfig(settings, baseId, urlMapper)).typeHierarchy)
      .toEqual(rockfishHierarchy);

    const extra = '/home/user/output/extra.species.json';
    await fs.writeJSON(extra, {
      categories: [
        { id: 1, name: 'Sebastes' },
        { id: 5, name: 'Sebastes caurinus', supercategory: 'Sebastes' },
      ],
    });
    await common.dataFileImport(settings, `${baseId}/EO`, extra, true);

    const merged = { ...rockfishHierarchy, 'Sebastes caurinus': 'Sebastes' };
    const declared = {
      Sebastes: {},
      'Sebastes melanops': {},
      'Sebastes flavidus': {},
      'Anoplopoma fimbria': {},
      'Sebastes caurinus': {},
    };
    const parent = await common.loadConfig(settings, baseId, urlMapper);
    expect(parent.typeHierarchy).toEqual(merged);
    expect(parent.customTypeStyling).toEqual(declared);
    const camera = await common.loadConfig(settings, `${baseId}/EO`, urlMapper);
    expect(camera.typeHierarchy).toEqual(merged);
    expect(camera.customTypeStyling).toEqual(declared);
  });

  it('saveConfig persists cameraRoles on the parent dataset and reloads them', async () => {
    const payload = await beginMultiCamImport({
      datasetName: 'camera_roles_multicam',
      defaultDisplay: 'left',
      sourceList: {
        left: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: '',
        },
        right: {
          sourcePath: '/home/user/data/imageSuccess',
          trackFile: '',
        },
      },
      type: 'image-sequence',
    });
    const { meta } = await common.finalizeMediaImport(settings, payload);
    const cameraRoles = { left: 'eo' as const, right: 'ir' as const };

    await common.saveConfig(settings, meta.id, { cameraRoles });

    const projectDir = common.getProjectDir(settings, meta.id);
    const onDisk = await fs.readJSON(projectDir.datasetFileAbsPath);
    expect(onDisk.cameraRoles).toEqual(cameraRoles);
    expect((await common.loadConfig(settings, meta.id, urlMapper)).cameraRoles)
      .toEqual(cameraRoles);

    await common.saveConfig(settings, `${meta.id}/left`, {
      cameraRoles: { left: 'uv', right: 'ir' },
    });
    const updatedRoles = { left: 'uv' as const, right: 'ir' as const };
    expect(await fs.readJSON(projectDir.datasetFileAbsPath)).toMatchObject({
      cameraRoles: updatedRoles,
    });
    const leftMeta = await fs.readJSON(
      common.getProjectDir(settings, `${meta.id}/left`).datasetFileAbsPath,
    );
    expect(leftMeta.cameraRoles).toBeUndefined();
    expect((await common.loadConfig(settings, meta.id, urlMapper)).cameraRoles)
      .toEqual(updatedRoles);
  });

  it('saveConfig writes per-camera registration files (pairs + points) and reloads them', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    // Directional key: rgb is left, ir is right.
    const cameraHomographies = {
      'rgb::ir': {
        AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
        BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
      },
    };
    const cameraCorrespondences: CameraObservations = {
      'rgb::ir': [{
        imageA: 'rgb_0001.png',
        imageB: 'ir_0001.png',
        frame: 1,
        enabled: true,
        source: 'manual',
        points: [
          { id: 1, a: [10, 20], b: [12, 22] },
          { id: 2, a: [30, 40], b: [33, 44] },
        ],
      }],
    };

    await common.saveConfig(settings, final.id, { cameraHomographies, cameraCorrespondences });

    // Persisted as a standalone per-camera file, named for the mapping it
    // carries (ir warps onto rgb): pairs labeled left/right, with each
    // observation's points laid out as leftX leftY rightX rightY. Never a
    // single all-pairs file.
    const projectDir = npath.join(settings.dataPath, 'DIVE_Projects', final.id);
    const registrationPath = npath.join(projectDir, 'ir_to_rgb_registration.json');
    expect(await fs.pathExists(registrationPath)).toBe(true);
    const registration = await fs.readJSON(registrationPath);
    // Self-identifies so parent-folder discovery recognizes it.
    expect(registration.type).toBe('dive-camera-registration');
    expect(registration.version).toBe(2);
    expect(registration.pairs).toStrictEqual([
      {
        left: 'rgb',
        right: 'ir',
        observations: [{
          frame: 1,
          imageLeft: 'rgb_0001.png',
          imageRight: 'ir_0001.png',
          enabled: true,
          source: 'manual',
          points: [[10, 20, 12, 22], [30, 40, 33, 44]],
        }],
        leftToRight: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
        rightToLeft: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
        // No explicit choice was saved, so persistence fills the default model.
        transformType: 'similarity',
      },
    ]);

    // Not embedded in dataset.json.
    const datasetPath = npath.join(projectDir, 'dataset.json');
    expect(await fs.pathExists(datasetPath)).toBe(true);
    expect(await fs.pathExists(npath.join(projectDir, 'meta.json'))).toBe(false);
    const meta = await fs.readJSON(datasetPath);
    expect(meta.cameraHomographies).toBeUndefined();
    expect(meta.cameraCorrespondences).toBeUndefined();
    expect(meta.cameraTransformTypes).toBeUndefined();

    // Rehydrated on load back into the in-app shapes.
    const reloaded = await common.loadConfig(settings, final.id, urlMapper);
    expect(reloaded.cameraHomographies).toStrictEqual(cameraHomographies);
    expect(reloaded.cameraCorrespondences).toStrictEqual(cameraCorrespondences);
    expect(reloaded.cameraTransformTypes).toStrictEqual({ 'rgb::ir': 'similarity' });
  });

  it('saveConfig persists a non-default transformType per pair and reloads it', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const cameraHomographies = {
      'rgb::ir': {
        AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
        BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
      },
    };
    const cameraTransformTypes = { 'rgb::ir': 'rigid' as const };

    await common.saveConfig(settings, final.id, { cameraHomographies, cameraTransformTypes });

    const projectDir = npath.join(settings.dataPath, 'DIVE_Projects', final.id);
    const registration = await fs.readJSON(npath.join(projectDir, 'ir_to_rgb_registration.json'));
    expect(registration.pairs[0].transformType).toBe('rigid');

    const reloaded = await common.loadConfig(settings, final.id, urlMapper);
    expect(reloaded.cameraTransformTypes).toStrictEqual(cameraTransformTypes);
  });

  describe('findParentFolderTransformFiles', () => {
    it('gives a file named calibration.json no special priority (self-identified only)', async () => {
      const found = await common.findParentFolderTransformFiles('/home/user/transformDiscovery/exactName');
      expect(found).toStrictEqual([
        npath.join('/home/user/transformDiscovery/exactName', 'aaa-stamped.json'),
        npath.join('/home/user/transformDiscovery/exactName', 'calibration.json'),
      ]);
    });

    it('finds marked files under any name, skipping unmarked and broken JSON', async () => {
      const found = await common.findParentFolderTransformFiles('/home/user/transformDiscovery/otherName');
      expect(found).toStrictEqual([
        npath.join('/home/user/transformDiscovery/otherName', 'z-transforms.json'),
      ]);
    });

    it('finds per-camera *_registration.json files, alphabetically', async () => {
      const found = await common.findParentFolderTransformFiles('/home/user/transformDiscovery/perCamera');
      expect(found).toStrictEqual([
        npath.join('/home/user/transformDiscovery/perCamera', 'ir_to_eo_registration.json'),
        npath.join('/home/user/transformDiscovery/perCamera', 'uv_to_eo_registration.json'),
      ]);
    });

    it('accepts a *_registration.json with pairs but no type; other names still need the type', async () => {
      const found = await common.findParentFolderTransformFiles('/home/user/transformDiscovery/untypedPerCamera');
      expect(found).toStrictEqual([
        npath.join('/home/user/transformDiscovery/untypedPerCamera', 'uv_to_eo_registration.json'),
      ]);
    });

    it('returns empty when no self-identified registration json exists', async () => {
      expect(await common.findParentFolderTransformFiles('/home/user/transformDiscovery/none')).toStrictEqual([]);
    });

    it('returns empty for a missing directory', async () => {
      expect(await common.findParentFolderTransformFiles('/home/user/doesNotExist')).toStrictEqual([]);
    });
  });

  it('fromRegistrationPairs derives a missing matrix direction by inversion', () => {
    const { homographies } = common.fromRegistrationPairs([{
      left: 'eo',
      right: 'ir',
      observations: [],
      leftToRight: null,
      rightToLeft: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
    }]);
    expect(homographies['eo::ir'].BtoA).toEqual([[1, 0, -5], [0, 1, 3], [0, 0, 1]]);
    expect(homographies['eo::ir'].AtoB[0][2]).toBeCloseTo(5);
    expect(homographies['eo::ir'].AtoB[1][2]).toBeCloseTo(-3);
  });

  it('fromRegistrationPairs keeps points but skips the matrix for singular input', () => {
    const { homographies, observations } = common.fromRegistrationPairs([{
      left: 'eo',
      right: 'ir',
      observations: [{
        imageLeft: 'eo_0001.jpg',
        imageRight: 'ir_0001.tif',
        source: 'kamera-solver',
        points: [[1, 2, 3, 4]],
      }],
      leftToRight: [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
      rightToLeft: null,
    }]);
    expect(homographies['eo::ir']).toBeUndefined();
    expect(observations['eo::ir']).toHaveLength(1);
    expect(observations['eo::ir'][0]).toMatchObject({
      imageA: 'eo_0001.jpg', imageB: 'ir_0001.tif', enabled: true, source: 'kamera-solver',
    });
    expect(observations['eo::ir'][0].points).toHaveLength(1);
  });

  it('saveConfig persists the registration source stamp and reloads it', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const cameraHomographies = {
      'rgb::ir': {
        AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
        BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
      },
    };
    const source = { model: 'colmap-2026-07-01', swathe: 'fl07_C' };

    await common.saveConfig(settings, final.id, {
      cameraHomographies,
      cameraRegistrationSource: source,
    });

    const projectDir = npath.join(settings.dataPath, 'DIVE_Projects', final.id);
    const registrationPath = npath.join(projectDir, 'ir_to_rgb_registration.json');
    expect((await fs.readJSON(registrationPath)).source).toStrictEqual(source);
    const reloaded = await common.loadConfig(settings, final.id, urlMapper);
    expect(reloaded.cameraRegistrationSource).toStrictEqual(source);

    // A save that doesn't mention the stamp leaves it alone.
    await common.saveConfig(settings, final.id, {
      cameraTransformTypes: { 'rgb::ir': 'rigid' },
    });
    expect((await fs.readJSON(registrationPath)).source).toStrictEqual(source);

    // An explicit null clears it.
    await common.saveConfig(settings, final.id, {
      cameraHomographies,
      cameraRegistrationSource: null,
    });
    expect('source' in (await fs.readJSON(registrationPath))).toBe(false);
  });

  it('merges per-camera registration files and flags disagreeing source stamps', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const projectDir = npath.join(settings.dataPath, 'DIVE_Projects', final.id);

    const irPair = {
      left: 'rgb', right: 'ir', observations: [], leftToRight: [[1, 0, 5], [0, 1, -3], [0, 0, 1]], rightToLeft: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
    };
    const uvPair = {
      left: 'rgb', right: 'uv', observations: [], leftToRight: [[1, 0, 8], [0, 1, 2], [0, 0, 1]], rightToLeft: [[1, 0, -8], [0, 1, -2], [0, 0, 1]],
    };
    await fs.writeJSON(npath.join(projectDir, 'ir_registration.json'), {
      version: 2, source: { producer: 'kamera', run: 'fl07' }, pairs: [irPair],
    });
    await fs.writeJSON(npath.join(projectDir, 'uv_registration.json'), {
      version: 2, source: { producer: 'kamera', run: 'fl09' }, pairs: [uvPair],
    });

    // Both pairs merge; the disagreeing stamps become a mixed composite so
    // the client can warn about a rig assembled from different generations.
    const mixed = await common.loadConfig(settings, final.id, urlMapper);
    expect(Object.keys(mixed.cameraHomographies ?? {}).sort()).toStrictEqual(['rgb::ir', 'rgb::uv']);
    expect(mixed.cameraRegistrationSource).toStrictEqual({
      mixed: true,
      files: {
        'ir_registration.json': { producer: 'kamera', run: 'fl07' },
        'uv_registration.json': { producer: 'kamera', run: 'fl09' },
      },
    });

    // Agreeing stamps stay a single plain stamp.
    await fs.writeJSON(npath.join(projectDir, 'uv_registration.json'), {
      version: 2, source: { producer: 'kamera', run: 'fl07' }, pairs: [uvPair],
    });
    const agreeing = await common.loadConfig(settings, final.id, urlMapper);
    expect(agreeing.cameraRegistrationSource).toStrictEqual({ producer: 'kamera', run: 'fl07' });

    // A save of the mixed set never stamps the per-camera files with the
    // composite (that would read as a unanimous rig on the next load).
    await fs.writeJSON(npath.join(projectDir, 'uv_registration.json'), {
      version: 2, source: { producer: 'kamera', run: 'fl09' }, pairs: [uvPair],
    });
    const beforeSave = await common.loadConfig(settings, final.id, urlMapper);
    await common.saveConfig(settings, final.id, {
      cameraHomographies: beforeSave.cameraHomographies,
      cameraRegistrationSource: beforeSave.cameraRegistrationSource,
    });
    expect('source' in (await fs.readJSON(npath.join(projectDir, 'ir_to_rgb_registration.json')))).toBe(false);
  });

  it('exportCameraRegistration writes a single per-camera file from the saved calibration', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    const cameraHomographies = {
      'rgb::ir': {
        AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
        BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
      },
      'rgb::uv': {
        AtoB: [[1, 0, 8], [0, 1, 2], [0, 0, 1]],
        BtoA: [[1, 0, -8], [0, 1, -2], [0, 0, 1]],
      },
    };
    const source = { producer: 'kamera', run: 'fl07' };
    await common.saveConfig(settings, final.id, {
      cameraHomographies,
      cameraRegistrationSource: source,
    });

    const destPath = '/home/user/output/ir_to_rgb_registration.json';
    await common.exportCameraRegistration(settings, final.id, destPath, 'ir');
    const exported = await fs.readJSON(destPath);
    // Self-identifies so parent-folder discovery recognizes it on re-import,
    // and carries only its own camera's pair plus the producer stamp.
    expect(exported.type).toBe('dive-camera-registration');
    expect(exported.source).toStrictEqual(source);
    expect(exported.pairs).toHaveLength(1);
    expect(exported.pairs[0].left).toBe('rgb');
    expect(exported.pairs[0].right).toBe('ir');
    expect(exported.pairs[0].leftToRight).toStrictEqual([[1, 0, 5], [0, 1, -3], [0, 0, 1]]);

    // A camera with no registration refuses.
    await expect(common.exportCameraRegistration(settings, final.id, '/home/user/output/nope.json', 'zz')).rejects.toThrow('no registration for camera');
  });

  it('importCameraRegistration merges an imported file over the saved calibration', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    await common.saveConfig(settings, final.id, {
      cameraHomographies: {
        'rgb::ir': {
          AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
          BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
        },
      },
      cameraRegistrationSource: { producer: 'kamera', run: 'fl07' },
    });

    // A per-camera file for a second camera merges in alongside the first.
    await fs.writeJSON('/home/user/output/uv_to_rgb_registration.json', {
      type: 'dive-camera-registration',
      version: 2,
      source: { producer: 'kamera', run: 'fl07' },
      pairs: [{
        left: 'rgb', right: 'uv', observations: [], leftToRight: [[1, 0, 8], [0, 1, 2], [0, 0, 1]], rightToLeft: [[1, 0, -8], [0, 1, -2], [0, 0, 1]],
      }],
    });
    const result = await common.importCameraRegistration(settings, final.id, '/home/user/output/uv_to_rgb_registration.json');
    expect(result).toStrictEqual({ cameras: ['rgb', 'uv'], pairCount: 1 });

    const reloaded = await common.loadConfig(settings, final.id, urlMapper);
    expect(Object.keys(reloaded.cameraHomographies ?? {}).sort()).toStrictEqual(['rgb::ir', 'rgb::uv']);
    // Agreeing stamps stay a single plain stamp, persisted into the files.
    expect(reloaded.cameraRegistrationSource).toStrictEqual({ producer: 'kamera', run: 'fl07' });
    const projectDir = npath.join(settings.dataPath, 'DIVE_Projects', final.id);
    expect(await fs.pathExists(npath.join(projectDir, 'uv_to_rgb_registration.json'))).toBe(true);

    // A malformed file refuses without touching the dataset.
    await fs.writeFile('/home/user/output/broken.json', '{not json');
    await expect(common.importCameraRegistration(settings, final.id, '/home/user/output/broken.json')).rejects.toThrow('not valid JSON');
    await fs.writeJSON('/home/user/output/nopairs.json', { calibrations: {} });
    await expect(common.importCameraRegistration(settings, final.id, '/home/user/output/nopairs.json')).rejects.toThrow('expected a "pairs" list');
  });

  it('importCameraRegistration scoped to a camera takes only that camera\'s pairs', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    await common.saveConfig(settings, final.id, {
      cameraHomographies: {
        'rgb::ir': {
          AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
          BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
        },
      },
    });

    // A file holding two pairs, imported scoped to uv: only the uv pair lands.
    await fs.writeJSON('/home/user/output/allpairs.json', {
      type: 'dive-camera-registration',
      version: 2,
      pairs: [
        {
          left: 'rgb', right: 'ir', observations: [], leftToRight: [[2, 0, 0], [0, 2, 0], [0, 0, 1]], rightToLeft: [[0.5, 0, 0], [0, 0.5, 0], [0, 0, 1]],
        },
        {
          left: 'rgb', right: 'uv', observations: [], leftToRight: [[1, 0, 8], [0, 1, 2], [0, 0, 1]], rightToLeft: [[1, 0, -8], [0, 1, -2], [0, 0, 1]],
        },
      ],
    });
    const scoped = await common.importCameraRegistration(settings, final.id, '/home/user/output/allpairs.json', { camera: 'uv' });
    expect(scoped).toStrictEqual({ cameras: ['rgb', 'uv'], pairCount: 1 });
    const merged = await common.loadConfig(settings, final.id, urlMapper);
    expect(Object.keys(merged.cameraHomographies ?? {}).sort()).toStrictEqual(['rgb::ir', 'rgb::uv']);
    // The scoped import left the existing ir pair untouched.
    expect(merged.cameraHomographies?.['rgb::ir'].AtoB).toStrictEqual([[1, 0, 5], [0, 1, -3], [0, 0, 1]]);

    // Re-importing scoped to ir replaces that pair while keeping uv.
    await common.importCameraRegistration(settings, final.id, '/home/user/output/allpairs.json', { camera: 'ir' });
    const replaced = await common.loadConfig(settings, final.id, urlMapper);
    expect(Object.keys(replaced.cameraHomographies ?? {}).sort()).toStrictEqual(['rgb::ir', 'rgb::uv']);
    expect(replaced.cameraHomographies?.['rgb::ir'].AtoB).toStrictEqual([[2, 0, 0], [0, 2, 0], [0, 0, 1]]);

    // Scoping to a camera the file doesn't name refuses.
    await expect(common.importCameraRegistration(settings, final.id, '/home/user/output/allpairs.json', { camera: 'zz' })).rejects.toThrow('no pairs for camera "zz"');
  });

  it('exportCameraRegistration never stamps exported files with a mixed composite', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    const final = res.meta;
    // A mixed composite stamp describes the assembled set, not any single
    // file; stamping an exported file with it would present a unanimous rig.
    await common.saveConfig(settings, final.id, {
      cameraHomographies: {
        'rgb::ir': {
          AtoB: [[1, 0, 5], [0, 1, -3], [0, 0, 1]],
          BtoA: [[1, 0, -5], [0, 1, 3], [0, 0, 1]],
        },
      },
      cameraRegistrationSource: {
        mixed: true,
        files: { 'ir_registration.json': { producer: 'kamera', run: 'fl07' } },
      },
    });

    const destPath = '/home/user/output/ir_to_rgb_registration.json';
    await common.exportCameraRegistration(settings, final.id, destPath, 'ir');
    expect('source' in (await fs.readJSON(destPath))).toBe(false);
  });

  it('exportCameraRegistration refuses when the dataset has no calibration', async () => {
    const payload = await common.beginMediaImport(
      '/home/user/data/imageLists/success/image_list.txt',
    );
    const res = await common.finalizeMediaImport(settings, payload);
    await expect(common.exportCameraRegistration(settings, res.meta.id, '/home/user/output/none.json', 'ir')).rejects.toThrow('no camera registration to export');
  });

  it('import with CSV annotations without specifying track file', async () => {
    const payload = await common.beginMediaImport('/home/user/data/imageSuccessWithAnnotations');
    payload.trackFileAbsPath = ''; //It returns null be default but users change it.
    payload.jsonConfig.fps = 12; // simulate user specify FPS action
    await common.finalizeMediaImport(settings, payload);
    const meta = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta.fps).toBe(12);
  });

  it('import with CSV annotations with specifying track file', async () => {
    const payload = await common.beginMediaImport('/home/user/data/imageSuccessWithAnnotations');
    payload.trackFileAbsPath = '/home/user/data/imageSuccessWithAnnotations/file1.csv';
    payload.jsonConfig.fps = 12; // simulate user specify FPS action
    await common.finalizeMediaImport(settings, payload);
    const meta = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta.fps).toBe(32);
  });

  it('import with user selected FPS > originalFPS', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.mp4');
    payload.jsonConfig.fps = 50; // above 30
    await common.finalizeMediaImport(settings, payload);
    const meta1 = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta1.fps).toBe(30);

    payload.jsonConfig.fps = -1; // above 30
    await common.finalizeMediaImport(settings, payload);
    const meta2 = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta2.fps).toBe(1);
  });

  it('importMedia video success', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.mp4');
    expect(payload.jsonConfig.name).toBe('video1');
    expect(payload.jsonConfig.originalImageFiles.length).toBe(0);
    expect(payload.jsonConfig.originalVideoFile).toBe('video1.mp4');
    expect(payload.jsonConfig.originalBasePath).toBe('/home/user/data/videoSuccess');
    expect(payload.jsonConfig.fps).toBe(5); // 5 is still the default
  });

  it('importMedia empty json file success', async () => {
    const payload = await common.beginMediaImport('/home/user/data/annotationEmptySuccess/video1.mp4');
    await common.finalizeMediaImport(settings, payload);
    const annotations = await common.loadDetections(settings, payload.jsonConfig.id);
    expect(annotations).toEqual(makeEmptyAnnotationFile());
  });

  it('importMedia include meta.json file ', async () => {
    const payload = await common.beginMediaImport('/home/user/data/metaJsonIncluded/video1.mp4');
    expect(payload.configFileAbsPath).toBe('/home/user/data/metaJsonIncluded/meta.json');
    await common.finalizeMediaImport(settings, payload);
    const tracks = await common.loadDetections(settings, payload.jsonConfig.id);
    const meta = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta?.customTypeStyling?.other.color).toBe('blue');
    expect(tracks).toEqual(makeEmptyAnnotationFile());
  });

  it('Export  meta.json file ', async () => {
    const payload = await common.beginMediaImport('/home/user/data/metaJsonIncluded/video1.mp4');
    expect(payload.configFileAbsPath).toBe('/home/user/data/metaJsonIncluded/meta.json');
    await common.finalizeMediaImport(settings, payload);
    const tracks = await common.loadDetections(settings, payload.jsonConfig.id);
    const meta = await common.loadConfig(settings, payload.jsonConfig.id, urlMapper);
    expect(meta?.customTypeStyling?.other.color).toBe('blue');
    expect(tracks).toEqual(makeEmptyAnnotationFile());
    await common.exportConfiguration(settings, { id: payload.jsonConfig.id, path: '/home/user/output/test.json' });
    const outputMeta = await fs.readJSON('/home/user/output/test.json');
    expect(outputMeta?.customTypeStyling?.other.color).toBe('blue');
  });

  it('importMedia various failure modes', async () => {
    await expect(common.beginMediaImport('/fake/path'))
      .rejects.toThrow('file or directory not found');
    await expect(common.beginMediaImport('/home/user/data/imageSuccess/foo.png'))
      .rejects.toThrow('chose image file for video import option');
    await expect(common.beginMediaImport('/home/user/data/videoSuccess/otherfile.txt'))
      .rejects.toThrow('No images in input image list');
    await expect(common.beginMediaImport('/home/user/data/videoSuccess/nomime'))
      .rejects.toThrow('could not determine video MIME');
  });
  it('import first CSV in list', async () => {
    const payload = await common.beginMediaImport('/home/user/data/multiCSV/video1.mp4');
    await common.finalizeMediaImport(settings, payload);
    const tracks = await common.loadDetections(settings, payload.jsonConfig.id);
    expect(tracks).toEqual(makeEmptyAnnotationFile());
  });

  it('importMedia video, has conversion file list', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.avi');
    const conversionArgs = await common.finalizeMediaImport(settings, payload);
    expect(conversionArgs.mediaList.length).toBeGreaterThan(0);
  });

  it('native playback replaces transcoding for a video that needs it', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.avi');
    payload.useNativePlayback = true;
    const { meta, mediaList } = await common.finalizeMediaImport(settings, payload);
    expect(mediaList).toEqual([]);
    expect(meta.useNativePlayback).toBe(true);
    expect(meta.transcodedVideoFile).toBe('');
    const loaded = await common.loadConfig(settings, meta.id, urlMapper);
    expect(loaded.nativeVideoPath).toBe('/home/user/data/videoSuccess/video1.avi');
    expect(loaded.videoUrl).toBe('');
  });

  it('native playback leaves browser-playable videos on the normal player', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.mp4');
    expect(payload.mediaConvertList).toEqual([]);
    payload.useNativePlayback = true;
    const { meta, mediaList } = await common.finalizeMediaImport(settings, payload);
    expect(mediaList).toEqual([]);
    expect(meta.useNativePlayback).toBeUndefined();
    const loaded = await common.loadConfig(settings, meta.id, urlMapper);
    expect(loaded.nativeVideoPath).toBeUndefined();
    expect(loaded.videoUrl).not.toBe('');
  });

  it('force transcoding wins over native playback', async () => {
    const payload = await common.beginMediaImport('/home/user/data/videoSuccess/video1.mp4');
    payload.useNativePlayback = true;
    payload.forceMediaTranscode = true;
    const { meta, mediaList } = await common.finalizeMediaImport(settings, payload);
    expect(mediaList.length).toBe(1);
    expect(meta.useNativePlayback).toBeUndefined();
  });

  it('check Dastset existence', async () => {
    await expect(common.checkDataset(settings, 'projectid3Bad')).rejects.toThrow('missing dataset json');
    await expect(common.checkDataset(settings, 'projectid5Bad')).rejects.toThrow('missing track json file');
    await expect(common.checkDataset(settings, 'missingFolder')).rejects.toThrow('missing project directory');
    await expect(common.checkDataset(settings, 'projectidMulticamMovedSource')).rejects.toThrow(
      'Dataset movedStereo does not contain source files at /home/user/data/movedStereo/left, /home/user/data/movedStereo/right',
    );
  });

  it('checkDataset does not create directories for missing datasets', async () => {
    await expect(common.checkDataset(settings, 'missingFolder')).rejects.toThrow();
    expect(fs.existsSync('/home/user/viamedata/DIVE_Projects/missingFolder')).toBe(false);
  });

  it('delete datasets', async () => {
    await expect(common.deleteDataset(settings, 'missingFolder')).resolves.toBe(true);
    let exists = fs.existsSync('/home/user/viamedata/DIVE_Projects/projectid5Bad');
    expect(exists).toBe(true);
    exists = fs.existsSync('/home/user/viamedata/DIVE_Projects/projectid6Delete');
    expect(exists).toBe(true);
    const deleted = await common.deleteDataset(settings, 'projectid6Delete');
    expect(deleted).toBe(true);
    exists = fs.existsSync('/home/user/viamedata/DIVE_Projects/projectid6Delete');
    expect(exists).toBe(false);
  });

  it('delete incomplete datasets', async () => {
    await expect(common.deleteDataset(settings, 'projectid3Bad')).resolves.toBe(true);
    expect(fs.existsSync('/home/user/viamedata/DIVE_Projects/projectid3Bad')).toBe(false);
    await expect(common.deleteDataset(settings, 'projectid5Bad')).resolves.toBe(true);
    expect(fs.existsSync('/home/user/viamedata/DIVE_Projects/projectid5Bad')).toBe(false);
  });

  it('delete rejects paths outside the projects folder', async () => {
    await expect(common.deleteDataset(settings, '../DIVE_Jobs')).rejects.toThrow('not a dataset directory');
    expect(fs.existsSync('/home/user/viamedata/DIVE_Jobs')).toBe(true);
  });

  it('delete keeps jobs output media that another dataset still uses', async () => {
    const output = '/home/user/viamedata/DIVE_Jobs_Output/shared';
    // The other dataset only names this folder on its camera, never on itself.
    await common.deleteDataset(settings, 'sharedOutputSingle');
    expect(fs.existsSync(output)).toBe(true);
    await common.deleteDataset(settings, 'sharedOutputMulti');
    expect(fs.existsSync(output)).toBe(false);
  });

  it('delete removes jobs output media nothing else uses', async () => {
    const output = '/home/user/viamedata/DIVE_Jobs_Output/shared';
    await common.deleteDataset(settings, 'sharedOutputMulti');
    expect(fs.existsSync(output)).toBe(true);
    await common.deleteDataset(settings, 'sharedOutputSingle');
    expect(fs.existsSync(output)).toBe(false);
  });

  it('delete keeps jobs output that only another multi-camera dataset names', async () => {
    const output = '/home/user/viamedata/DIVE_Jobs_Output/sharedCams';
    await common.deleteDataset(settings, 'sharedOutputMultiA');
    expect(fs.existsSync(output)).toBe(true);
    await common.deleteDataset(settings, 'sharedOutputMultiB');
    expect(fs.existsSync(output)).toBe(false);
  });

  it('delete keeps a jobs folder that sits inside media another dataset still uses', async () => {
    const nested = '/home/user/viamedata/DIVE_Jobs_Output/sharedParent/nested';
    const parent = '/home/user/viamedata/DIVE_Jobs_Output/sharedParent';
    await common.deleteDataset(settings, 'sharedOutputNested');
    expect(fs.existsSync(nested)).toBe(true);
    await common.deleteDataset(settings, 'sharedOutputParent');
    expect(fs.existsSync(parent)).toBe(false);
  });

  it('delete stereo dataset', async () => {
    let exists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset');
    let leftExists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset/left');
    expect(exists).toBe(true);
    expect(leftExists).toBe(true);
    let deleted = await common.deleteDataset(settings, 'stereoDataset/left');
    expect(deleted).toBe(true);
    leftExists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset/left');
    expect(leftExists).toBe(false);
    let rightExists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset/right');
    expect(rightExists).toBe(true);
    deleted = await common.deleteDataset(settings, 'stereoDataset');
    expect(deleted).toBe(true);
    rightExists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset/right');
    expect(rightExists).toBe(false);
    exists = fs.existsSync('/home/user/viamedata/DIVE_Projects/stereoDataset');
    expect(exists).toBe(false);
  });

  it('processing good Trained Pipeline folder', async () => {
    const trainingArgs: RunTraining = {
      type: JobType.RunTraining,
      datasetIds: ['randomID'],
      pipelineName: 'trainedPipelineName',
      trainingConfig: 'trainingConfig',
      annotatedFramesOnly: false,
    };
    const contents = await common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/goodTrainingJob/');
    expect(contents).toEqual(['detector.pipe', 'trained_detector.zip']);
    //Data should be moved out of the current folder
    const sourceFolder = fs.readdirSync('/home/user/viamedata/DIVE_Jobs/goodTrainingJob/trained_model');
    expect(sourceFolder.length).toBe(0);
    //Folders hould be created for new pipeline
    const pipelineFolder = '/home/user/viamedata/DIVE_Pipelines/trainedPipelineName';
    const exists = fs.existsSync(pipelineFolder);
    expect(exists).toBe(true);
    const folderContents = fs.readdirSync(pipelineFolder);
    expect(folderContents.length).toBe(2);
  });

  it('leaves the training monitor files in the job folder', async () => {
    const trainingArgs: RunTraining = {
      type: JobType.RunTraining,
      datasetIds: ['randomID'],
      pipelineName: 'monitoredPipelineName',
      trainingConfig: 'trainingConfig',
      annotatedFramesOnly: false,
    };
    const contents = await common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/monitoredTrainingJob/');
    expect(contents).toEqual(['detector.pipe', 'trained_detector.zip']);
    expect(fs.readdirSync('/home/user/viamedata/DIVE_Jobs/monitoredTrainingJob/trained_model').sort())
      .toEqual(['monitor.json', 'monitor.pid', 'monitor_status.log', 'train.log']);
    expect(fs.readdirSync('/home/user/viamedata/DIVE_Pipelines/monitoredPipelineName').sort())
      .toEqual(['detector.pipe', 'trained_detector.zip']);
  });

  it('processing bad Trained Pipeline folders', async () => {
    const trainingArgs: RunTraining = {
      type: JobType.RunTraining,
      datasetIds: ['randomID'],
      pipelineName: 'trainedBadPipelineName',
      trainingConfig: 'trainingConfig',
      annotatedFramesOnly: false,
    };
    await expect(common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/badTrainingJob/')).rejects.toThrow(
      'Path: /home/user/viamedata/DIVE_Jobs/badTrainingJob/trained_model does not exist',
    );
    await expect(common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/missingPipeTrainingJob/')).rejects.toThrow(
      'Could not located trained pipe file inside of /home/user/viamedata/DIVE_Jobs/missingPipeTrainingJob/trained_model',
    );
    expect(fs.existsSync('/home/user/viamedata/DIVE_Pipelines/trainedBadPipelineName')).toBe(false);
  });

  it('getPipelineList lists pipelines with Trained pipelines', async () => {
    const trainingArgs: RunTraining = {
      type: JobType.RunTraining,
      datasetIds: ['randomID'],
      pipelineName: 'trainedPipelineName',
      trainingConfig: 'trainingConfig',
      annotatedFramesOnly: false,
    };
    const contents = await common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/goodTrainingJob/');
    expect(contents).toEqual(['detector.pipe', 'trained_detector.zip']);
    //Data should be moved out of the current folder
    const sourceFolder = fs.readdirSync('/home/user/viamedata/DIVE_Jobs/goodTrainingJob/trained_model');
    expect(sourceFolder.length).toBe(0);
    //Folders hould be created for new pipeline
    const pipelineFolder = '/home/user/viamedata/DIVE_Pipelines/trainedPipelineName';
    const pipelineFolderExists = fs.existsSync(pipelineFolder);
    expect(pipelineFolderExists).toBe(true);

    const exists = await fs.pathExists(settings.viamePath);
    expect(exists).toBe(true);
    const pipes = await common.getPipelineList(settings);
    expect(pipes).toBeTruthy();
    expect(pipes.detector.pipes).toHaveLength(4);
    expect(pipes.tracker.pipes).toHaveLength(5);
    expect(pipes.utility.pipes).toHaveLength(4);
    expect(pipes.trained.pipes).toHaveLength(1);
    expect(pipes.trained.pipes[0].name).toBe('trainedPipelineName detector');
    // Training fixtures ship a .zip, not .weights/.ckpt/.pth — not ONNX-convertible.
    expect(pipes.trained.pipes[0].onnxConvertible).toBe(false);
  });

  it('getPipelineList lists both detector and tracker from one trained model', async () => {
    const trainingArgs: RunTraining = {
      type: JobType.RunTraining,
      datasetIds: ['randomID'],
      pipelineName: 'trainedPipelineName',
      trainingConfig: 'trainingConfig',
      annotatedFramesOnly: false,
    };
    await common.processTrainedPipeline(settings, trainingArgs, '/home/user/viamedata/DIVE_Jobs/detectorAndTrackerTrainingJob/');
    const pipes = await common.getPipelineList(settings);
    expect(pipes.trained.pipes).toHaveLength(2);
    expect(pipes.trained.pipes.map((p) => p.name)).toEqual([
      'trainedPipelineName detector',
      'trainedPipelineName tracker',
    ]);
    expect(pipes.trained.pipes.map((p) => npath.basename(p.pipe))).toEqual([
      'detector.pipe',
      'tracker.pipe',
    ]);
    expect(pipes.trained.pipes.every((p) => p.onnxConvertible === false)).toBe(true);
  });

  it('lists arbitrary imported pipelines with nested weights and skips incomplete imports', async () => {
    const folder = '/home/user/viamedata/DIVE_Pipelines/imported';
    await fs.outputFile(`${folder}/custom_local.pipe`, '# Custom pipeline');
    await fs.outputFile(`${folder}/second.pipe`, '# Another pipeline');
    await fs.outputFile(`${folder}/models/weights.onnx`, 'weights');
    await fs.outputFile('/home/user/viamedata/DIVE_Pipelines/.import-incomplete/custom.pipe', '');
    const pipes = await common.getPipelineList(settings);
    expect(pipes.trained.pipes.map((p) => p.name).sort()).toEqual(['imported custom_local', 'imported second']);
    // Nested models/weights.onnx does not count; conversion only accepts top-level weight files.
    expect(pipes.trained.pipes.every((p) => p.onnxConvertible === false)).toBe(true);
  });

  it('marks packs with top-level weight files as ONNX convertible', async () => {
    const folder = '/home/user/viamedata/DIVE_Pipelines/withWeights';
    await fs.outputFile(`${folder}/detector.pipe`, '# pipe');
    await fs.outputFile(`${folder}/model.pth`, 'weights');
    const pipes = await common.getPipelineList(settings);
    expect(pipes.trained.pipes).toEqual([
      expect.objectContaining({
        name: 'withWeights detector',
        onnxConvertible: true,
      }),
    ]);
  });

  it('lists arbitrary imported pipelines with nested weights and skips incomplete imports', async () => {
    const folder = '/home/user/viamedata/DIVE_Pipelines/imported';
    await fs.outputFile(`${folder}/custom_local.pipe`, '# Custom pipeline');
    await fs.outputFile(`${folder}/second.pipe`, '# Another pipeline');
    await fs.outputFile(`${folder}/models/weights.onnx`, 'weights');
    await fs.outputFile('/home/user/viamedata/DIVE_Pipelines/.import-incomplete/custom.pipe', '');
    const pipes = await common.getPipelineList(settings);
    expect(pipes.trained.pipes.map((p) => p.name).sort()).toEqual(['imported custom_local', 'imported second']);
  });

  it('Full Annotation Loading and Attributes Testing', async () => {
    for (let num = 0; num < testData.length; num += 1) {
      // eslint-disable-next-line no-await-in-loop
      const payload = await common.beginMediaImport(
        `/home/user/testPairs/test${num}`,
      );
      expect(payload.jsonConfig.originalImageFiles).toEqual([
        '1.png',
        '2.png',
        '3.png',
        '4.png',
        '5.png',
        '6.png',
        '7.png',
        '8.png',
        '9.png',
      ]);
      // eslint-disable-next-line no-await-in-loop
      const res = await common.finalizeMediaImport(settings, payload);
      const final = res.meta;
      expect(final.attributes).toEqual(testData[num][2]);
      // eslint-disable-next-line no-await-in-loop
      const tracks = await common.loadDetections(settings, final.id);
      const modifiedSource = {
        groups: {},
        tracks: testData[num][1],
        version: AnnotationsCurrentVersion,
      };
      expect(tracks).toEqual(modifiedSource);
    }
  });
});

describe('extractPipeMetadata diveParams', () => {
  const pipesDir = '/opt/viame/configs/pipelines';

  function mockPipes(files: Record<string, string>) {
    mockfs({
      [pipesDir]: files,
    });
  }

  it('updates an included DIVE_PARAM default from a bare wrapper assignment', async () => {
    mockPipes({
      'base.pipe': [
        'process foo',
        '  :: some_filter',
        '  :threshold = 0.5  # DIVE_PARAM ["Threshold", float]',
        '',
      ].join('\n'),
      'wrapper.pipe': [
        'include base.pipe',
        'process foo',
        '  :threshold = 0.9',
        '',
      ].join('\n'),
    });

    const metadata = await common.extractPipeMetadata(npath.join(pipesDir, 'wrapper.pipe'));
    const byKey = Object.fromEntries((metadata.diveParams ?? []).map((p) => [p.key, p]));

    expect(byKey['foo:threshold'].default).toBe('0.9');
    expect(byKey['foo:threshold'].label).toBe('Threshold');
    expect(byKey['foo:threshold'].type).toBe('float');
  });

  it('reads a declared name without changing the filename-derived one', async () => {
    mockPipes({
      'detector_fish_v2.pipe': [
        '# Description: finds fish',
        '# in video',
        '# Name: Reef Fish: v2',
        '# Input: IMAGE',
        '',
      ].join('\n'),
      'train_yolo.conf': '# Name: YOLO\n',
    });

    const metadata = await common.extractPipeMetadata(npath.join(pipesDir, 'detector_fish_v2.pipe'));
    expect(metadata.name).toBe('Reef Fish: v2');
    expect(metadata.description).toBe('finds fish in video');

    const { detector } = await common.getPipelineList(settings);
    expect(detector.pipes[0].name).toBe('fish v2');
    const { training } = await common.getTrainingConfigs(settings);
    expect(training.configs).toEqual([
      { name: 'train_yolo.conf', displayName: 'YOLO', description: undefined },
    ]);
  });

  it('does not create a UI param from a bare assignment alone', async () => {
    mockPipes({
      'detector_plain.pipe': [
        'process foo',
        '  :threshold = 0.9',
        '',
      ].join('\n'),
    });

    const metadata = await common.extractPipeMetadata(npath.join(pipesDir, 'detector_plain.pipe'));
    expect(metadata.diveParams).toEqual([]);
  });

  it('exposes the options of a choice DIVE_PARAM', async () => {
    mockPipes({
      'tracker_switch.pipe': [
        'process tracker',
        '  :: track_objects',
        '  :track_objects:type  bytetrack  # DIVE_PARAM ["Tracker", choice, bytetrack, srnn]',
        '',
      ].join('\n'),
    });

    const metadata = await common.extractPipeMetadata(npath.join(pipesDir, 'tracker_switch.pipe'));
    expect(metadata.diveParams).toEqual([expect.objectContaining({
      key: 'tracker:track_objects:type', label: 'Tracker', type: 'choice', type_props: ['bytetrack', 'srnn'], default: 'bytetrack',
    })]);
  });

  it('updates a same-file DIVE_PARAM default from a later bare assignment', async () => {
    mockPipes({
      'detector_thresh.pipe': [
        'process foo',
        '  :threshold = 0.5  # DIVE_PARAM ["Threshold", float]',
        '  :threshold = 0.2',
        '',
      ].join('\n'),
    });

    const metadata = await common.extractPipeMetadata(
      npath.join(pipesDir, 'detector_thresh.pipe'),
    );
    expect(metadata.diveParams).toHaveLength(1);
    expect(metadata.diveParams?.[0].default).toBe('0.2');
  });
});

describe('resumable training jobs', () => {
  const jobsDir = '/home/user/viamedata/DIVE_Jobs';
  const baseManifest = {
    key: 'key',
    command: 'viame train',
    jobType: 'training',
    title: 'fish detector',
    args: {
      type: JobType.RunTraining,
      datasetIds: ['datasetId'],
      pipelineName: 'fish detector',
      trainingConfig: 'train.conf',
      annotatedFramesOnly: false,
    },
    datasetIds: ['datasetId'],
    pid: 999999999,
    exitCode: null,
    startTime: new Date('2026-01-01T00:00:00Z'),
  };

  /* mock-fs cannot intercept writeFileSync on newer node, so job directories
   * are seeded through the mockfs() config instead of written at runtime */
  function jobDirConfig(
    name: string,
    manifestOverrides: Record<string, unknown>,
    files = ['deep_training', 'input_folder_list.txt', 'input_truth_list.txt'],
  ) {
    const entries: Record<string, string | Record<string, never>> = {};
    files.forEach((f) => {
      entries[f] = f.includes('.') ? '' : {};
    });
    entries['dive_job_manifest.json'] = JSON.stringify({
      ...baseManifest,
      workingDir: npath.join(jobsDir, name),
      ...manifestOverrides,
    });
    return entries;
  }

  function mockJobsFolder(jobs: Record<string, Record<string, string | Record<string, never>>>) {
    mockfs({
      '/home/user/viamedata': {
        DIVE_Jobs: jobs,
        DIVE_Projects: {},
      },
    });
  }

  it('finds interrupted runs with intermediate files, newest first', async () => {
    mockJobsFolder({
      crashed: jobDirConfig('crashed', { endTime: new Date('2026-01-01T01:00:00Z'), exitCode: 139 }),
      cancelled: jobDirConfig('cancelled', {
        startTime: new Date('2026-01-02T00:00:00Z'),
        endTime: new Date('2026-01-02T01:00:00Z'),
        exitCode: -1,
      }),
    });
    const found = await common.findResumableTrainingJobs(settings);
    expect(found.map((j) => j.workingDir)).toEqual([
      npath.join(jobsDir, 'cancelled'),
      npath.join(jobsDir, 'crashed'),
    ]);
  });

  it('excludes successful, still running, and stateless runs', async () => {
    mockJobsFolder({
      succeeded: jobDirConfig('succeeded', { endTime: new Date(), exitCode: 0 }),
      running: jobDirConfig('running', { pid: process.pid }),
      noTrainerState: jobDirConfig('noTrainerState', { endTime: new Date(), exitCode: 1 }, ['input_folder_list.txt', 'input_truth_list.txt']),
      interrupted: jobDirConfig('interrupted', { endTime: new Date(), exitCode: 1 }),
    });
    const found = await common.findResumableTrainingJobs(settings);
    expect(found.map((j) => j.workingDir)).toEqual([npath.join(jobsDir, 'interrupted')]);
  });

  it('excludes legacy successful runs with an emptied trained_model', async () => {
    mockJobsFolder({
      legacySuccess: jobDirConfig(
        'legacySuccess',
        {},
        ['deep_training', 'trained_model', 'input_folder_list.txt', 'input_truth_list.txt'],
      ),
      legacyInterrupted: jobDirConfig('legacyInterrupted', {}),
    });
    const found = await common.findResumableTrainingJobs(settings);
    expect(found.map((j) => j.workingDir)).toEqual([npath.join(jobsDir, 'legacyInterrupted')]);
  });

  it('reads a pipeline output conversion log and protects its directory from discard', async () => {
    const dir = npath.join(settings.dataPath, 'DIVE_Jobs_Output', 'converted');
    mockJobsFolder({});
    await fs.ensureDir(dir);
    await fs.writeFile(npath.join(dir, 'runlog.txt'), 'converted');
    expect((await common.readJobLog(settings, dir)).text).toBe('converted');
    await expect(common.discardResumableTraining(settings, dir)).rejects.toThrow('not a job working directory');
  });

  it('discard removes only job working directories', async () => {
    mockJobsFolder({
      discardMe: jobDirConfig('discardMe', { endTime: new Date(), exitCode: 1 }),
    });
    const dir = npath.join(jobsDir, 'discardMe');
    await common.discardResumableTraining(settings, dir);
    expect(fs.existsSync(dir)).toBe(false);
    await expect(common.discardResumableTraining(settings, '/home/user/viamedata/DIVE_Projects'))
      .rejects.toThrow('not a job working directory');
  });
});

describe('buildTrainingExitManifest', () => {
  const jobBase: DesktopJob = {
    key: 'key',
    command: 'viame train',
    jobType: 'training',
    title: 'fish detector',
    args: {
      type: JobType.RunTraining,
      datasetIds: ['datasetId'],
      pipelineName: 'fish detector',
      trainingConfig: 'train.conf',
      annotatedFramesOnly: false,
    },
    datasetIds: ['datasetId'],
    pid: 1234,
    workingDir: '/jobs/run',
    exitCode: null,
    startTime: new Date('2026-01-01T00:00:00Z'),
  };
  const endTime = new Date('2026-01-01T02:00:00Z');

  it('preserves cancel status over a null/signal process exit code', () => {
    const cancelTime = new Date('2026-01-01T01:30:00Z');
    const result = buildTrainingExitManifest(jobBase, null, endTime, {
      cancelledJob: true,
      exitCode: -1,
      endTime: cancelTime,
    });
    expect(result.cancelledJob).toBe(true);
    expect(result.exitCode).toBe(-1);
    expect(result.endTime).toEqual(cancelTime);
  });

  it('records the process exit code when the job was not cancelled', () => {
    const result = buildTrainingExitManifest(jobBase, 1, endTime, { exitCode: null });
    expect(result.cancelledJob).toBeUndefined();
    expect(result.exitCode).toBe(1);
    expect(result.endTime).toEqual(endTime);
  });
});

describe('frame metadata read path (source text loading)', () => {
  it('loads a single-camera reserved-name fallback as the shared attachment', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidFrameMetadata');
    expect(data.cameras).toEqual({});
    expect(data.shared?.name).toBe('frame-metadata.txt');
    expect(data.shared?.text).toContain('image_0001.jpg');
    expect(data.shared?.text).toContain('depth');
  });

  it('uses the selected metadata attachment without adding a reserved fallback', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMetadataAttachment');
    expect(data.cameras).toEqual({});
    expect(data.shared?.name).toBe('flight_log.csv');
    expect(data.shared?.text).toContain('image_0001.jpg,120');
  });

  it('reports more than one reserved-name fallback instead of merging them', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidFrameMetadataAmbiguous');
    expect(data).toEqual({
      shared: {
        name: 'Metadata File',
        error: 'More than one reserved-name metadata attachment is available.',
      },
      cameras: {},
    });
  });

  it('omits a camera whose only text file is not a declared sidecar', async () => {
    await expect(common.loadFrameMetadata(settings, 'projectidFrameMetadataNoSource'))
      .resolves.toEqual({ cameras: {} });
  });

  it('loads a sidecar that names double-extension media by full name', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidFrameMetadataDoubleExt');
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('photo.jpg.png');
  });

  it('loads a sidecar for duplicate image basenames without validating media keys', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidFrameMetadataDup');
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('image_0001.jpg');
  });

  it('returns a multicam shared root attachment once', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMulticamRootDedup');
    expect(data.cameras).toEqual({});
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('img_l1.jpg');
  });

  it('returns shared and camera-local multicam attachments at their own scopes', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMulticamSharedRoot');
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('img_r1.jpg');
    expect(data.cameras.left.name).toBe('left-local.csv');
    expect(data.cameras.left.text).toContain('other.jpg,999');
    expect(data.cameras.right).toBeUndefined();
  });

  it('keeps a camera-local reserved attachment beside an explicit shared one', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMulticamExplicitShared');
    expect(data.shared?.name).toBe('flight_log.csv');
    expect(data.shared?.text).toContain('img_l1.jpg,120');
    expect(data.cameras.right.name).toBe('frame_metadata.csv');
    expect(data.cameras.right.text).toContain('img_r1.jpg,300');
    expect(data.cameras.left).toBeUndefined();
  });

  it('resolves a multicam whose base path is an image list file, not a directory', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMulticamImageList');
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('img_l1.jpg,10');
    expect(data.cameras).toEqual({});
  });

  it('loads a single-camera video reserved-name fallback', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectid1VideoGood');
    expect(data.cameras).toEqual({});
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('2,30');
  });

  it('loads shared and camera-local multicamera video attachments', async () => {
    const data = await common.loadFrameMetadata(settings, 'projectidMulticamVideoMetadata');
    expect(data.shared?.name).toBe('frame_metadata.csv');
    expect(data.shared?.text).toContain('2,long-camera');
    expect(data.cameras.left.name).toBe('left-local.csv');
    expect(data.cameras.left.text).toContain('0,local');
    expect(data.cameras.right).toBeUndefined();
  });
});

describe('frame metadata discovery', () => {
  it('frameMetadataSourceDirectories returns the base path for a directory import', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '/data/set',
      originalImageFiles: ['img001.png'],
    })).toEqual([npath.resolve('/data/set')]);
  });

  it('frameMetadataSourceDirectories lists the image-list directory then the absolute image directory', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '',
      originalImageFiles: ['/imgs/a.png'],
      imageListPath: '/lists/list.txt',
    })).toEqual([npath.resolve('/lists'), npath.resolve('/imgs')]);
  });

  it('frameMetadataSourceDirectories lists every absolute image directory from image-list entries', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '',
      originalImageFiles: ['/imgs/a.png', '/extra/b.png', '/imgs/c.png'],
      imageListPath: '/lists/list.txt',
    })).toEqual([npath.resolve('/lists'), npath.resolve('/imgs'), npath.resolve('/extra')]);
  });

  it('frameMetadataSourceDirectories dedupes directories that resolve to the same path', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '/data',
      originalImageFiles: ['/data/a.png'],
      imageListPath: '/data/list.txt',
    })).toEqual([npath.resolve('/data')]);
  });

  it('frameMetadataSourceDirectories supports a video media directory', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '/data/video',
      originalVideoFile: 'movie.mp4',
    })).toEqual([npath.resolve('/data/video')]);
  });

  it('frameMetadataSourceDirectories ignores a relative first image (covered by the base path)', () => {
    expect(common.frameMetadataSourceDirectories({
      originalBasePath: '/base',
      originalImageFiles: ['sub/a.png'],
    })).toEqual([npath.resolve('/base')]);
  });
});

describe('frame metadata import gates', () => {
  it('picks the annotation CSV and leaves a declared frame metadata sidecar in place', async () => {
    // 'frame_metadata.csv' sorts first but is declared frame metadata: it must be skipped as a
    // track-file candidate and stay on disk for read-time discovery.
    const dir = '/home/user/data/fmGateMixed';
    const payload = await common.beginMediaImport(dir);
    expect(payload.trackFileAbsPath).toBe(npath.join(dir, 'zzz_annotations.csv'));
    expect(payload.metadataFileAbsPath).toBe(npath.join(dir, 'frame_metadata.csv'));
    expect(fs.existsSync(npath.join(dir, 'frame_metadata.csv'))).toBe(true);
  });

  it('leaves no track file when only a declared frame metadata sidecar is present', async () => {
    const payload = await common.beginMediaImport('/home/user/data/fmGateFrameMetadataOnly');
    expect(payload.trackFileAbsPath).toBeFalsy();
  });

  it('rejects an explicit import of a frame metadata file', async () => {
    await expect(common.ingestDataFiles(
      settings,
      'projectid1',
      ['/home/user/data/fmGateExplicit/frame_metadata.csv'],
    )).rejects.toThrow(/frame metadata file/);
  });

  it('hints at the rename convention when a plain frame-metadata-shaped CSV fails VIAME import', async () => {
    await expect(common.ingestDataFiles(
      settings,
      'projectid1',
      ['/home/user/data/fmGateViameFail/nav.csv'],
    )).rejects.toThrow(/rename it to frame-metadata\.csv/);
  });
});

describe('annotation file durability', () => {
  const projectId = 'projectidTwoResults';
  const base = npath.join(settings.dataPath, 'DIVE_Projects', projectId);
  const auxiliary = npath.join(base, 'auxiliary');
  const upsertTrack = (id: number, frame: number) => ({
    tracks: { upsert: [JSON.parse(trackFileFixture(id, frame)).tracks[id]], delete: [] },
    groups: { upsert: [], delete: [] },
  });
  const trackIds = async () => Object.keys((await common.loadDetections(settings, projectId)).tracks).sort();

  it('loads the most recently written track file when several exist', async () => {
    expect(await trackIds()).toEqual(['2']);
  });

  it('refuses to open an empty track file and points at the retired copies', async () => {
    await expect(common.loadDetections(settings, 'projectidEmptyResult'))
      .rejects.toThrow(/result_truncated\.json is empty[\s\S]*auxiliary/);
  });

  it('keeps the previous track file when the new one cannot be written', async () => {
    const before = (await fs.readdir(base)).sort();
    const noSpace = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    const writeFile = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(noSpace);
    try {
      await expect(common.saveDetections(settings, projectId, upsertTrack(3, 3)))
        .rejects.toThrow('ENOSPC');
    } finally {
      writeFile.mockRestore();
    }
    // Nothing retired, no temporary file left behind, previous annotations still load.
    expect((await fs.readdir(base)).sort()).toEqual(before);
    expect(await trackIds()).toEqual(['2']);
    expect(await fs.readFile(npath.join(auxiliary, 'result_a.json'), 'utf-8')).toBe('old retired copy');
  });

  it('writes one chronologically named track file and retires every other one', async () => {
    await common.saveDetections(settings, projectId, upsertTrack(3, 3));

    const names = await fs.readdir(base);
    const results = names.filter((name) => /^result.*\.json$/.test(name));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatch(/^result_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.\d{3}\.json$/);
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(await trackIds()).toEqual(['2', '3']);

    const retired = (await fs.readdir(auxiliary)).sort();
    expect(retired).toHaveLength(3);
    expect(retired).toContain('result_b.json');
    // The retired copy already named result_a.json is not overwritten.
    expect(await fs.readFile(npath.join(auxiliary, 'result_a.json'), 'utf-8')).toBe('old retired copy');
    const renamed = retired.find((name) => /^result_a_retired_\d+\.json$/.test(name));
    expect(renamed).toBeDefined();
    expect(await fs.readFile(npath.join(auxiliary, renamed as string), 'utf-8')).toBe(trackFileFixture(1, 1));
  });

  it('writes dataset.json without leaving a temporary file', async () => {
    await common.saveConfig(settings, projectId, { confidenceFilters: { default: 0.5 } });
    const names = await fs.readdir(base);
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect((await fs.readJSON(npath.join(base, 'dataset.json'))).confidenceFilters).toEqual({ default: 0.5 });
  });

  it('lists every saved version as a revision and loads one by its save time', async () => {
    await common.saveDetections(settings, projectId, upsertTrack(3, 3));
    // One live result file plus the three retired copies.
    const revisions = await common.listRevisions(settings, projectId);
    expect(revisions).toHaveLength(4);
    expect(revisions.filter((item) => item.current)).toHaveLength(1);
    expect(revisions[0].current).toBe(true);
    expect(revisions[0].fileName).toMatch(/^result_\d{4}-/);
    const times = revisions.map((item) => item.revision);
    expect(times).toEqual([...times].sort((x, y) => y - x));

    const newest = await common.loadRevision(settings, projectId, revisions[0].revision);
    expect(Object.keys(newest.tracks).sort()).toEqual(['2', '3']);
    // A revision older than every saved version falls back to the oldest one.
    await expect(common.loadRevision(settings, projectId, 0)).resolves.toBeDefined();
  });

  it('restores a past revision as a new version and keeps the history', async () => {
    const before = await common.listRevisions(settings, projectId);
    const oldest = before[before.length - 1];
    await common.restoreRevision(settings, projectId, oldest.revision);

    expect(await trackIds()).toEqual(['1']);
    const after = await common.listRevisions(settings, projectId);
    expect(after).toHaveLength(before.length + 1);
    // Restoring what is already newest changes nothing.
    await common.restoreRevision(settings, projectId, after[0].revision);
    expect(await common.listRevisions(settings, projectId)).toHaveLength(after.length);
  });

  it('clones a past revision into a new dataset without the history', async () => {
    const before = await common.listRevisions(settings, projectId);
    const oldest = before[before.length - 1];
    const meta = await common.cloneRevision(settings, projectId, oldest.revision, 'My Clone');

    expect(meta.id).not.toBe(projectId);
    expect(meta.name).toBe('My Clone');
    const cloneBase = npath.join(settings.dataPath, 'DIVE_Projects', meta.id);
    expect((await fs.readJSON(npath.join(cloneBase, 'dataset.json'))).name).toBe('My Clone');
    expect(Object.keys((await common.loadDetections(settings, meta.id)).tracks)).toEqual(['1']);
    expect(await common.listRevisions(settings, meta.id)).toHaveLength(1);
    // The original is untouched.
    expect(await trackIds()).toEqual(['2']);
    expect(await common.listRevisions(settings, projectId)).toHaveLength(before.length);
    await expect(common.cloneRevision(settings, projectId, 0, '  ')).rejects.toThrow(/name/);
  });
});

describe('multi-camera revisions', () => {
  const projectId = 'projectidMultiRevisions';
  const ids = async (datasetId: string) => Object.keys(
    (await common.loadDetections(settings, datasetId)).tracks,
  ).sort();

  it('merges every camera\'s saved versions into one history, newest first', async () => {
    const revisions = await common.listRevisions(settings, projectId);
    expect(revisions.map((item) => item.fileName)).toEqual([
      'left/result_new.json', 'right/result_only.json', 'left/result_old.json',
    ]);
    expect(revisions.map((item) => item.current)).toEqual([true, false, false]);
  });

  it('shows each camera as it was at a revision', async () => {
    const [, middle] = await common.listRevisions(settings, projectId);
    const left = await common.loadRevision(settings, `${projectId}/left`, middle.revision);
    const right = await common.loadRevision(settings, `${projectId}/right`, middle.revision);
    expect(Object.keys(left.tracks)).toEqual(['1']);
    expect(Object.keys(right.tracks)).toEqual(['5']);
  });

  it('restores every camera to a revision and keeps each camera\'s history', async () => {
    const [, middle] = await common.listRevisions(settings, projectId);
    await common.restoreRevision(settings, projectId, middle.revision);
    expect(await ids(`${projectId}/left`)).toEqual(['1']);
    expect(await ids(`${projectId}/right`)).toEqual(['5']);
    expect(await common.listRevisions(settings, projectId)).toHaveLength(4);
  });

  it('leaves every camera unchanged when a later camera cannot be written', async () => {
    const track = JSON.parse(trackFileFixture(7, 3)).tracks[7];
    await common.saveDetections(settings, `${projectId}/right`, {
      tracks: { upsert: [track], delete: [] },
      groups: { upsert: [], delete: [] },
    });
    // Neither camera is on this moment's version, so the restore has to write both.
    const middle = (await common.listRevisions(settings, projectId))
      .find((item) => item.fileName === 'right/result_only.json');
    expect(middle).toBeDefined();

    const noSpace = Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    const rightBase = npath.join(settings.dataPath, 'DIVE_Projects', projectId, 'right');
    const realWrite = fs.writeFile.bind(fs) as (...args: unknown[]) => Promise<void>;
    const writeFile = vi.spyOn(fs, 'writeFile').mockImplementation(((...args: unknown[]) => {
      const target = String(args[0]);
      return target.startsWith(rightBase) ? Promise.reject(noSpace) : realWrite(...args);
    }) as never);
    try {
      await expect(common.restoreRevision(settings, projectId, (middle as { revision: number }).revision))
        .rejects.toThrow('ENOSPC');
    } finally {
      writeFile.mockRestore();
    }
    expect(await ids(`${projectId}/left`)).toEqual(['2']);
    expect(await ids(`${projectId}/right`)).toEqual(['5', '7']);
    const leftNames = await fs.readdir(npath.join(settings.dataPath, 'DIVE_Projects', projectId, 'left'));
    expect(leftNames.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('clones every camera at a revision', async () => {
    const [, middle] = await common.listRevisions(settings, projectId);
    const meta = await common.cloneRevision(settings, projectId, middle.revision, 'Multi Clone');
    expect(await ids(`${meta.id}/left`)).toEqual(['1']);
    expect(await ids(`${meta.id}/right`)).toEqual(['5']);
    expect(await ids(`${projectId}/left`)).toEqual(['2']);
  });
});

describe('scoring results and sources', () => {
  const projectDir = '/home/user/viamedata/DIVE_Projects/projectidScoring';

  it('listScoringResults summarizes readable result files and skips broken ones', async () => {
    const warn = vi.spyOn(globalThis.console, 'warn').mockImplementation(() => undefined);
    const results = await common.listScoringResults(settings, 'projectidScoring');
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('scoring_2026-01-02_03-04-05.000.json');
    expect(results[0].datasetId).toBe('projectidScoring');
    expect(results[0].title).toBe('current vs old');
    expect(results[0].pairs).toEqual(scoringResultFixture.pairs);
    expect(results[0].headline.precision).toBe(0.5);
    expect(results[0]).not.toHaveProperty('metrics');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('listScoringResults without a dataset gathers every project newest first', async () => {
    const warn = vi.spyOn(globalThis.console, 'warn').mockImplementation(() => undefined);
    const results = await common.listScoringResults(settings);
    expect(results.map((r) => [r.id, r.datasetId])).toEqual([
      ['scoring_2026-01-02_03-04-05.000.json', 'projectidScoring'],
      ['scoring_2025-12-31_00-00-00.000.json', 'projectidScoring2'],
    ]);
    expect(results[1].pairs).toHaveLength(2);
    expect(results[1].headline.precision).toBe(0.25);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('loadScoringResult returns the file with its basename as id', async () => {
    const result = await common.loadScoringResult(
      settings,
      'projectidScoring',
      'scoring_2026-01-02_03-04-05.000.json',
    );
    expect(result.id).toBe('scoring_2026-01-02_03-04-05.000.json');
    expect(result.metrics.per_class).toEqual({ shark: { precision: 0.5 } });
    expect(result.pairs[0].truth.file).toBe(`${projectDir}/auxiliary/result_old.json`);
  });

  it('deleteScoringResult rejects ids that are not result files inside auxiliary', async () => {
    await expect(common.deleteScoringResult(settings, 'projectidScoring', '../result_current.json'))
      .rejects.toThrow('not a scoring result id');
    await expect(common.deleteScoringResult(settings, 'projectidScoring', 'scoring_../dataset.json'))
      .rejects.toThrow('not a scoring result id');
    await expect(common.deleteScoringResult(settings, 'projectidScoring', 'result_old.json'))
      .rejects.toThrow('not a scoring result id');
    expect(fs.existsSync(`${projectDir}/result_current.json`)).toBe(true);
    expect(fs.existsSync(`${projectDir}/auxiliary/result_old.json`)).toBe(true);

    await common.deleteScoringResult(settings, 'projectidScoring', 'scoring_2026-01-02_03-04-05.000.json');
    expect(fs.existsSync(`${projectDir}/auxiliary/scoring_2026-01-02_03-04-05.000.json`)).toBe(false);
  });

  it('listScoringSources lists rotated and imported annotation files newest first', async () => {
    const options = await common.listScoringSources(settings, 'projectidScoring');
    expect(options.sets).toEqual([]);
    expect(options.revisions).toEqual([]);
    expect(options.files.map((f) => f.name)).toEqual(['imported_annotations.csv', 'result_old.json']);
    expect(options.files[1]).toEqual({
      path: `${projectDir}/auxiliary/result_old.json`,
      name: 'result_old.json',
      modified: '2026-01-01T00:00:00.000Z',
    });
  });

  it('listScoringDatasets reports every loadable project', async () => {
    const datasets = await common.listScoringDatasets(settings);
    expect(datasets).toContainEqual({ id: 'projectidScoring', name: 'Scoring Project', type: 'image-sequence' });
    expect(datasets.find((d) => d.id === 'projectid2Bad')).toBeUndefined();
  });

  it('exportScoringSourceCsv writes current annotations, a rotated json, or copies a csv', async () => {
    const current = '/home/user/output/current.csv';
    await common.exportScoringSourceCsv(settings, { datasetId: 'projectidScoring' }, current);
    expect(await fs.readFile(current, 'utf-8')).toContain('shark');

    const rotated = '/home/user/output/rotated.csv';
    await common.exportScoringSourceCsv(settings, {
      datasetId: 'projectidScoring',
      file: `${projectDir}/auxiliary/result_old.json`,
    }, rotated);
    expect(await fs.readFile(rotated, 'utf-8')).toContain('shark');

    const copied = '/home/user/output/copied.csv';
    await common.exportScoringSourceCsv(settings, {
      datasetId: 'projectidScoring',
      file: `${projectDir}/auxiliary/imported_annotations.csv`,
    }, copied);
    expect(await fs.readFile(copied, 'utf-8')).toBe(emptyCsvString);

    await expect(common.exportScoringSourceCsv(settings, {
      datasetId: 'projectidScoring',
      file: `${projectDir}/auxiliary/flight_log.txt`,
    }, '/home/user/output/bad.csv')).rejects.toThrow('not a CSV or JSON');
  });
});

afterEach(() => {
  mockfs.restore();
});
