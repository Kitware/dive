/**
 * Fixtures for the annotation viewer: a 3-frame image-sequence dataset with generated
 * (deterministic) frames and a handful of tracks across two types.
 */
import { PNG } from 'pngjs';

import { raw } from '../lib/mockApi';
import type { MockRoutes } from '../lib/mockApi';
import { childFolders, loggedInRoutes } from './web';

export const dataset = childFolders[2]; // transect-images (image-sequence)
const WIDTH = 1280;
const HEIGHT = 720;
const FRAMES = 3;

/** A smooth blue/green gradient with a frame-dependent band: cheap, fixed, and visibly "an image". */
function framePng(frame: number): Buffer {
  const png = new PNG({ width: WIDTH, height: HEIGHT });
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const i = (WIDTH * y + x) * 4;
      const band = Math.abs(((x + frame * 120) % 400) - 200) < 20;
      png.data[i] = band ? 90 : 20 + Math.round((x / WIDTH) * 40);
      png.data[i + 1] = 60 + Math.round((y / HEIGHT) * 80);
      png.data[i + 2] = 110 + Math.round((x / WIDTH) * 90);
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

const frameCache = new Map<number, Buffer>();
export function frame(n: number) {
  if (!frameCache.has(n)) frameCache.set(n, framePng(n));
  return frameCache.get(n)!;
}

export const media = {
  imageData: Array.from({ length: FRAMES }, (_, n) => ({
    id: `6500000000000000000001${String(n).padStart(2, '0')}`,
    url: `api/v1/item/6500000000000000000001${String(n).padStart(2, '0')}/download`,
    filename: `frame_${String(n).padStart(4, '0')}.png`,
  })),
};

export const datasetMeta = {
  id: dataset._id,
  name: dataset.name,
  createdAt: '2026-01-10T09:30:00.000000+00:00',
  type: 'image-sequence',
  fps: 1,
  annotate: true,
  subType: null,
  multiCamMedia: null,
  confidenceFilters: { default: 0.1 },
  customTypeStyling: {
    fish: { color: '#4caf50' },
    coral: { color: '#ff9800' },
  },
  attributes: {
    'track_Species notes': {
      belongs: 'track', datatype: 'text', name: 'Species notes', key: 'track_Species notes',
    },
    detection_Occluded: {
      belongs: 'detection', datatype: 'boolean', name: 'Occluded', key: 'detection_Occluded',
    },
  },
};

const box = (x: number, y: number, w: number, h: number) => [x, y, x + w, y + h];

export const tracks = [
  {
    id: 0,
    begin: 0,
    end: 2,
    confidencePairs: [['fish', 0.92]],
    attributes: { 'Species notes': 'adult' },
    meta: {},
    features: [0, 1, 2].map((f) => ({
      frame: f, keyframe: true, interpolate: false, bounds: box(200 + f * 40, 180, 220, 140), attributes: {},
    })),
  },
  {
    id: 1,
    begin: 0,
    end: 1,
    confidencePairs: [['fish', 0.71], ['coral', 0.2]],
    attributes: {},
    meta: {},
    features: [0, 1].map((f) => ({
      frame: f, keyframe: true, interpolate: false, bounds: box(640, 360 - f * 30, 160, 120), attributes: { Occluded: true },
    })),
  },
  {
    id: 2,
    begin: 0,
    end: 0,
    confidencePairs: [['coral', 0.88]],
    attributes: {},
    meta: {},
    features: [{
      frame: 0, keyframe: true, bounds: box(900, 480, 260, 180), attributes: {},
    }],
  },
  {
    id: 3,
    begin: 1,
    end: 2,
    confidencePairs: [['coral', 0.55]],
    attributes: {},
    meta: {},
    features: [1, 2].map((f) => ({
      frame: f, keyframe: true, bounds: box(80, 520, 180, 120), attributes: {},
    })),
  },
];

// Specific routes first: the table is first-match-wins, and loggedInRoutes has a
// generic `dive_dataset/:id`.
export const annotatorRoutes: MockRoutes = {
  'GET item/:id/download': ({ params }: { params: Record<string, string> }) => (
    raw(frame(Number(params.id.slice(-2)) % FRAMES), 'image/png')
  ),
  [`GET dive_dataset/${dataset._id}/media`]: media,
  [`GET dive_dataset/${dataset._id}/configuration`]: datasetMeta,
  [`GET dive_dataset/${dataset._id}`]: datasetMeta,
  [`GET dive_dataset/${dataset._id}/frame_metadata_sources`]: { cameras: {} },
  // Settings writes (e.g. time filter): accept and echo nothing.
  [`PATCH dive_dataset/${dataset._id}`]: {},
  'GET dive_annotation/track': tracks,
  'GET dive_annotation/group': [],
  'GET dive_annotation/sets': [],
  'GET dive_annotation/revision': [],
  'GET dive_annotation/labels': [],
  'GET dive_annotation/frame_metadata*': [],
  ...loggedInRoutes,
};

/**
 * The GeoJS layers (WebGL image + annotation canvases) are noisy and unrelated to Vuetify.
 * They're hidden with CSS rather than masked: a screenshot mask is painted on top of
 * everything, so it would also blank any menu or dialog that opens over the image.
 */
export const HIDE_GEOJS_CSS = '.geojs-map .geojs-layer, .geojs-map canvas { visibility: hidden !important; }';

export const groups = [
  {
    id: 0,
    begin: 0,
    end: 2,
    confidencePairs: [['school', 1]],
    attributes: {},
    meta: {},
    members: { 0: { ranges: [[0, 2]] }, 1: { ranges: [[0, 1]] } },
  },
];

export const revisions = [3, 2, 1].map((n) => ({
  revision: n,
  additions: n * 2,
  deletions: n - 1,
  author_id: '650000000000000000000002',
  author_name: 'Admin User',
  created: `2026-01-1${n}T10:00:00.000000+00:00`,
  dataset: dataset._id,
  description: n === 1 ? 'Initial import' : `Save ${n}`,
}));

/**
 * The default annotator data plus a track group, a second annotation set and a revision
 * history, for the group manager, revision history and annotation set panels. Kept
 * separate so adding data here never shifts the older annotator captures.
 */
export const annotatorRichRoutes: MockRoutes = {
  // Spread first: overriding an existing key keeps its place in the first-match table.
  ...annotatorRoutes,
  'GET dive_annotation/group': groups,
  'GET dive_annotation/sets': ['reviewer-a'],
  'GET dive_annotation/revision': revisions,
};

/** Open the viewer on the fixture dataset and wait for the track list. */
export async function openAnnotator(
  page: import('@playwright/test').Page,
  parity: { mock: (r: MockRoutes) => Promise<unknown> },
  routes: MockRoutes = annotatorRoutes,
) {
  await parity.mock(routes);
  await page.goto(`/#/viewer/${dataset._id}`);
  await page.getByText('Tracks (4)').waitFor({ state: 'visible', timeout: 30_000 });
  // Tracks show before loading finishes (groups load ~500ms later, and context panels are
  // registered at the end). Wait for the loading placeholder to go.
  await page.getByTestId('annotator-loading').first().waitFor({ state: 'detached', timeout: 30_000 });
  await page.addStyleTag({ content: HIDE_GEOJS_CSS });
}
