/// <reference types="vitest" />
import {
  flattenPipe,
  multiCameraBlocker,
  multiCameraFileName,
  toMultiCamera,
  userPipelineType,
} from './multiCamera';
import {
  buildEditorModel, findDanglingConnections, parsePipe, PipeSource, Relocation,
} from './pipeText';

const INPUT = [
  '# Title: Common input',
  '# ====',
  '',
  'process input',
  '  :: video_input',
  '  :video_filename                              input_list.txt',
  '',
  'process downsampler',
  '  :: downsample',
  '  :target_frame_rate                           5',
  '',
  'connect from input.image',
  '        to   downsampler.input_1',
  'connect from input.file_name',
  '        to   downsampler.input_2',
  'connect from input.frame_rate',
  '        to   downsampler.frame_rate',
  'connect from input.timestamp',
  '        to   downsampler.timestamp',
  '',
  '# -- end of file --',
].join('\n');

const DETECTOR = [
  '# Title: Fish detector',
  '# ====',
  '',
  'config _scheduler',
  '  :type                                        pythread_per_process',
  '',
  'include common_input.pipe',
  '',
  'process detector',
  '  :: image_object_detector',
  '  :detector:type                               netharn',
  '  relativepath detector:netharn:deployed =     models/fish.zip',
  '  :detector:netharn:thresh                     0.1  # DIVE_PARAM["Threshold", float]',
  '',
  'config detector:detector:netharn',
  '  :batch_size                                  2',
  '',
  'connect from downsampler.output_1',
  '        to   detector.image',
  '',
  'process detector_writer',
  '  :: detected_object_output',
  '  :file_name                                   computed_detections.csv',
  '',
  'connect from detector.detected_object_set',
  '        to   detector_writer.detected_object_set',
  'connect from downsampler.output_2',
  '        to   detector_writer.image_file_name',
  'connect from downsampler.timestamp',
  '        to   detector_writer.timestamp',
  '',
].join('\n');

const TRACKING = [
  'process tracker',
  '  :: track_objects',
  '',
  'connect from downsampler.output_1',
  '        to   tracker.image',
  'connect from downsampler.timestamp',
  '        to   tracker.timestamp',
  'connect from detector.detected_object_set',
  '        to   tracker.detected_object_set',
  '',
  'process track_writer',
  '  :: write_object_track',
  '  :file_name                                   computed_tracks.csv',
  '',
  'connect from tracker.object_track_set',
  '        to   track_writer.object_track_set',
  'connect from downsampler.timestamp',
  '        to   track_writer.timestamp',
  'connect from downsampler.output_2',
  '        to   track_writer.image_file_name',
  '',
].join('\n');

const source = (text: string): PipeSource => ({
  path: '/viame/configs/pipelines/detector_fish.pipe',
  text,
  includes: { 'common_input.pipe': { path: '/viame/configs/pipelines/common_input.pipe', text: INPUT, includes: {} } },
});
const relocationFor = (path: string): Relocation => ({
  resolvePath: (value) => `${path.slice(0, path.lastIndexOf('/'))}/${value}`,
  resolveInclude: (target) => target,
});
const flat = (text = DETECTOR) => flattenPipe(source(text), relocationFor);
const options = { title: 'Fish', sourceName: 'fish detector' };

/** The converted text as the editor would read it back. */
function reread(text: string) {
  const model = buildEditorModel({ path: '/out.pipe', text, includes: {} });
  const connections = model.connections.map((c) => `${c.from} -> ${c.to}`);
  const names = model.sections.filter((s) => s.kind === 'process').map((s) => s.name);
  return { model, connections, names };
}

describe('flattenPipe', () => {
  it('writes includes into the pipe and makes relative paths absolute', () => {
    const text = flat();
    const parsed = parsePipe(text);
    expect(parsed.includes).toEqual([]);
    expect(parsed.sections.map((s) => s.name)).toEqual(
      ['_scheduler', 'input', 'downsampler', 'detector', 'detector:detector:netharn', 'detector_writer'],
    );
    expect(text).toContain('/viame/configs/pipelines/models/fish.zip');
    expect(text).not.toContain('relativepath');
    expect(text).toContain('# Title: Fish detector');
    expect(text).not.toContain('# Title: Common input');
    expect(text).not.toContain('end of file');
  });

  it('refuses a pipe whose include cannot be read', () => {
    expect(() => flattenPipe({ ...source(DETECTOR), includes: { 'common_input.pipe': null } }, relocationFor))
      .toThrow('could not be read');
  });
});

