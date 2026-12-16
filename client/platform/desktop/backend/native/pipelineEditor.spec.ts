/// <reference types="vitest" />
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import type { Pipe } from 'dive-common/apispec';
import { buildEditorModel, findDanglingConnections } from 'dive-common/pipelineEditor/pipeText';
import { PipelinesFolderName, Settings } from 'platform/desktop/constants';
import {
  convertPipeline,
  listPipelineComponents,
  loadPipelineSource,
  resolvePipelineText,
  restorePipelineSource,
  savePipelineCopy,
  savePipelineSource,
} from './pipelineEditor';

const INPUT = 'process downsampler\n  :: downsample\n  :target_frame_rate                           5\n';
const TRACKER = '# Title: Common - Default Tracker\n#\n# Description: ByteTrack\n# tracker.\n# ====\n\nprocess tracker\n  :: track_objects\n  :track_objects:type                          bytetrack\n';
const STABILIZED = 'process stabilizer\n  :: stabilize_image\n\nprocess tracker\n  :: simple_homog_tracker\n  min_iou = 0.01\n';
const DETECTOR = [
  'include common_input.pipe',
  'include $ENV{VIAME_INSTALL}/configs/pipelines/common_input.pipe',
  'include $ENV{ELSEWHERE}/missing.pipe',
  '',
  'process detector1',
  '  :: image_object_detector',
  '  relativepath deployed =                      models/detector.zip',
  '',
  'process classifier',
  '  :: refine_detections',
  '  :refiner:type                                netharn',
  '  relativepath refiner:netharn:deployed =      models/species.zip',
  '',
  'process detector_output',
  '  :: refine_detections',
  '  :refiner:type                                nms',
  '',
].join('\n');

let temp: string;
let settings: Settings;
let pipelines: string;
const builtin: Pipe = { name: 'fish', type: 'detector', pipe: 'detector_fish.pipe' };

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'dive-pipe-editor-'));
  settings = { viamePath: path.join(temp, 'viame'), dataPath: path.join(temp, 'data') } as Settings;
  pipelines = path.join(settings.viamePath, 'configs/pipelines');
  await fs.outputFile(path.join(pipelines, 'common_input.pipe'), INPUT);
  await fs.outputFile(path.join(pipelines, 'common_default_tracker.pipe'), TRACKER);
  await fs.outputFile(path.join(pipelines, 'common_stabilized_iou_tracker.pipe'), STABILIZED);
  await fs.outputFile(path.join(pipelines, 'detector_fish.pipe'), DETECTOR);
});
afterEach(async () => { await fs.remove(temp); });

describe('loadPipelineSource', () => {
  it('reads the pipe with the includes it can resolve', async () => {
    const bundle = await loadPipelineSource(settings, builtin);
    expect(bundle).toMatchObject({ builtin: true, writable: true, hasOriginal: false });
    expect(bundle.source.includes['common_input.pipe']?.text).toBe(INPUT);
    expect(bundle.source.includes['$ENV{VIAME_INSTALL}/configs/pipelines/common_input.pipe']?.text).toBe(INPUT);
    expect(bundle.source.includes['$ENV{ELSEWHERE}/missing.pipe']).toBeNull();
  });

  it('refuses files outside the pipeline folders', async () => {
    await expect(loadPipelineSource(settings, { ...builtin, pipe: '../../secret.pipe' })).rejects.toThrow(/not an editable/);
    await expect(loadPipelineSource(settings, { name: 'x', type: 'trained', pipe: path.join(pipelines, 'detector_fish.pipe') }))
      .rejects.toThrow(/not an editable/);
  });
});

