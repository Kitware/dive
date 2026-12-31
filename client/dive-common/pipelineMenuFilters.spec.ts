import {
  excludePipelinesMatchingTerms,
  filterPipelinesForDatasets,
  getMultiCamCameraCount,
  groupPipesByOwner,
  orderPipelineCategories,
  searchPipes,
} from './pipelineMenuFilters';
import type { Pipelines } from './apispec';

const samplePipelines: Pipelines = {
  stereo: { description: '', pipes: [{ name: 'gmm', type: 'stereo', pipe: 'stereo_gmm.pipe' }] },
  '2-cam': { description: '', pipes: [{ name: 'detector', type: '2-cam', pipe: 'detector_2-cam.pipe' }] },
  '3-cam': { description: '', pipes: [{ name: 'detector', type: '3-cam', pipe: 'detector_3-cam.pipe' }] },
  detector: { description: '', pipes: [{ name: 'default', type: 'detector', pipe: 'detector_default.pipe' }] },
};

describe('pipelineMenuFilters', () => {
  it('counts cameras from multiCam or multiCamMedia', () => {
    expect(getMultiCamCameraCount({ type: 'video' })).toBe(1);
    expect(getMultiCamCameraCount({
      type: 'multi',
      multiCam: { cameras: { left: {}, right: {} } },
    })).toBe(2);
    expect(getMultiCamCameraCount({
      type: 'multi',
      multiCamMedia: { cameras: { a: {}, b: {}, c: {} } },
    })).toBe(3);
  });

  it('hides stereo and multicam categories when subTypeList is empty', () => {
    const filtered = filterPipelinesForDatasets(samplePipelines, [], [1]);
    expect(filtered.stereo).toBeUndefined();
    expect(filtered['2-cam']).toBeUndefined();
    expect(filtered['3-cam']).toBeUndefined();
    expect(filtered.detector).toBeDefined();
  });

  it('leaves out uploads the user may not run', () => {
    const trained = {
      description: '',
      pipes: [
        {
          name: 'trained here', type: 'trained', pipe: 'a.pipe', runnable: true,
        },
        {
          name: 'uploaded', type: 'trained', pipe: 'b.pipe', runnable: false,
        },
      ],
    };
    const filtered = filterPipelinesForDatasets({ ...samplePipelines, trained }, [], [1]);
    expect(filtered.trained.pipes.map((pipe) => pipe.name)).toEqual(['trained here']);
    expect(filtered.detector.pipes).toHaveLength(1);
  });

  it('shows stereo only for all-stereo selection', () => {
    const filtered = filterPipelinesForDatasets(samplePipelines, ['stereo'], [2]);
    expect(filtered.stereo).toBeDefined();
    expect(filtered['2-cam']).toBeUndefined();
    expect(filtered.detector).toBeDefined();
  });

  it('shows matching multicam category only when all datasets share camera count', () => {
    const twoCam = filterPipelinesForDatasets(samplePipelines, ['multicam'], [2], ['multi']);
    expect(twoCam['2-cam']).toBeDefined();
    expect(twoCam['3-cam']).toBeUndefined();

    const mixed = filterPipelinesForDatasets(samplePipelines, ['multicam'], [2, 3], ['multi', 'multi']);
    expect(mixed['2-cam']).toBeUndefined();
    expect(mixed['3-cam']).toBeUndefined();
  });

  it('shows 3-cam for three-camera multi datasets without subType (legacy meta)', () => {
    const filtered = filterPipelinesForDatasets(
      samplePipelines,
      [null],
      [3],
      ['multi'],
    );
    expect(filtered['3-cam']).toBeDefined();
    expect(filtered['2-cam']).toBeUndefined();
  });

  it('counts cameras from multiCam.cameraOrder when present', () => {
    expect(getMultiCamCameraCount({
      type: 'multi',
      multiCam: {
        cameraOrder: ['a', 'b', 'c'],
        cameras: { a: {}, b: {}, c: {} },
      },
    })).toBe(3);
  });

  it('hides special categories for non-multicam subtypes', () => {
    const filtered = filterPipelinesForDatasets(samplePipelines, [null], [1]);
    expect(filtered.stereo).toBeUndefined();
    expect(filtered['2-cam']).toBeUndefined();
    expect(filtered.detector).toBeDefined();
  });

  it('removes pipelines whose names contain excluded terms', () => {
    const withSeagis: typeof samplePipelines = {
      ...samplePipelines,
      detector: {
        description: '',
        pipes: [
          ...samplePipelines.detector.pipes,
          { name: 'seagis tracker', type: 'detector', pipe: 'detector_seagis_motion.pipe' },
        ],
      },
    };
    const filtered = excludePipelinesMatchingTerms(withSeagis, ['seagis']);
    expect(filtered.detector.pipes).toHaveLength(1);
    expect(filtered.detector.pipes[0].name).toBe('default');
  });

  it('applies excludePipelineTerms in filterPipelinesForDatasets', () => {
    const withSeagis: typeof samplePipelines = {
      ...samplePipelines,
      utility: {
        description: '',
        pipes: [{ name: 'seagis utility', type: 'utility', pipe: 'utility_seagis_tool.pipe' }],
      },
    };
    const filtered = filterPipelinesForDatasets(withSeagis, [null], [1], undefined, ['seagis']);
    expect(filtered.utility).toBeUndefined();
    expect(filtered.detector).toBeDefined();
  });

  it('orders categories detector, tracker, stereo, filter, transcode, utility, trained', () => {
    const pipelines: Pipelines = {};
    ['trained', 'utility', 'filter', 'zeta', 'transcode', 'tracker', 'stereo', 'alpha', 'detector']
      .forEach((name) => { pipelines[name] = { description: '', pipes: [] }; });
    expect(Object.keys(orderPipelineCategories(pipelines))).toEqual([
      'detector', 'tracker', 'stereo', 'filter', 'transcode', 'utility', 'trained', 'zeta', 'alpha',
    ]);
  });

  it('orders categories in filterPipelinesForDatasets', () => {
    const filtered = filterPipelinesForDatasets(samplePipelines, ['stereo'], [2]);
    expect(Object.keys(filtered)).toEqual(['detector', 'stereo']);
  });

  it('searches pipes by name or description', () => {
    const pipes = [
      { name: 'Scallop Model', type: 'trained', pipe: 'a.pipe' },
      {
        name: 'fish v2', type: 'trained', pipe: 'b.pipe', metadata: { description: 'Trained on SCALLOP survey' },
      },
      { name: 'other', type: 'trained', pipe: 'c.pipe' },
    ];
    expect(searchPipes(pipes, '').length).toBe(3);
    expect(searchPipes(pipes, '  ').length).toBe(3);
    expect(searchPipes(pipes, 'scallop').map((p) => p.name)).toEqual(['Scallop Model', 'fish v2']);
    expect(searchPipes(pipes, 'OTH').map((p) => p.name)).toEqual(['other']);
    expect(searchPipes(pipes, 'zzz')).toEqual([]);
  });

  it('searches trained pipes by owner login', () => {
    const pipes = [
      {
        name: 'a', type: 'trained', pipe: 'a.pipe', ownerLogin: 'alice',
      },
      {
        name: 'b', type: 'trained', pipe: 'b.pipe', ownerLogin: 'bob',
      },
    ];
    expect(searchPipes(pipes, 'ALI').map((p) => p.name)).toEqual(['a']);
  });

  describe('groupPipesByOwner', () => {
    const mine = {
      name: 'mine', type: 'trained', pipe: 'm.pipe', ownerId: 'u1', ownerLogin: 'me',
    };
    const zed = {
      name: 'zed model', type: 'trained', pipe: 'z.pipe', ownerId: 'u3', ownerLogin: 'zed',
    };
    const amy = {
      name: 'amy model', type: 'trained', pipe: 'a.pipe', ownerId: 'u2', ownerLogin: 'amy',
    };

    it('keeps one untitled group with no user or nothing shared', () => {
      expect(groupPipesByOwner([mine, zed], '')).toEqual([
        { key: 'all', title: null, pipes: [mine, zed] },
      ]);
      expect(groupPipesByOwner([mine], 'u1')).toEqual([
        { key: 'all', title: null, pipes: [mine] },
      ]);
      expect(groupPipesByOwner([], 'u1')).toEqual([
        { key: 'all', title: null, pipes: [] },
      ]);
    });

    it('puts own models first and sorts shared ones by owner', () => {
      expect(groupPipesByOwner([zed, mine, amy], 'u1')).toEqual([
        { key: 'mine', title: 'My models', pipes: [mine] },
        { key: 'shared', title: 'Shared with me', pipes: [amy, zed] },
      ]);
    });

    it('omits an empty own group', () => {
      expect(groupPipesByOwner([zed, amy], 'u1')).toEqual([
        { key: 'shared', title: 'Shared with me', pipes: [amy, zed] },
      ]);
    });

    it('counts ownerless pipes as the user\'s', () => {
      const builtIn = { name: 'builtin', type: 'trained', pipe: 'b.pipe' };
      expect(groupPipesByOwner([builtIn, zed], 'u1')[0].pipes).toEqual([builtIn]);
    });
  });
});
