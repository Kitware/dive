/**
 * Desktop (Electron) fixtures: IPC channel answers, local-server HTTP routes and seeded
 * localStorage. Everything is fixed so captures are identical run to run.
 */
import type { Page } from '@playwright/test';

import type { IpcRoutes, DesktopBridgeOptions } from '../lib/desktopBridge';
import type { MockRoutes } from '../lib/mockApi';
import { raw } from '../lib/mockApi';
import { DESKTOP_SERVER } from '../lib/desktopBridge';
import { pipelines, trainingConfigs } from './web';
import { datasetMeta as webDatasetMeta, frame, tracks } from './annotator';

export const APP_VERSION = '1.0.0';

export const settings = {
  version: 1,
  viamePath: '/opt/noaa/viame',
  dataPath: '/home/parity/VIAME_DATA',
  readonlyMode: false,
  overrides: {},
};

const T = 'Thu Jan 15 2026 12:00:00 GMT+0000 (Coordinated Universal Time)';

function recent(id: string, name: string, type: string, fps: number, extra: Record<string, unknown> = {}) {
  return {
    version: 1,
    type,
    id,
    fps,
    name,
    createdAt: T,
    accessedAt: T,
    originalBasePath: `/home/parity/data/${name}`,
    originalVideoFile: type === 'video' ? `${name}.mp4` : '',
    imageListPath: '',
    transcodedVideoFile: '',
    subType: null,
    cameraNumber: 1,
    ...extra,
  };
}

export const recents = [
  recent('reef_video_01_abc123', 'reef_video_01', 'video', 10),
  recent('transect_images_def456', 'transect_images', 'image-sequence', 1),
  recent('stereo_pair_ghi789', 'stereo_pair', 'multi', 5, { cameraNumber: 2, subType: 'stereo' }),
  recent('broken_dataset_zzz000', 'broken_dataset', 'image-sequence', 1, { error: 'Dataset folder not found' }),
];

export const desktopOptions: DesktopBridgeOptions = {
  appVersion: APP_VERSION,
  localStorage: {
    'desktop.settings': settings,
    'desktop.currentVersion': APP_VERSION,
    'desktop.recent': recents,
  },
  appPaths: { home: '/home/parity', documents: '/home/parity/Documents' },
};

export const ipcRoutes: IpcRoutes = {
  'default-settings': settings,
  // The backend's scan of dataPath; the store drops recents it doesn't return.
  'autodiscover-data': recents,
  'validate-settings': true,
  'get-pipeline-list': pipelines,
  'get-training-configs': trainingConfigs,
  'nvidia-smi': { output: null, exitCode: 0, error: '' },
  'list-scoring-results': [],
  'list-scoring-datasets': [],
  'list-scoring-sources': [],
  'list-resumable-training': [],
  'video-search-installed': false,
  'video-search-list-indexes': [],
  'stereo-is-enabled': false,
  'segmentation-sam3-installed': false,
  'load-global-style-settings': null,
  'desktop:cli-open-pending': null,
  'desktop:get-viame-version': '0.23.6',
  'dataset-has-calibration-file': false,
  'desktop:addons-list': {
    installDir: '/opt/noaa/viame',
    catalogSource: 'bundled',
    installerAvailable: true,
    readOnly: false,
    job: null,
    addons: [
      ['Default Fish Models', 'Fish detectors and trackers', 'installed', []],
      ['Sea Lion Models', 'Steller sea lion detection', 'not installed', []],
      ['Motion Detection', 'Background-subtraction proposals', 'not installed', ['Default Fish Models']],
      ['ONNX Runtime', 'GPU inference backend', 'unknown', []],
    ].map(([name, description, status, requires]) => ({
      name,
      description,
      status,
      requires,
      url: `https://example.invalid/${String(name).replace(/ /g, '_')}.zip`,
      marker: `configs/pipelines/${String(name).replace(/ /g, '_')}.pipe`,
    })),
  },
};

/** The image-sequence dataset opened in desktop viewer scenarios (same tracks as web). */
export const viewerDatasetId = 'transect_images_def456';
const serverBase = `http://${DESKTOP_SERVER.address}:${DESKTOP_SERVER.port}/api`;
const frameFiles = [0, 1, 2].map((n) => `frame_${String(n).padStart(4, '0')}.png`);

