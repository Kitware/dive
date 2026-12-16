/// <reference types="vitest" />
import {
  addClassifier,
  addOverride,
  addTracker,
  buildEditorModel,
  extractProcessBody,
  findDanglingConnections,
  hasTracker,
  isKeyParam,
  netharnClassifierBody,
  parsePipe,
  PipeSource,
  relocatePipe,
  removeOverride,
  setEntryValue,
  setParamValue,
  suggestWiring,
  uniqueProcessName,
} from './pipeText';

const INPUT = [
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
].join('\n');

const TRACKER = [
  'process tracker',
  '  :: track_objects',
  '  :track_objects:type                          bytetrack',
  '',
  'block track_objects:bytetrack',
  '  # Confidence threshold for the first association stage',
  '  :high_thresh                                 0.75',
  'endblock',
].join('\n');

const DETECTOR = [
  '# Description: test detector',
  'config _pipeline:_edge',
  '  :capacity                                    5',
  '',
  'include common_input.pipe',
  '',
  'process detector1',
  '  :: image_object_detector',
  '  :detector:type                               netharn',
  '',
  '  block detector:netharn',
  '    relativepath deployed =                    models/detector.zip',
  '    :thresh                                    0.10  # DIVE_PARAM ["Threshold", range_float, 0, 1, 0.01]',
  '  endblock',
  '',
  'connect from downsampler.output_1',
  '        to   detector1.image',
  '',
  'process detector_output',
  '  :: refine_detections',
  '  :refiner:type                                nms',
  '',
  'connect from detector1.detected_object_set',
  '        to   detector_output.detected_object_set',
  '',
  'process detector_writer',
  '  :: detected_object_output',
  '  :file_name                                   computed_detections.csv',
  '',
  'connect from detector_output.detected_object_set',
  '        to   detector_writer.detected_object_set',
  'connect from downsampler.output_2',
  '        to   detector_writer.image_file_name',
  'connect from downsampler.timestamp',
  '        to   detector_writer.timestamp',
  '',
].join('\n');

function source(text = DETECTOR): PipeSource {
  return {
    path: 'detector.pipe',
    text,
    includes: {
      'common_input.pipe': { path: 'common_input.pipe', text: INPUT, includes: {} },
      'common_tracker.pipe': { path: 'common_tracker.pipe', text: TRACKER, includes: {} },
    },
  };
}

describe('parsePipe', () => {
  it('reads processes, nested blocks, connections and includes', () => {
    const parsed = parsePipe(DETECTOR);
    expect(parsed.includes.map((i) => i.path)).toEqual(['common_input.pipe']);
    const detector = parsed.sections.find((s) => s.name === 'detector1');
    expect(detector?.processType).toBe('image_object_detector');
    expect(detector?.entries.map((e) => [e.key, e.value, e.relativepath])).toEqual([
      ['detector:type', 'netharn', false],
      ['detector:netharn:deployed', 'models/detector.zip', true],
      ['detector:netharn:thresh', '0.10', false],
    ]);
    expect(detector?.entries[2].diveParam).toEqual({
      label: 'Threshold', type: 'range_float', type_props: ['0', '1', '0.01'], required: false,
    });
    expect(parsed.connections).toHaveLength(5);
    expect(parsed.connections[0]).toMatchObject({ from: 'downsampler.output_1', to: 'detector1.image' });
  });

  it('keeps a block opened after a blank line inside its process', () => {
    const tracker = parsePipe(TRACKER).sections[0];
    expect(tracker.entries.map((e) => e.key)).toEqual(['track_objects:type', 'track_objects:bytetrack:high_thresh']);
    expect(tracker.entries[1].description).toBe('Confidence threshold for the first association stage');
  });

  it('reads `key = value` assignments and single-line connections', () => {
    const parsed = parsePipe('process tracker :: simple_homog_tracker\n  min_iou = 0.01\nconnect from a.b to c.d\n');
    expect(parsed.sections[0]).toMatchObject({ name: 'tracker', processType: 'simple_homog_tracker' });
    expect(parsed.sections[0].entries[0]).toMatchObject({ key: 'min_iou', value: '0.01' });
    expect(parsed.connections[0]).toMatchObject({ from: 'a.b', to: 'c.d' });
  });
});

