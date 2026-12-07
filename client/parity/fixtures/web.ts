/**
 * Deterministic Girder/DIVE API fixtures for the web-girder app.
 * Every id and timestamp is fixed so screenshots are identical run to run.
 * Extend these as scenarios need more endpoints; unanswered requests are listed in the
 * report under "unmocked API request(s)".
 */
import { reply } from '../lib/mockApi';
import type { MockRoutes } from '../lib/mockApi';

const T = '2026-01-10T09:30:00.000000+00:00';

export const user = {
  _id: '650000000000000000000001',
  _modelType: 'user',
  login: 'parity',
  email: 'parity@example.com',
  firstName: 'Parity',
  lastName: 'Tester',
  admin: true,
  status: 'enabled',
  created: T,
};

export const homeFolder = {
  _id: '650000000000000000000010',
  _modelType: 'folder',
  name: 'Public',
  parentCollection: 'user',
  parentId: user._id,
  creatorId: user._id,
  created: T,
  updated: T,
  size: 0,
  public: true,
  meta: {},
  description: '',
};

/** A plain folder plus three DIVE datasets of different types. */
export const childFolders = [
  {
    ...homeFolder,
    _id: '650000000000000000000011',
    name: 'Survey 2025',
    parentCollection: 'folder',
    parentId: homeFolder._id,
    meta: {},
  },
  {
    ...homeFolder,
    _id: '650000000000000000000020',
    name: 'reef-video-01',
    parentCollection: 'folder',
    parentId: homeFolder._id,
    size: 104857600,
    meta: {
      annotate: true, type: 'video', fps: 10, originalFps: 30, version: 2,
    },
  },
  {
    ...homeFolder,
    _id: '650000000000000000000021',
    name: 'transect-images',
    parentCollection: 'folder',
    parentId: homeFolder._id,
    size: 20971520,
    meta: {
      annotate: true, type: 'image-sequence', fps: 1, version: 2,
    },
  },
  {
    ...homeFolder,
    _id: '650000000000000000000022',
    name: 'stereo-pair',
    parentCollection: 'folder',
    parentId: homeFolder._id,
    size: 52428800,
    meta: {
      annotate: true, type: 'multi', fps: 5, version: 2,
    },
  },
];

const allFolders = [homeFolder, ...childFolders];

export const diveConfiguration = {
  distributedWorker: false,
  pipelinesEnabled: true,
  trainingEnabled: true,
  jobsDisabled: false,
};

export const brandData = {};

const pipe = (type: string, name: string) => ({ type, name, pipe: `${type}_${name.replace(/ /g, '_')}.pipe` });

/** A few categories so pipeline menus have real content (Record<category, { description, pipes }>). */
export const pipelines = {
  detector: {
    description: 'Object detectors',
    pipes: ['default', 'fish without motion', 'generic proposals', 'scallop netharn'].map((n) => pipe('detector', n)),
  },
  tracker: {
    description: 'Object trackers',
    pipes: ['default', 'fish', 'generic', 'sea lion'].map((n) => pipe('tracker', n)),
  },
  utility: {
    description: 'Utilities',
    pipes: ['add segmentations watershed', 'empty frame lbls 1fr', 'track user selections'].map((n) => pipe('utility', n)),
  },
};

export const trainingConfigs = {
  training: {
    configs: [{ name: 'train_detector_default.conf' }, { name: 'train_frame_classifier.conf' }],
    default: 'train_detector_default.conf',
  },
  models: {},
};

/** Unauthenticated: `user/me` returns null, so the router sends you to /login. */
export const anonymousRoutes: MockRoutes = {
  'GET user/me': null,
  'GET dive_configuration/brand_data': brandData,
  'GET dive_configuration': diveConfiguration,
  'GET user/authentication': reply(401, { message: 'not logged in', type: 'access' }),
  'GET system/version': { release: '5.0.0' },
  'GET job': [],
};

/** Logged in as an admin with a small folder tree. */
export const loggedInRoutes: MockRoutes = {
  ...anonymousRoutes,
  'GET user/me': user,
  'GET user/:id/details': { nFolders: 2 },
  'GET user/:id': user,
  'GET user': [user, {
    ...user, _id: '650000000000000000000002', login: 'annotator', firstName: 'Ann', lastName: 'Otator', admin: false, email: 'ann@example.com',
  }],
  'GET folder/shared-folders': [],
  'GET folder/:id/details': ({ params }: { params: Record<string, string> }) => ({
    nFolders: params.id === homeFolder._id ? childFolders.length : 0,
    nItems: 0,
  }),
  'GET folder/:id/rootpath_or_relative': ({ params }: { params: Record<string, string> }) => (
    params.id === homeFolder._id ? [{ type: 'user', object: user }]
      : [{ type: 'user', object: user }, { type: 'folder', object: homeFolder }]
  ),
  'GET folder/:id/rootpath': ({ params }: { params: Record<string, string> }) => (
    params.id === homeFolder._id ? [{ type: 'user', object: user }]
      : [{ type: 'user', object: user }, { type: 'folder', object: homeFolder }]
  ),
  'GET folder/:id': ({ params }: { params: Record<string, string> }) => {
    const folder = allFolders.find((f) => f._id === params.id);
    return folder ?? reply(404, { message: 'not found', type: 'rest' });
  },
  'GET folder': ({ query }: { query: URLSearchParams }) => {
    const parentId = query.get('parentId');
    if (query.get('parentType') === 'user' && parentId === user._id) return [homeFolder];
    return childFolders.filter((f) => f.parentId === parentId);
  },
  'GET item': [],
  'GET job': [],
  'GET job/typeandstatus/all': { types: [], statuses: [] },
  'GET job/typeandstatus': { types: [], statuses: [] },
  'GET job/queued': [],
  'GET job/all': [],
  'GET dive_scoring': [],
  'GET dive_annotation/labels': [],
  'GET dive_configuration/pipelines': pipelines,
  'GET dive_configuration/training_configs': trainingConfigs,
  'GET dive_configuration/addons': { downloaded: [], all: [] },
  'GET dive_dataset': [],
  'GET dive_dataset/:id': ({ params }: { params: Record<string, string> }) => {
    const folder = allFolders.find((f) => f._id === params.id);
    return folder ?? reply(404, { message: 'not found', type: 'rest' });
  },
};

export const ids = {
  user: user._id,
  home: homeFolder._id,
  survey: childFolders[0]._id,
};