export const viewerMeta = {
  ...recents[1],
  ...webDatasetMeta,
  id: viewerDatasetId,
  name: 'transect_images',
  version: 1,
  originalFps: 1,
  originalImageFiles: frameFiles,
  transcodedImageFiles: [],
  imageData: frameFiles.map((filename) => ({
    url: `${serverBase}/media?path=${encodeURIComponent(`/home/parity/data/transect_images/${filename}`)}`,
    filename,
  })),
  videoUrl: undefined,
  multiCam: null,
  multiCamMedia: null,
};

export const httpRoutes: MockRoutes = {
  [`GET dataset/${viewerDatasetId}/meta`]: viewerMeta,
  [`POST dataset/${viewerDatasetId}/meta`]: {},
  'GET media': ({ query }: { query: URLSearchParams }) => {
    const n = /frame_(\d+)/.exec(query.get('path') ?? '');
    return raw(frame(n ? Number(n[1]) % 3 : 0), 'image/png');
  },
};

export const viewerIpcRoutes: IpcRoutes = {
  'load-detections': {
    version: 2,
    tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
    groups: {},
  },
  'list-revisions': [],
  'load-frame-metadata': { cameras: {} },
  'get-dataset-calibration': null,
  'get-last-calibration': null,
};

type DesktopParity = {
  desktop: (a: { ipc: IpcRoutes; http?: MockRoutes; options?: DesktopBridgeOptions }) => Promise<unknown>;
};

/** Open a desktop page (`recent`, `settings`, ...) as a fresh document. */
export async function openDesktop(
  page: Page,
  parity: DesktopParity,
  route: string,
  extra: { ipc?: IpcRoutes; http?: MockRoutes } = {},
) {
  await parity.desktop({
    ipc: { ...ipcRoutes, ...viewerIpcRoutes, ...(extra.ipc ?? {}) },
    http: { ...(extra.http ?? {}), ...httpRoutes },
    options: desktopOptions,
  });
  await page.goto(`/desktop.html#/${route.replace(/^[#/]+/, '')}`);
}

/**
 * A two-camera (left/right) image-sequence dataset for the multicam viewer. Each camera
 * reuses the single-camera frames; the per-camera metadata lives at `<id>/<camera>`.
 */
export const multicamDatasetId = 'reef_stereo_ghi789';
const cameraNames = ['left', 'right'];
const cameraMeta = (camera: string) => ({
  ...viewerMeta,
  id: `${multicamDatasetId}/${camera}`,
  name: camera,
});

export const multicamMeta = {
  ...viewerMeta,
  id: multicamDatasetId,
  name: 'reef_stereo',
  multiCam: {
    cameras: Object.fromEntries(cameraNames.map((camera) => [camera, {
      type: 'image-sequence',
      originalBasePath: `/home/parity/data/reef_stereo/${camera}`,
      originalImageFiles: frameFiles,
      transcodedImageFiles: [],
    }])),
    cameraOrder: cameraNames,
    defaultDisplay: 'left',
  },
  multiCamMedia: {
    cameras: Object.fromEntries(cameraNames.map((camera) => [camera, {
      type: 'image-sequence',
      imageData: viewerMeta.imageData,
      videoUrl: '',
    }])),
    defaultDisplay: 'left',
    cameraOrder: cameraNames,
  },
};

export const multicamHttpRoutes: MockRoutes = {
  ...Object.fromEntries(cameraNames.map((camera) => [
    `GET dataset/${multicamDatasetId}/${camera}/meta`, cameraMeta(camera),
  ])),
  [`GET dataset/${multicamDatasetId}/meta`]: multicamMeta,
};

/** What `import-media` answers for a picked image-sequence folder (desktop import dialog). */
export function importResponse(name: string, files = frameFiles) {
  return {
    jsonConfig: {
      version: 1,
      name,
      type: 'image-sequence',
      fps: 1,
      originalFps: 1,
      originalBasePath: `/home/parity/data/${name}`,
      originalImageFiles: files,
      transcodedImageFiles: [],
      originalVideoFile: '',
      transcodedVideoFile: '',
      multiCam: null,
      subType: null,
      confidenceFilters: { default: 0.1 },
    },
    globPattern: '',
    mediaConvertList: [],
    trackFileAbsPath: '',
    multiCamTrackFiles: null,
    forceMediaTranscode: false,
    useNativePlayback: false,
    importWarnings: [],
  };
}