describe('setEntryValue', () => {
  it('replaces only the value and keeps the trailing comment', () => {
    const parsed = parsePipe(DETECTOR);
    const thresh = parsed.sections.find((s) => s.name === 'detector1')!.entries[2];
    const updated = setEntryValue(DETECTOR, thresh.line, '0.35');
    const before = DETECTOR.split('\n');
    const after = updated.split('\n');
    expect(after[thresh.line]).toBe(
      '    :thresh                                    0.35  # DIVE_PARAM ["Threshold", range_float, 0, 1, 0.01]',
    );
    expect(after.filter((line, i) => line !== before[i])).toHaveLength(1);
  });

  it('fills in an empty value', () => {
    const updated = setEntryValue('process a\n  relativepath deployed =\n', 1, 'x.zip');
    expect(updated.split('\n')[1]).toBe('  relativepath deployed = x.zip');
  });

  it('rejects multi-line values', () => {
    expect(() => setEntryValue(DETECTOR, 2, 'a\nb')).toThrow();
  });
});

describe('buildEditorModel', () => {
  it('merges included processes and marks where values come from', () => {
    const model = buildEditorModel(source());
    expect(model.sections.map((s) => [s.name, s.own])).toEqual([
      ['_pipeline:_edge', true],
      ['input', false],
      ['downsampler', false],
      ['detector1', true],
      ['detector_output', true],
      ['detector_writer', true],
    ]);
    const rate = model.sections.find((s) => s.name === 'downsampler')!.params[0];
    expect(rate).toMatchObject({ value: '5', file: 'common_input.pipe', line: undefined });
    expect(model.unresolvedIncludes).toEqual([]);
    expect(findDanglingConnections(model)).toEqual([]);
  });

  it('reports includes that could not be read', () => {
    const model = buildEditorModel({ path: 'a.pipe', text: 'include $ENV{X}/b.pipe\n', includes: {} });
    expect(model.unresolvedIncludes).toEqual(['$ENV{X}/b.pipe']);
  });

  it('flags a connection to an undeclared process', () => {
    const model = buildEditorModel({
      path: 'a.pipe', text: 'process a\n  :: x\nconnect from a.out\n        to   missing.in\n', includes: {},
    });
    expect(findDanglingConnections(model)).toHaveLength(1);
  });
});

describe('overrides of included values', () => {
  it('adds a config override block, reuses it, and removes it again', () => {
    let text = DETECTOR;
    let model = buildEditorModel(source(text));
    const rate = model.sections.find((s) => s.name === 'downsampler')!.params[0];
    text = setParamValue(text, rate, '10');
    expect(text).toContain('config downsampler\n  :target_frame_rate                           10\n');

    model = buildEditorModel(source(text));
    const overridden = model.sections.find((s) => s.name === 'downsampler')!.params[0];
    expect(overridden).toMatchObject({
      value: '10', inheritedValue: '5', isOverride: true, file: 'detector.pipe',
    });

    // A second edit changes the override line rather than adding another.
    text = setParamValue(text, overridden, '15');
    expect(text.match(/target_frame_rate/g)).toHaveLength(1);
    expect(text).toContain('15');

    // Another key of the same process joins the existing block.
    text = addOverride(text, 'downsampler', 'burst_frame_count', '3');
    expect(text.match(/^config downsampler$/gm)).toHaveLength(1);

    model = buildEditorModel(source(text));
    const { params } = model.sections.find((s) => s.name === 'downsampler')!;
    text = removeOverride(text, params.find((p) => p.key === 'burst_frame_count')!.line!);
    model = buildEditorModel(source(text));
    text = removeOverride(text, model.sections.find((s) => s.name === 'downsampler')!.params[0].line!);
    expect(text).toBe(DETECTOR);
  });

  it('keeps an overridden path relative to the pipe file', () => {
    const included = 'process detector\n  :: image_object_detector\n  relativepath model = models/a.zip\n';
    const main: PipeSource = {
      path: 'main.pipe',
      text: 'include detector.pipe\n',
      includes: { 'detector.pipe': { path: 'detector.pipe', text: included, includes: {} } },
    };
    const [param] = buildEditorModel(main).sections[0].params;
    const text = setParamValue(main.text, param, 'models/b.zip');
    expect(text).toContain('config detector\n  relativepath model = models/b.zip\n');
    const [updated] = buildEditorModel({ ...main, text }).sections[0].params;
    expect(updated).toMatchObject({ value: 'models/b.zip', relativepath: true, inheritedValue: 'models/a.zip' });
  });

  it('refuses to remove a process\'s own assignment', () => {
    expect(() => removeOverride(DETECTOR, 2)).not.toThrow();
    const [{ line }] = parsePipe(DETECTOR).sections.find((s) => s.name === 'detector1')!.entries;
    expect(() => removeOverride(DETECTOR, line)).toThrow();
  });
});