describe('saving in place', () => {
  const file = () => path.join(pipelines, 'detector_fish.pipe');

  it('keeps the original across edits and restores it', async () => {
    let bundle = await savePipelineSource(settings, builtin, `${DETECTOR}# one\n`);
    expect(bundle.hasOriginal).toBe(true);
    bundle = await savePipelineSource(settings, builtin, `${DETECTOR}# two\n`);
    expect(await fs.readFile(file(), 'utf-8')).toBe(`${DETECTOR}# two\n`);
    bundle = await restorePipelineSource(settings, builtin);
    expect(bundle.hasOriginal).toBe(false);
    expect(await fs.readFile(file(), 'utf-8')).toBe(DETECTOR);
    await expect(restorePipelineSource(settings, builtin)).rejects.toThrow(/No original/);
  });

  it('preserves the pipeline if replacing the file fails', async () => {
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('rename failed'));
    await expect(savePipelineSource(settings, builtin, `${DETECTOR}# edited`)).rejects.toThrow('rename failed');
    expect(await fs.readFile(file(), 'utf-8')).toBe(DETECTOR);
    vi.restoreAllMocks();
  });

  it('drops the original once the file is edited back to it', async () => {
    await savePipelineSource(settings, builtin, `${DETECTOR}# one\n`);
    const bundle = await savePipelineSource(settings, builtin, DETECTOR);
    expect(bundle.hasOriginal).toBe(false);
  });

  it('discards a kept original when the file was replaced outside the editor', async () => {
    await savePipelineSource(settings, builtin, `${DETECTOR}# one\n`);
    await fs.writeFile(file(), '# reinstalled\n');
    expect((await loadPipelineSource(settings, builtin)).hasOriginal).toBe(false);
    const bundle = await savePipelineSource(settings, builtin, '# reinstalled\n# edited\n');
    expect(bundle.hasOriginal).toBe(true);
    await restorePipelineSource(settings, builtin);
    expect(await fs.readFile(file(), 'utf-8')).toBe('# reinstalled\n');
  });

  it('keeps originals out of the trained-pipeline listing', async () => {
    await savePipelineSource(settings, builtin, `${DETECTOR}# one\n`);
    const entries = await fs.readdir(path.join(settings.dataPath, PipelinesFolderName));
    expect(entries.every((name) => name.startsWith('.'))).toBe(true);
  });
});

describe('savePipelineCopy', () => {
  it('writes a pipeline that still finds its includes and models', async () => {
    const created = await savePipelineCopy(settings, { pipe: builtin, text: DETECTOR, name: 'my fish' });
    expect(created).toMatchObject({ name: 'my fish detector', type: 'trained' });
    const text = await fs.readFile(created.pipe, 'utf-8');
    expect(text).toContain('include $ENV{VIAME_INSTALL}/configs/pipelines/common_input.pipe\n');
    expect(text).toContain('include $ENV{ELSEWHERE}/missing.pipe');
    expect(text).toContain(path.join(pipelines, 'models/detector.zip').replace(/\\/g, '/'));
    expect(text).not.toContain('relativepath');
    expect(await fs.readFile(path.join(pipelines, 'detector_fish.pipe'), 'utf-8')).toBe(DETECTOR);

    // The copy is itself editable, and its includes still resolve.
    const bundle = await loadPipelineSource(settings, created);
    expect(bundle.builtin).toBe(false);
    expect(buildEditorModel(bundle.source).sections.some((s) => s.name === 'downsampler')).toBe(true);
  });

  it('names a pipeline with a tracker as a tracker', async () => {
    const text = `${DETECTOR}include common_default_tracker.pipe\n`;
    const created = await savePipelineCopy(settings, { pipe: builtin, text, name: 'tracked' });
    expect(path.basename(created.pipe)).toBe('tracker.pipe');
  });

  it('rejects unusable and duplicate names', async () => {
    await expect(savePipelineCopy(settings, { pipe: builtin, text: DETECTOR, name: '../up' })).rejects.toThrow();
    await expect(savePipelineCopy(settings, { pipe: builtin, text: DETECTOR, name: ' ' })).rejects.toThrow();
    await savePipelineCopy(settings, { pipe: builtin, text: DETECTOR, name: 'dup' });
    await expect(savePipelineCopy(settings, { pipe: builtin, text: DETECTOR, name: 'dup' })).rejects.toThrow(/already exists/);
  });
});

