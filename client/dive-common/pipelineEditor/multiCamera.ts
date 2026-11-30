/**
 * Turn a single-camera detector or tracker pipe into a stereo or multi-camera
 * one, following the layouts VIAME's own multi-camera pipes use:
 *
 * - `2-cam` / `3-cam`: every stage is repeated per camera (`input1`,
 *   `detector1`, ... `track_writer1`, then `input2`, ...), so each camera is
 *   processed on its own and writes its own result file. Every camera's
 *   downsampler takes its timing from camera 1: that keeps the cameras on the
 *   same frames, and it joins them into the single connected graph KWIVER
 *   requires of a pipeline.
 * - `stereo`: the same two-camera repetition behind one shared downsampler,
 *   plus a `measurer` that pairs the left and right results using the
 *   dataset's stereo calibration.
 *
 * Like the rest of the editor's text handling this is pure text in, text out.
 */
import {
  connectLines,
  EditorModel,
  formatEntry,
  parsePipe,
  PipeConnection,
  PipeSection,
  PipeSource,
  Relocation,
  relocatePipe,
  RULE,
} from './pipeText';

export type MultiCameraLayout = 'stereo' | '2-cam' | '3-cam';
/** How a stereo tracker pairs the left and right tracks. */
export type StereoPairing = 'boxes' | 'keypoints';

export const multiCameraLayouts: MultiCameraLayout[] = ['stereo', '2-cam', '3-cam'];

export function cameraCount(layout: MultiCameraLayout): number {
  return layout === '3-cam' ? 3 : 2;
}

/**
 * File name a converted pipe is saved under. DIVE recognises a stereo or
 * N-camera pipeline by its file name, the same way it does for shipped pipes.
 */
export function multiCameraFileName(layout: MultiCameraLayout, tracks: boolean): string {
  const kind = tracks ? 'tracker' : 'detector';
  return layout === 'stereo' ? `stereo_${kind}.pipe` : `${kind}_${layout}.pipe`;
}

/** Pipeline category of a pipe file in the user's pipeline folder. */
export function userPipelineType(fileName: string): string {
  if (/^stereo_.+\.pipe$/.test(fileName)) return 'stereo';
  const cameras = fileName.match(/_([23])-cam\.pipe$/);
  return cameras ? `${cameras[1]}-cam` : 'trained';
}

/* ------------------------------------------------------------------------- *
 * Flattening
 * ------------------------------------------------------------------------- */

const END_OF_FILE = /^#\s*-+\s*end of file\s*-+\s*$/i;
const isFiller = (line: string) => !line.trim() || line.trim().startsWith('#');

/**
 * One self-contained pipe: every include replaced by the text it names, and
 * every `relativepath` value made absolute for the file it was written in.
 * Repeating a stage per camera needs this, because an included file declares
 * its processes under fixed names.
 */
export function flattenPipe(source: PipeSource, relocationFor: (path: string) => Relocation): string {
  const flatten = (file: PipeSource, top: boolean): string[] => {
    const relocation = relocationFor(file.path);
    // Includes are replaced below, so their targets are left as written.
    const text = relocatePipe(file.text, { ...relocation, resolveInclude: (target) => target });
    const { lines, includes } = parsePipe(text);
    [...includes].sort((a, b) => b.line - a.line).forEach((include) => {
      const child = file.includes[include.path];
      if (!child) {
        throw new Error(`The included file "${include.path}" could not be read, so this pipeline cannot be converted`);
      }
      const name = child.path.split(/[\\/]/).pop();
      lines.splice(include.line, 1, `# ---- from ${name} ----`, ...flatten(child, false));
    });
    let start = 0;
    if (!top) {
      // An included file's title block describes that file, not this pipe.
      while (start < lines.length && isFiller(lines[start])) start += 1;
    }
    return lines.slice(start).filter((line) => !END_OF_FILE.test(line.trim()));
  };
  return flatten(source, true).join('\n');
}

/* ------------------------------------------------------------------------- *
 * Reading the single-camera layout
 * ------------------------------------------------------------------------- */