describe('isKeyParam', () => {
  it('picks tunable values over plumbing', () => {
    const model = buildEditorModel(source());
    const params = model.sections.flatMap((s) => s.params);
    const key = (name: string) => isKeyParam(params.find((p) => p.key === name)!);
    expect(key('detector:netharn:thresh')).toBe(true);
    expect(key('detector:type')).toBe(false);
    expect(key('file_name')).toBe(false);
  });
});

describe('addTracker', () => {
  it('wires a tracker onto the detection writer\'s inputs', () => {
    const model = buildEditorModel(source());
    const wiring = suggestWiring(model);
    expect(wiring).toMatchObject({
      detections: 'detector_output.detected_object_set',
      image: 'downsampler.output_1',
      timestamp: 'downsampler.timestamp',
      fileName: 'downsampler.output_2',
    });
    const text = addTracker(DETECTOR, model, {
      include: 'common_tracker.pipe',
      processType: 'track_objects',
      detections: wiring.detections!,
      image: wiring.image!,
      timestamp: wiring.timestamp!,
      fileName: wiring.fileName!,
    });
    expect(text.startsWith(DETECTOR)).toBe(true);
    const updated = buildEditorModel(source(text));
    expect(hasTracker(updated)).toBe(true);
    expect(findDanglingConnections(updated)).toEqual([]);
    const inputs = updated.connections.filter((c) => c.to.startsWith('tracker.')).map((c) => [c.from, c.to]);
    expect(inputs).toEqual([
      ['downsampler.output_1', 'tracker.image'],
      ['downsampler.timestamp', 'tracker.timestamp'],
      ['detector_output.detected_object_set', 'tracker.detected_object_set'],
    ]);
    expect(updated.connections.some((c) => c.to === 'track_writer.object_track_set')).toBe(true);
    expect(() => addTracker(text, updated, {
      include: 'common_tracker.pipe', processType: 'track_objects', detections: 'a', image: 'b', timestamp: 'c', fileName: 'd',
    })).toThrow(/already has a tracker/);
  });

  it('skips the image input for trackers that do not take one', () => {
    const model = buildEditorModel(source());
    const text = addTracker(DETECTOR, model, {
      body: ['  :: simple_homog_tracker', '  min_iou = 0.01'],
      processType: 'simple_homog_tracker',
      detections: 'detector_output.detected_object_set',
      image: 'downsampler.output_1',
      timestamp: 'downsampler.timestamp',
      fileName: 'downsampler.output_2',
      extraConnections: [['downsampler.output_1', 'stabilizer.image']],
    });
    expect(text).not.toContain('tracker.image');
    expect(text).toContain('connect from downsampler.output_1\n        to   stabilizer.image');
    expect(parsePipe(text).sections.find((s) => s.name === 'tracker')?.processType).toBe('simple_homog_tracker');
  });
});