describe('listPipelineComponents', () => {
  it('offers shared tracker includes and classifiers found in pipelines', async () => {
    const userPipe = path.join(settings.dataPath, PipelinesFolderName, 'mine', 'tracker.pipe');
    await fs.outputFile(userPipe, 'process tracker\n  :: track_objects\n  relativepath model = weights.pth\n');
    const { trackers, classifiers } = await listPipelineComponents(settings);
    expect(trackers.map((t) => t.label)).toEqual(['Default Tracker', 'stabilized iou tracker', 'mine (tracker.pipe)']);
    expect(trackers[0]).toMatchObject({
      include: '$ENV{VIAME_INSTALL}/configs/pipelines/common_default_tracker.pipe',
      processType: 'track_objects',
      description: 'ByteTrack tracker.',
    });
    expect(trackers[1].extraInputs).toEqual([
      { role: 'timestamp', to: 'stabilizer.timestamp' },
      { role: 'image', to: 'stabilizer.image' },
    ]);
    expect(trackers[2].body?.[1]).toContain(path.join(path.dirname(userPipe), 'weights.pth').replace(/\\/g, '/'));

    // The NMS refiner is not a classifier; the netharn one is, with an absolute model path.
    expect(classifiers.map((c) => c.label)).toEqual(['detector_fish.pipe: classifier']);
    expect(classifiers[0].body?.join('\n')).toContain(path.join(pipelines, 'models/species.zip').replace(/\\/g, '/'));
  });
});

describe('resolvePipelineText', () => {
  it('resolves includes added by an unsaved edit', async () => {
    const text = `${DETECTOR}include $ENV{VIAME_INSTALL}/configs/pipelines/common_default_tracker.pipe\n`;
    const model = buildEditorModel(await resolvePipelineText(settings, builtin, text));
    expect(model.sections.some((s) => s.name === 'tracker')).toBe(true);
    expect(findDanglingConnections(model)).toEqual([]);
  });
});

describe('convertPipeline', () => {
  const SINGLE = [
    'include common_input.pipe',
    '',
    'process input',
    '  :: video_input',
    '',
    'connect from input.image',
    '        to   downsampler.input_1',
    '',
    'process detector',
    '  :: image_object_detector',
    '  relativepath deployed =                      models/detector.zip',
    '',
    'process detector_writer',
    '  :: detected_object_output',
    '',
    'connect from downsampler.output_1',
    '        to   detector.image',
    'connect from detector.detected_object_set',
    '        to   detector_writer.detected_object_set',
    '',
  ].join('\n');

  it('saves a self-contained stereo pipeline DIVE lists as stereo', async () => {
    const created = await convertPipeline(settings, {
      pipe: builtin, text: SINGLE, name: 'Fish pair', layout: 'stereo',
    });
    const file = path.join(settings.dataPath, PipelinesFolderName, 'Fish pair', 'stereo_detector.pipe');
    expect(created).toEqual({ name: 'Fish pair detector', type: 'stereo', pipe: file });
    const text = await fs.readFile(file, 'utf-8');
    expect(text).not.toMatch(/^include/m);
    expect(text).toContain('# Title: Fish pair');
    expect(text).toContain(path.join(pipelines, 'models/detector.zip').replace(/\\/g, '/'));
    expect(text).toContain('process detector2');
    // The new pipeline opens in the editor like any other of the user's.
    const bundle = await loadPipelineSource(settings, created);
    expect(bundle.builtin).toBe(false);
    expect(findDanglingConnections(buildEditorModel(bundle.source))).toEqual([]);
  });

  it('names an N-camera pipeline for its camera count and keeps existing ones', async () => {
    const args = {
      pipe: builtin, text: SINGLE, name: 'Fish x2', layout: '2-cam' as const,
    };
    const created = await convertPipeline(settings, args);
    expect(created.type).toBe('2-cam');
    expect(path.basename(created.pipe)).toBe('detector_2-cam.pipe');
    await expect(convertPipeline(settings, args)).rejects.toThrow('already exists');
  });
});