describe('toMultiCamera', () => {
  it('repeats every stage per camera and times each downsampler from camera 1', () => {
    const text = toMultiCamera(flat(), { ...options, layout: '3-cam' });
    const { model, connections, names } = reread(text);
    expect(names).toEqual([1, 2, 3].flatMap((c) => [`input${c}`, `downsampler${c}`, `detector${c}`, `detector_writer${c}`]));
    expect(findDanglingConnections(model)).toEqual([]);
    expect(connections).toContain('input2.image -> downsampler2.input_1');
    expect(connections).toContain('input1.timestamp -> downsampler3.timestamp');
    expect(connections).not.toContain('input3.timestamp -> downsampler3.timestamp');
    expect(connections).toContain('detector3.detected_object_set -> detector_writer3.detected_object_set');
    // The scheduler block is shared; the override of a process follows its copies.
    expect(text.match(/^config _scheduler$/gm)).toHaveLength(1);
    expect(text).toContain('config detector2:detector:netharn');
    expect(text).toContain('DIVE_PARAM["Threshold (camera 2)", float]');
    expect(text).not.toContain('Requires Calibration');
  });

  it('makes a stereo detector that measures paired detections', () => {
    const text = toMultiCamera(flat(), { ...options, layout: 'stereo' });
    const { model, connections, names } = reread(text);
    expect(names).toEqual([
      'input1', 'downsampler', 'detector1', 'input2', 'detector2', 'measurer', 'track_writer1', 'track_writer2',
    ]);
    expect(findDanglingConnections(model)).toEqual([]);
    expect(text).toContain('# Requires Calibration: True');
    expect(text).toContain(':: measure_using_stereo');
    expect(connections).toEqual(expect.arrayContaining([
      'input2.image -> downsampler.input_3',
      'input2.file_name -> downsampler.input_4',
      'downsampler.output_3 -> detector2.image',
      'detector2.detected_object_set -> measurer.detected_object_set2',
      'downsampler.timestamp -> measurer.timestamp',
      'measurer.object_track_set2 -> track_writer2.object_track_set',
      'downsampler.output_4 -> track_writer2.image_file_name',
    ]));
    expect(connections.filter((c) => c.endsWith('downsampler.timestamp'))).toEqual(['input1.timestamp -> downsampler.timestamp']);
  });

  it('puts the measurer in front of a stereo tracker\'s writers and drops the detection writer', () => {
    const text = toMultiCamera(flat(DETECTOR + TRACKING), { ...options, layout: 'stereo', pairing: 'keypoints' });
    const { model, connections, names } = reread(text);
    expect(names).not.toContain('detector_writer1');
    expect(findDanglingConnections(model)).toEqual([]);
    expect(text).toContain(':: compute_measurements');
    expect(text).toMatch(/:detection_pairing_method\s+keypoint_projection/);
    expect(connections).toEqual(expect.arrayContaining([
      'tracker1.object_track_set -> measurer.object_track_set1',
      'tracker2.object_track_set -> measurer.object_track_set2',
      'downsampler.output_1 -> measurer.image1',
      'downsampler.output_3 -> measurer.image2',
      'measurer.object_track_set2 -> track_writer2.object_track_set',
    ]));
    expect(toMultiCamera(flat(DETECTOR + TRACKING), { ...options, layout: 'stereo' }))
      .toMatch(/:detection_pairing_method\s+epipolar_iou/);
  });

  it('keeps one result file per camera when a 2-camera tracker also wrote detections', () => {
    const { names } = reread(toMultiCamera(flat(DETECTOR + TRACKING), { ...options, layout: '2-cam' }));
    expect(names.filter((name) => /writer/.test(name))).toEqual(['track_writer1', 'track_writer2']);
  });

  it('refuses pipelines it cannot repeat per camera', () => {
    const stereo = toMultiCamera(flat(), { ...options, layout: 'stereo' });
    expect(() => toMultiCamera(stereo, { ...options, layout: '2-cam' })).toThrow('more than one camera');
    const noDownsampler = 'process input\n  :: video_input\n\nprocess detector_writer\n  :: detected_object_output\n\n'
      + 'connect from input.file_name\n        to   detector_writer.image_file_name\n';
    expect(() => toMultiCamera(noDownsampler, { ...options, layout: '2-cam' })).toThrow('downsampler');
    expect(() => toMultiCamera('process input\n  :: video_input\n', { ...options, layout: 'stereo' }))
      .toThrow('writes no detections or tracks');
  });
});

describe('multiCameraBlocker', () => {
  it('reports why a layout is unavailable', () => {
    const model = buildEditorModel(source(DETECTOR));
    expect(multiCameraBlocker(model)).toBe('');
    expect(multiCameraBlocker(model, '3-cam')).toBe('');
    expect(multiCameraBlocker(buildEditorModel({ ...source(DETECTOR), includes: { 'common_input.pipe': null } })))
      .toContain('could not be read');
  });
});

describe('file naming', () => {
  it('names converted pipes so DIVE lists them under the right category', () => {
    expect(userPipelineType(multiCameraFileName('stereo', true))).toBe('stereo');
    expect(userPipelineType(multiCameraFileName('2-cam', false))).toBe('2-cam');
    expect(userPipelineType(multiCameraFileName('3-cam', true))).toBe('3-cam');
    expect(userPipelineType('detector.pipe')).toBe('trained');
    expect(userPipelineType('tracker.pipe')).toBe('trained');
  });
});