interface Graph {
  processes: { name: string; type?: string }[];
  connections: { from: string; to: string }[];
}

interface CameraPlan {
  /** The `video_input` process; becomes `input1..N`. */
  input: string;
  /** Writer that becomes `track_writer1..N`, when the pipe writes tracks. */
  trackWriter?: string;
  /** Writer that becomes `detector_writer1..N`, when it does not. */
  detectorWriter?: string;
  /** Detection writers left out because the pipe also writes tracks. */
  droppedWriters: string[];
  /**
   * A downsampler in the standard position (fed only by the input, read only
   * for the frame, its file name and its timestamp). It is what ties the
   * cameras together: shared outright by a stereo pair, timed from camera 1
   * otherwise.
   */
  downsampler?: string;
}

const processOf = (endpoint: string) => endpoint.split('.')[0];
const portOf = (endpoint: string) => endpoint.split('.').slice(1).join('.');

const SHARED_INPUT_PORTS: Record<string, string> = {
  image: 'input_1', file_name: 'input_2', frame_rate: 'frame_rate', timestamp: 'timestamp',
};

function planCameras(graph: Graph): CameraPlan {
  const ofType = (type: string) => graph.processes.filter((p) => p.type === type).map((p) => p.name);
  const inputs = ofType('video_input');
  if (inputs.length > 1 || graph.processes.some((p) => p.name === 'measurer')) {
    throw new Error('This pipeline already reads more than one camera');
  }
  if (!inputs.length) {
    throw new Error('This pipeline has no video_input process to repeat for each camera');
  }
  const [input] = inputs;
  const trackWriters = ofType('write_object_track');
  const detectorWriters = ofType('detected_object_output');
  if (!trackWriters.length && !detectorWriters.length) {
    throw new Error('This pipeline writes no detections or tracks, so there is nothing to produce for each camera');
  }
  const pick = (names: string[], preferred: string) => (names.includes(preferred) ? preferred : names[0]);

  let downsampler: string | undefined;
  const downsamplers = ofType('downsample');
  if (downsamplers.length === 1) {
    const [candidate] = downsamplers;
    const into = graph.connections.filter((c) => processOf(c.to) === candidate);
    const outOf = graph.connections.filter((c) => processOf(c.from) === candidate);
    const standardInputs = into.length > 0 && into.every((c) => processOf(c.from) === input
      && SHARED_INPUT_PORTS[portOf(c.from)] === portOf(c.to));
    const standardOutputs = outOf.every((c) => ['output_1', 'output_2', 'timestamp'].includes(portOf(c.from)));
    if (standardInputs && standardOutputs) downsampler = candidate;
  }

  return {
    input,
    ...(trackWriters.length
      ? { trackWriter: pick(trackWriters, 'track_writer') }
      : { detectorWriter: pick(detectorWriters, 'detector_writer') }),
    droppedWriters: trackWriters.length ? detectorWriters : [],
    downsampler,
  };
}

const NEEDS_DOWNSAMPLER = 'Processing cameras independently needs a downsampler directly after the input '
  + '(as in common_default_input_with_downsampler.pipe) to keep the cameras in step';

function modelGraph(model: EditorModel): Graph {
  return {
    processes: model.sections
      .filter((section) => section.kind === 'process')
      .map((section) => ({ name: section.name, type: section.processType })),
    connections: model.connections,
  };
}