describe('addClassifier', () => {
  it('inserts a classifier and re-points everything that read the detections', () => {
    const model = buildEditorModel(source());
    const name = uniqueProcessName(model, 'classifier');
    const text = addClassifier(DETECTOR, model, {
      name,
      target: 'detector_output.detected_object_set',
      image: 'downsampler.output_1',
      body: netharnClassifierBody('/models/species.zip'),
    });
    const updated = buildEditorModel(source(text));
    expect(findDanglingConnections(updated)).toEqual([]);
    const edges = updated.connections.map((c) => `${c.from}>${c.to}`);
    expect(edges).toContain('detector_output.detected_object_set>classifier.detected_object_set');
    expect(edges).toContain('classifier.detected_object_set>detector_writer.detected_object_set');
    expect(edges).not.toContain('detector_output.detected_object_set>detector_writer.detected_object_set');
    const classifier = updated.sections.find((s) => s.name === 'classifier')!;
    expect(classifier.processType).toBe('refine_detections');
    expect(classifier.params.find((p) => p.key === 'refiner:netharn:deployed')?.value).toBe('/models/species.zip');
    expect(uniqueProcessName(updated, 'classifier')).toBe('classifier2');
  });

  it('rejects a target nothing in the file reads, and duplicate names', () => {
    const model = buildEditorModel(source());
    const options = { image: 'downsampler.output_1', body: netharnClassifierBody('/m.zip') };
    expect(() => addClassifier(DETECTOR, model, {
      ...options, name: 'classifier', target: 'nobody.detected_object_set',
    })).toThrow(/Nothing in this pipeline file reads/);
    expect(() => addClassifier(DETECTOR, model, {
      ...options, name: 'detector1', target: 'detector1.detected_object_set',
    })).toThrow(/already exists/);
  });
});

describe('relocating pipe text', () => {
  const relocation = {
    resolvePath: (value: string) => `/abs/${value}`,
    resolveInclude: (target: string) => `$ENV{VIAME_INSTALL}/configs/pipelines/${target}`,
  };

  it('makes relativepath values absolute and re-points includes', () => {
    const lines = relocatePipe(DETECTOR, relocation).split('\n');
    expect(lines).toContain('include $ENV{VIAME_INSTALL}/configs/pipelines/common_input.pipe');
    expect(lines).toContain('    :deployed                                  /abs/models/detector.zip');
    expect(lines.join('\n')).not.toContain('relativepath');
  });

  it('keeps the whole key of a colon-separated relativepath entry', () => {
    const text = [
      'process refiner',
      '  :: refine_detections',
      '  relativepath refiner:svm_refiner:model_dir = .',
      '  block refiner:netharn',
      '    relativepath sub:deployed[ro] = models/a.zip # kept',
      '  endblock',
      '',
    ].join('\n');
    const lines = relocatePipe(text, relocation).split('\n');
    expect(lines[2]).toBe('  :refiner:svm_refiner:model_dir               /abs/.');
    expect(lines[4]).toBe('    :sub:deployed[ro]                          /abs/models/a.zip # kept');
    expect(extractProcessBody(text, 'refiner', relocation)[1]).toBe(lines[2]);
  });

  it('extracts a process body that no longer depends on its file', () => {
    const body = extractProcessBody(DETECTOR, 'detector1', relocation);
    expect(body[0]).toBe('  :: image_object_detector');
    expect(body).toContain('    :deployed                                  /abs/models/detector.zip');
    expect(body[body.length - 1]).toBe('  endblock');
    expect(extractProcessBody('process t :: simple_homog_tracker\n  min_iou = 0.01\n', 't', relocation))
      .toEqual(['  :: simple_homog_tracker', '  min_iou = 0.01']);
  });
});