/** Why a pipeline cannot be converted (to one layout, or to any), or '' when it can. */
export function multiCameraBlocker(model: EditorModel, layout?: MultiCameraLayout): string {
  if (model.unresolvedIncludes.length) {
    return 'An included file could not be read';
  }
  try {
    const plan = planCameras(modelGraph(model));
    return layout && layout !== 'stereo' && !plan.downsampler ? NEEDS_DOWNSAMPLER : '';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Whether the pipeline writes tracks (as opposed to per-frame detections). */
export function writesTracks(model: EditorModel): boolean {
  return model.sections.some((section) => section.processType === 'write_object_track');
}

/* ------------------------------------------------------------------------- *
 * Conversion
 * ------------------------------------------------------------------------- */

export interface MultiCameraOptions {
  layout: MultiCameraLayout;
  /** Title for the new pipe's header. */
  title: string;
  /** Name of the pipeline it was made from, for the description. */
  sourceName: string;
  /** Stereo tracker pipelines only; defaults to 'boxes'. */
  pairing?: StereoPairing;
}

const DIVE_PARAM_LABEL = /(DIVE_PARAM\s*\[\s*")([^"]+)(")/i;
const MEASURER = 'measurer';

function header(options: MultiCameraOptions, tracks: boolean): string[] {
  const cameras = cameraCount(options.layout);
  const what = tracks ? 'tracker' : 'detector';
  const sentences = options.layout === 'stereo'
    ? [
      `Stereo version of "${options.sourceName}", made in the DIVE pipeline editor.`,
      `Runs the ${what} on the left and right cameras, then pairs the two cameras' results`,
      'and measures them using the stereo calibration.',
      'Outputs to computed_tracks1.csv and computed_tracks2.csv.',
    ]
    : [
      `${cameras}-camera version of "${options.sourceName}", made in the DIVE pipeline editor.`,
      `Runs the ${what} on each camera independently and writes one result file per camera.`,
    ];
  return [
    RULE,
    `# Title: ${options.title}`,
    '#',
    `# Description: ${sentences[0]}`,
    ...sentences.slice(1).map((sentence) => `# ${sentence}`),
    ...(options.layout === 'stereo' ? ['#', '# Requires Calibration: True'] : []),
    RULE,
  ];
}

function trackMeasurer(pairing: StereoPairing): string[] {
  const keypoints = pairing === 'keypoints';
  return [
    `process ${MEASURER}`,
    '  :: compute_measurements',
    formatEntry('  ', 'calibration_file', './calibration_matrices.npz'),
    formatEntry('  ', 'min_track_states', '0'),
    '',
    ...(keypoints
      ? ['  # Left and right tracks are paired by projecting head/tail keypoints across cameras.']
      : [
        '  # Left and right tracks are paired by box overlap after projecting across cameras.',
        '  # Lengths are only measured for detections that carry head/tail keypoints.',
      ]),
    formatEntry('  ', 'detection_pairing_method', keypoints ? 'keypoint_projection' : 'epipolar_iou'),
    formatEntry('  ', 'detection_pairing_threshold', keypoints ? '50.0' : '0.1'),
    formatEntry('  ', 'detection_pairing_require_class_match', 'false'),
    '',
    '  # Pairings are resolved once at the end so track IDs never shift mid-run.',
    formatEntry('  ', 'accumulate_track_pairings', 'true'),
    formatEntry('  ', 'pairing_resolution_method', 'most_likely'),
    formatEntry('  ', 'output_unmatched', 'true'),
    formatEntry('  ', 'average_stereo_classes', 'true'),
    formatEntry('  ', 'class_averaging_method', 'weighted_scaled_by_conf'),
    formatEntry('  ', 'length_aggregation_method', 'median'),
  ];
}

function detectionMeasurer(): string[] {
  return [
    `process ${MEASURER}`,
    '  :: measure_using_stereo',
    formatEntry('  ', 'calibration_file', './calibration_matrices.npz'),
    formatEntry('  ', 'average_stereo_classes', 'true'),
    formatEntry('  ', 'class_averaging_method', 'weighted_scaled_by_conf'),
  ];
}

/**
 * Rewrite flattened single-camera pipe text (see `flattenPipe`) for a stereo
 * pair or for 2 or 3 independent cameras.
 */
export function toMultiCamera(flatText: string, options: MultiCameraOptions): string {
  const parsed = parsePipe(flatText);
  if (parsed.includes.length) {
    throw new Error('Includes must be flattened before a pipeline is converted');
  }
  const processes = parsed.sections.filter((section) => section.kind === 'process');
  const names = new Set(processes.map((section) => section.name));
  const plan = planCameras({
    processes: processes.map((section) => ({ name: section.name, type: section.processType })),
    connections: parsed.connections,
  });
  const stereo = options.layout === 'stereo';
  const cameras = cameraCount(options.layout);
  // A stereo pair shares one downsampler, the way
  // common_stereo_input_with_downsampler.pipe does.
  const shared = stereo ? plan.downsampler : undefined;
  if (!stereo && !plan.downsampler) {
    throw new Error(NEEDS_DOWNSAMPLER);
  }
  const tracks = !!plan.trackWriter;
  // A stereo detector's writers are replaced by track writers after the measurer.
  const dropped = new Set([
    ...plan.droppedWriters,
    ...(stereo && plan.detectorWriter ? [plan.detectorWriter] : []),
  ]);

  const reserved: Record<string, string> = { [plan.input]: 'input' };
  if (plan.trackWriter) reserved[plan.trackWriter] = 'track_writer';
  if (plan.detectorWriter) reserved[plan.detectorWriter] = 'detector_writer';
  const cameraName = (name: string, camera: number) => {
    if (name === shared) return name;
    if (reserved[name]) return `${reserved[name]}${camera}`;
    return /\d$/.test(name) ? `${name}_cam${camera}` : `${name}${camera}`;
  };
  const cameraNumbers = Array.from({ length: cameras }, (_, index) => index + 1);
  const produced = [...names].filter((name) => !dropped.has(name))
    .flatMap((name) => (name === shared ? [name] : cameraNumbers.map((camera) => cameraName(name, camera))));
  const clash = produced.find((name, index) => produced.indexOf(name) !== index);
  if (clash) {
    throw new Error(`Repeating this pipeline per camera would declare "${clash}" twice; rename that process first`);
  }

  const mapEndpoint = (endpoint: string, camera: number) => {
    const name = processOf(endpoint);
    const port = portOf(endpoint);
    if (name === shared) {
      const slot = port.match(/^(input|output)_([12])$/);
      return slot ? `${name}.${slot[1]}_${2 * (camera - 1) + Number(slot[2])}` : endpoint;
    }
    return names.has(name) ? `${cameraName(name, camera)}.${port}` : endpoint;
  };
  const sourceOf = (to: string) => parsed.connections.find((c) => c.to === to)?.from;

  type Chunk = { leading: string[]; section?: PipeSection; connection?: PipeConnection };
  const statements = [
    ...parsed.sections.map((section) => ({ start: section.line, end: section.endLine, section })),
    ...parsed.connections.map((connection) => ({ start: connection.line, end: connection.endLine, connection })),
  ].sort((a, b) => a.start - b.start);
  const chunks: Chunk[] = statements.map((statement, index) => ({
    // What precedes the first statement is the old title block.
    leading: index === 0 ? [] : parsed.lines.slice(statements[index - 1].end + 1, statement.start),
    section: 'section' in statement ? statement.section : undefined,
    connection: 'connection' in statement ? statement.connection : undefined,
  }));
  const ownerOf = (section: PipeSection) => section.name.split(':')[0];
  const isShared = ({ section }: Chunk) => !!section && section.kind === 'config' && !names.has(ownerOf(section));

  const sectionLines = (section: PipeSection, camera: number): string[] => {
    const owner = ownerOf(section);
    const lines = parsed.lines.slice(section.line, section.endLine + 1);
    lines[0] = lines[0].replace(
      new RegExp(`^(\\s*${section.kind}\\s+)${owner.replace(/[-.]/g, '\\$&')}`, 'i'),
      `$1${cameraName(owner, camera)}`,
    );
    // The same run-time parameter now exists once per camera.
    return owner === shared
      ? lines
      : lines.map((line) => line.replace(DIVE_PARAM_LABEL, `$1$2 (camera ${camera})$3`));
  };

  const cameraLines = (camera: number): string[] => chunks.filter((chunk) => !isShared(chunk))
    .flatMap(({ leading, section, connection }) => {
      if (section) {
        const owner = ownerOf(section);
        if (dropped.has(owner) || (owner === shared && camera > 1)) return [];
        return [...leading, ...sectionLines(section, camera)];
      }
      if (!connection) return [];
      const { from, to } = connection;
      if (dropped.has(processOf(from)) || dropped.has(processOf(to))) return [];
      // Timing (timestamp, frame rate) comes from the first camera only.
      const timing = processOf(to) === plan.downsampler && camera > 1 && !/^input_/.test(portOf(to));
      if (timing && shared) return [];
      const target = stereo && tracks && to === `${plan.trackWriter}.object_track_set`
        ? `${MEASURER}.object_track_set${camera}`
        : mapEndpoint(to, camera);
      return [...leading, ...connectLines(mapEndpoint(from, timing ? 1 : camera), target)];
    });

  const out: string[] = [...header(options, tracks), ''];
  chunks.filter(isShared).forEach(({ leading, section }) => {
    const { line, endLine } = section as PipeSection;
    out.push(...leading, ...parsed.lines.slice(line, endLine + 1), '');
  });
  if (plan.droppedWriters.length) {
    out.push(
      `# The detection writer${plan.droppedWriters.length > 1 ? 's' : ''} of the single-camera pipeline `
      + `(${plan.droppedWriters.join(', ')}) ${plan.droppedWriters.length > 1 ? 'are' : 'is'} left out:`,
      '# DIVE reads one result file per camera, and that file holds the tracks.',
      '',
    );
  }
  cameraNumbers.forEach((camera) => {
    out.push(RULE, `# Camera ${camera}`, RULE, '', ...cameraLines(camera), '');
  });

  if (stereo) {
    const timestamp = sourceOf(`${plan.trackWriter ?? plan.detectorWriter}.timestamp`) ?? `${plan.input}.timestamp`;
    out.push(RULE, '# Stereo measurement', RULE, '');
    if (plan.trackWriter) {
      const frame = parsed.connections.some((c) => c.to === `${plan.downsampler}.input_1`)
        ? `${plan.downsampler}.output_1`
        : `${plan.input}.image`;
      out.push(
        ...trackMeasurer(options.pairing ?? 'boxes'),
        '',
        ...cameraNumbers.flatMap((camera) => connectLines(mapEndpoint(frame, camera), `${MEASURER}.image${camera}`)),
        ...connectLines(mapEndpoint(timestamp, 1), `${MEASURER}.timestamp`),
        ...cameraNumbers.flatMap((camera) => connectLines(
          `${MEASURER}.object_track_set${camera}`,
          `${cameraName(plan.trackWriter as string, camera)}.object_track_set`,
        )),
        '',
      );
    } else {
      const writer = plan.detectorWriter as string;
      const detections = sourceOf(`${writer}.detected_object_set`);
      if (!detections) {
        throw new Error(`Nothing is connected to ${writer}.detected_object_set, so there are no detections to measure`);
      }
      const fileName = sourceOf(`${writer}.image_file_name`) ?? `${plan.input}.file_name`;
      out.push(
        ...detectionMeasurer(),
        '',
        ...cameraNumbers.flatMap((camera) => connectLines(
          mapEndpoint(detections, camera),
          `${MEASURER}.detected_object_set${camera}`,
        )),
        ...connectLines(mapEndpoint(timestamp, 1), `${MEASURER}.timestamp`),
        '',
      );
      cameraNumbers.forEach((camera) => out.push(
        `process track_writer${camera}`,
        '  :: write_object_track',
        formatEntry('  ', 'file_name', `computed_tracks${camera}.csv`),
        formatEntry('  ', 'writer:type', 'viame_csv'),
        '',
        ...connectLines(`${MEASURER}.object_track_set${camera}`, `track_writer${camera}.object_track_set`),
        ...connectLines(mapEndpoint(timestamp, camera), `track_writer${camera}.timestamp`),
        ...connectLines(mapEndpoint(fileName, camera), `track_writer${camera}.image_file_name`),
        '',
      ));
    }
  }

  // One blank line between blocks, however the pieces were spaced.
  const tidy = out.map((line) => line.trimEnd())
    .filter((line, index, all) => line || (index > 0 && all[index - 1]));
  return `${tidy.join(parsed.eol)}${parsed.eol}`;
}
