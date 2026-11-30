/**
 * Line-preserving reader and editor for KWIVER .pipe files.
 *
 * The pipeline editor changes pipes people also maintain by hand, so every
 * edit here is a targeted text change: a value is replaced inside its line, a
 * stage is inserted as new lines, and everything else (comments, alignment,
 * ordering) is left exactly as it was written.
 *
 * This module is pure text in, text out. Reading files, resolving includes and
 * choosing where a pipe is saved belong to the platform backend.
 */
import type { PipelineParamType } from 'dive-common/apispec';

export interface PipeDiveParam {
  label: string;
  type: PipelineParamType;
  type_props: string[];
  required: boolean;
}

export interface PipeEntry {
  /** 0-based line of the assignment. */
  line: number;
  /** Key inside its section, enclosing blocks joined with ':'. */
  key: string;
  value: string;
  relativepath: boolean;
  /** [start, end) columns of the value on its line. */
  valueSpan: [number, number];
  /** Trailing comment on the line, without any DIVE_PARAM annotation. */
  comment: string;
  /** Comment lines directly above the assignment. */
  description: string;
  diveParam?: PipeDiveParam;
}

export interface PipeSection {
  kind: 'process' | 'config';
  /** Process name, or the key of a `config <key>` block. */
  name: string;
  /** The `:: type` of a process. */
  processType?: string;
  line: number;
  /** Last line that belongs to the section (inclusive). */
  endLine: number;
  entries: PipeEntry[];
}

export interface PipeConnection {
  /** `process.port` */
  from: string;
  to: string;
  line: number;
  endLine: number;
  fromLine: number;
}

export interface PipeInclude {
  path: string;
  line: number;
}

export interface ParsedPipe {
  lines: string[];
  eol: string;
  sections: PipeSection[];
  connections: PipeConnection[];
  includes: PipeInclude[];
}

/** Column VIAME pipes align values to. */
const VALUE_COLUMN = 47;
const OVERRIDE_MARKER = '# Parameter overrides set in the DIVE pipeline editor';
const DIVE_PARAM_PATTERN = /DIVE_PARAM\s*\[\s*"([^"]+)"\s*,\s*([^\]]+?)\s*\]/i;

function splitLines(text: string): { lines: string[]; eol: string } {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return { lines: text.replace(/\r\n/g, '\n').split('\n'), eol };
}

function joinLines(lines: string[], eol: string): string {
  return lines.join(eol);
}

/** Index of the `#` that starts a comment, or the line length when there is none. */
export function commentStart(line: string): number {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return i;
    }
  }
  return line.length;
}

function parseDiveParam(comment: string): PipeDiveParam | undefined {
  const match = comment.match(DIVE_PARAM_PATTERN);
  if (!match) return undefined;
  const args = match[2].split(',').map((arg) => arg.trim());
  const rest = args.slice(1);
  return {
    label: match[1],
    type: args[0] as PipelineParamType,
    type_props: rest.filter((arg) => arg.toLowerCase() !== 'required'),
    required: rest.some((arg) => arg.toLowerCase() === 'required'),
  };
}

const ENTRY_PATTERN = /^(\s*)(relativepath\s+)?(:?)([\w.:-]+)((?:\[[\w,\s]*\])?)(\s*=\s*|\s+|$)/;

export function parsePipe(text: string): ParsedPipe {
  const { lines, eol } = splitLines(text);
  const sections: PipeSection[] = [];
  const connections: PipeConnection[] = [];
  const includes: PipeInclude[] = [];

  let current: PipeSection | null = null;
  let blocks: string[] = [];
  let pendingComment: string[] = [];
  let openConnection: { from: string; line: number } | null = null;

  const startSection = (section: PipeSection) => {
    sections.push(section);
    current = section;
    blocks = [];
  };
  const endSection = () => {
    current = null;
    blocks = [];
  };

  lines.forEach((line, index) => {
    const split = commentStart(line);
    const code = line.slice(0, split).trimEnd();
    const statement = code.trim();
    if (!statement) {
      const commentText = line.slice(split + 1).trim();
      if (split < line.length && commentText && !/^[=\-*#\s]+$/.test(commentText)) {
        pendingComment.push(commentText);
      } else {
        pendingComment = [];
      }
      return;
    }
    const description = pendingComment.join(' ');
    pendingComment = [];

    if (openConnection) {
      const toMatch = statement.match(/^to\s+(\S+)$/i);
      if (toMatch) {
        connections.push({
          from: openConnection.from,
          to: toMatch[1],
          line: openConnection.line,
          endLine: index,
          fromLine: openConnection.line,
        });
        openConnection = null;
        return;
      }
      openConnection = null;
    }

    const connectMatch = statement.match(/^connect\s+from\s+(\S+)(?:\s+to\s+(\S+))?$/i);
    if (connectMatch) {
      endSection();
      if (connectMatch[2]) {
        connections.push({
          from: connectMatch[1], to: connectMatch[2], line: index, endLine: index, fromLine: index,
        });
      } else {
        openConnection = { from: connectMatch[1], line: index };
      }
      return;
    }

    const includeMatch = statement.match(/^include\s+(.+)$/i);
    if (includeMatch) {
      endSection();
      includes.push({ path: includeMatch[1].trim(), line: index });
      return;
    }

    const processMatch = statement.match(/^process\s+([\w-]+)(?:\s*::\s*(\S+))?$/i);
    if (processMatch) {
      startSection({
        kind: 'process',
        name: processMatch[1],
        processType: processMatch[2],
        line: index,
        endLine: index,
        entries: [],
      });
      return;
    }

    const configMatch = statement.match(/^config\s+([\w:.-]+)$/i);
    if (configMatch) {
      startSection({
        kind: 'config', name: configMatch[1], line: index, endLine: index, entries: [],
      });
      return;
    }

    if (/^cluster\b/i.test(statement)) {
      endSection();
      return;
    }

    // Narrowed away by the closures above; the section is whatever is open now.
    const section = current as PipeSection | null;
    if (!section) return;

    const typeMatch = statement.match(/^::\s*(\S+)$/);
    if (typeMatch) {
      [, section.processType] = typeMatch;
      section.endLine = index;
      return;
    }
    const blockMatch = statement.match(/^block\s+([\w:.-]+)$/i);
    if (blockMatch) {
      blocks.push(blockMatch[1]);
      section.endLine = index;
      return;
    }
    if (/^endblock$/i.test(statement)) {
      blocks.pop();
      section.endLine = index;
      return;
    }

    const entryMatch = code.match(ENTRY_PATTERN);
    if (!entryMatch) return;
    const [matched, , relativepath, colon, key, , separator] = entryMatch;
    // A bare word is not an assignment: require `:key`, `relativepath` or `=`.
    if (!colon && !relativepath && !separator.includes('=')) return;
    const valueStart = matched.length;
    const value = code.slice(valueStart);
    const comment = line.slice(split + 1).trim();
    section.entries.push({
      line: index,
      key: [...blocks, key].join(':'),
      value,
      relativepath: !!relativepath,
      valueSpan: [valueStart, valueStart + value.length],
      comment: comment.replace(DIVE_PARAM_PATTERN, '').trim(),
      description,
      diveParam: parseDiveParam(comment),
    });
    section.endLine = index;
  });

  return {
    lines, eol, sections, connections, includes,
  };
}

function assertValue(value: string) {
  if (/[\r\n]/.test(value)) {
    throw new Error('A parameter value cannot span lines');
  }
}

function findEntry(parsed: ParsedPipe, line: number): { section: PipeSection; entry: PipeEntry } {
  for (let i = 0; i < parsed.sections.length; i += 1) {
    const section = parsed.sections[i];
    const entry = section.entries.find((candidate) => candidate.line === line);
    if (entry) return { section, entry };
  }
  throw new Error(`No parameter is assigned on line ${line + 1}`);
}

/** Replace the value assigned on a line, leaving the rest of the line alone. */
export function setEntryValue(text: string, line: number, value: string): string {
  assertValue(value);
  const parsed = parsePipe(text);
  const { entry } = findEntry(parsed, line);
  const source = parsed.lines[line];
  const [start, end] = entry.valueSpan;
  const head = source.slice(0, start);
  const gap = head.length && !/[\s]$/.test(head) ? ' ' : '';
  parsed.lines[line] = `${head}${gap}${value.trim()}${source.slice(end)}`;
  return joinLines(parsed.lines, parsed.eol);
}

export function formatEntry(indent: string, key: string, value: string): string {
  const head = `${indent}:${key}`;
  return `${head.padEnd(Math.max(VALUE_COLUMN, head.length + 1))}${value}`;
}

/**
 * Assign `section:key` from the pipe's own file, for a value that is declared
 * in an included file. Uses the `config <process>` override form, which KWIVER
 * applies after the included declaration.
 *
 * A `relativepath` value stays one, so it keeps resolving against a pipe
 * file's folder rather than the folder the pipeline happens to run from.
 */
export function addOverride(
  text: string,
  sectionName: string,
  key: string,
  value: string,
  relativepath = false,
): string {
  assertValue(value);
  const parsed = parsePipe(text);
  const newLine = relativepath
    ? `  relativepath ${key} = ${value.trim()}`
    : formatEntry('  ', key, value.trim());
  const existing = [...parsed.sections].reverse()
    .find((section) => section.kind === 'config' && section.name === sectionName);
  if (existing) {
    parsed.lines.splice(existing.endLine + 1, 0, newLine);
    return joinLines(parsed.lines, parsed.eol);
  }
  const { lines } = parsed;
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.includes(OVERRIDE_MARKER)) {
    lines.push('', OVERRIDE_MARKER);
  }
  lines.push('', `config ${sectionName}`, newLine, '');
  return joinLines(lines, parsed.eol);
}

/**
 * Remove an assignment made in a `config` override block so the included
 * value applies again. An override block left empty is removed with it.
 */
export function removeOverride(text: string, line: number): string {
  const parsed = parsePipe(text);
  const { section } = findEntry(parsed, line);
  if (section.kind !== 'config') {
    throw new Error('Only a config override can be removed');
  }
  const { lines } = parsed;
  if (section.entries.length > 1) {
    lines.splice(line, 1);
    return joinLines(lines, parsed.eol);
  }
  let start = section.line;
  let end = section.endLine;
  while (end + 1 < lines.length && !lines[end + 1].trim()) end += 1;
  lines.splice(start, end - start + 1);
  // Drop the marker once the last override under it is gone.
  while (start > 0 && !lines[start - 1].trim()) start -= 1;
  const markerOrphaned = start > 0 && lines[start - 1] === OVERRIDE_MARKER
    && lines.slice(start).every((rest) => !rest.trim());
  if (markerOrphaned) {
    lines.splice(start - 1);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    lines.push('');
  }
  return joinLines(lines, parsed.eol);
}

/* ------------------------------------------------------------------------- *
 * Editor model: the pipe's own file merged with what it includes
 * ------------------------------------------------------------------------- */

/** A pipe file and the files it includes, keyed by the include text as written. */
export interface PipeSource {
  path: string;
  text: string;
  /** null when the include could not be resolved or read. */
  includes: Record<string, PipeSource | null>;
}

export interface EditorParam {
  section: string;
  key: string;
  value: string;
  /** File the effective value is assigned in. */
  file: string;
  /** Line of the assignment when it is in the pipe's own file. */
  line?: number;
  /** True when `line` is inside a `config` override block of the own file. */
  isOverride: boolean;
  /** The included value an own-file assignment replaces. */
  inheritedValue?: string;
  relativepath: boolean;
  description: string;
  comment: string;
  diveParam?: PipeDiveParam;
}

export interface EditorSection {
  kind: 'process' | 'config';
  name: string;
  processType?: string;
  /** File that declares the section. */
  file: string;
  /** True when the section is declared in the pipe's own file. */
  own: boolean;
  params: EditorParam[];
}

export interface EditorConnection {
  from: string;
  to: string;
  own: boolean;
  line: number;
  endLine: number;
}

export interface EditorModel {
  sections: EditorSection[];
  connections: EditorConnection[];
  /** Include text of every include that could not be read. */
  unresolvedIncludes: string[];
}

export function buildEditorModel(source: PipeSource): EditorModel {
  const sections: EditorSection[] = [];
  const connections: EditorConnection[] = [];
  const unresolvedIncludes: string[] = [];
  const visited = new Set<string>();

  const findSection = (name: string, kind?: 'process' | 'config') => sections
    .find((section) => section.name === name && (!kind || section.kind === kind));

  function assign(target: EditorSection, key: string, entry: PipeEntry, file: string, own: boolean, isOverride: boolean) {
    const previous = target.params.find((param) => param.key === key);
    const next: EditorParam = {
      section: target.name,
      key,
      value: entry.value,
      file,
      line: own ? entry.line : undefined,
      isOverride: own && isOverride,
      relativepath: entry.relativepath,
      description: entry.description || previous?.description || '',
      comment: entry.comment || previous?.comment || '',
      diveParam: entry.diveParam ?? previous?.diveParam,
    };
    if (previous) {
      if (own && previous.line === undefined) {
        next.inheritedValue = previous.value;
      } else if (own) {
        next.inheritedValue = previous.inheritedValue;
      }
      target.params.splice(target.params.indexOf(previous), 1, next);
    } else {
      target.params.push(next);
    }
  }

  function walk(file: PipeSource, own: boolean) {
    if (visited.has(file.path)) return;
    visited.add(file.path);
    const parsed = parsePipe(file.text);
    type Step = { line: number; include?: PipeInclude; section?: PipeSection };
    const steps: Step[] = [
      ...parsed.includes.map((include) => ({ line: include.line, include })),
      ...parsed.sections.map((section) => ({ line: section.line, section })),
    ].sort((a, b) => a.line - b.line);

    steps.forEach(({ include, section }) => {
      if (include) {
        const child = file.includes[include.path];
        if (child) {
          walk(child, false);
        } else {
          unresolvedIncludes.push(include.path);
        }
        return;
      }
      if (!section) return;
      if (section.kind === 'process') {
        let target = findSection(section.name, 'process');
        if (!target) {
          target = {
            kind: 'process', name: section.name, processType: section.processType, file: file.path, own, params: [],
          };
          sections.push(target);
        }
        const processSection = target;
        section.entries.forEach((entry) => assign(processSection, entry.key, entry, file.path, own, false));
        return;
      }
      // `config <process>[:block]` assigns into a process declared earlier.
      const [head, ...rest] = section.name.split(':');
      const processTarget = findSection(head, 'process');
      if (processTarget) {
        section.entries.forEach((entry) => {
          assign(processTarget, [...rest, entry.key].join(':'), entry, file.path, own, true);
        });
        return;
      }
      let target = findSection(section.name, 'config');
      const declaredHere = !target;
      if (!target) {
        target = {
          kind: 'config', name: section.name, file: file.path, own, params: [],
        };
        sections.push(target);
      }
      const configSection = target;
      // A config block repeated in the own file overrides the included one.
      section.entries.forEach((entry) => assign(
        configSection,
        entry.key,
        entry,
        file.path,
        own,
        !declaredHere && !configSection.own,
      ));
    });

    parsed.connections.forEach((connection) => connections.push({
      from: connection.from, to: connection.to, own, line: connection.line, endLine: connection.endLine,
    }));
  }

  walk(source, true);
  return { sections, connections, unresolvedIncludes };
}

/** Change a parameter, in place when the pipe assigns it, as an override when an include does. */
export function setParamValue(text: string, param: EditorParam, value: string): string {
  if (param.line !== undefined) {
    return setEntryValue(text, param.line, value);
  }
  return addOverride(text, param.section, param.key, value, param.relativepath);
}

const KEY_PARAM_PATTERN = /(thresh|pairing|calibration|confidence|nms|overlap|prior|scale|chip|batch_size|gpu|iou|track_buffer|frame_rate|deployed|weight|model|min_|max_|_min|_max)/i;

/** Whether a parameter is one people commonly tune, as opposed to plumbing. */
export function isKeyParam(param: EditorParam): boolean {
  if (param.diveParam) return true;
  const leaf = param.key.split(':').pop() ?? param.key;
  if (leaf === 'type') return false;
  return KEY_PARAM_PATTERN.test(leaf);
}

/** Connections that name a process no file declares. */
export function findDanglingConnections(model: EditorModel): string[] {
  if (model.unresolvedIncludes.length) return [];
  const names = new Set(model.sections.filter((s) => s.kind === 'process').map((s) => s.name));
  const problems: string[] = [];
  model.connections.forEach(({ from, to }) => {
    [from, to].forEach((endpoint) => {
      const processName = endpoint.split('.')[0];
      if (!names.has(processName)) {
        problems.push(`"${endpoint}" is connected but no process named "${processName}" is declared`);
      }
    });
  });
  return [...new Set(problems)];
}

/* ------------------------------------------------------------------------- *
 * Adding stages
 * ------------------------------------------------------------------------- */

/** Input ports each supported tracker process type needs connected. */
export const TRACKER_INPUT_PORTS: Record<string, string[]> = {
  track_objects: ['image', 'timestamp', 'detected_object_set'],
  simple_homog_tracker: ['timestamp', 'detected_object_set'],
};
const TRACKER_PROCESS_TYPES = Object.keys(TRACKER_INPUT_PORTS);

export function hasTracker(model: EditorModel): boolean {
  return model.sections.some((section) => section.kind === 'process'
    && (TRACKER_PROCESS_TYPES.includes(section.processType ?? '') || section.name === 'track_writer'));
}

export interface StageWiring {
  /** Detection outputs a stage can be attached to. */
  detectionSources: string[];
  /** Image outputs a stage can read frames from. */
  imageSources: string[];
  detections?: string;
  image?: string;
  timestamp?: string;
  fileName?: string;
}

/**
 * Work out where a new stage should connect, from how the pipe already feeds
 * its detection writer.
 */
export function suggestWiring(model: EditorModel): StageWiring {
  const typeOf = (name: string) => model.sections
    .find((section) => section.kind === 'process' && section.name === name)?.processType;
  const sourceOf = (to: string) => model.connections.find((c) => c.to === to)?.from;
  const unique = (values: string[]) => [...new Set(values)];

  const detectionSources = unique(model.connections
    .filter((c) => c.from.endsWith('.detected_object_set'))
    .map((c) => c.from));
  const imageSources = unique(model.connections
    .filter((c) => /\.(image|output_1)$/.test(c.from) || c.to.endsWith('.image'))
    .map((c) => c.from));

  const writers = model.sections
    .filter((section) => section.kind === 'process' && section.processType === 'detected_object_output')
    .map((section) => section.name);
  const writer = writers.includes('detector_writer') ? 'detector_writer' : writers[0];
  const detections = (writer && sourceOf(`${writer}.detected_object_set`))
    || detectionSources.find((source) => source.startsWith('detector_output.'))
    || detectionSources[detectionSources.length - 1];
  const timestamp = (writer && sourceOf(`${writer}.timestamp`))
    || model.connections.find((c) => c.from.endsWith('.timestamp'))?.from;
  const fileName = (writer && sourceOf(`${writer}.image_file_name`))
    || model.connections.find((c) => c.to.endsWith('.image_file_name'))?.from;

  // Prefer the frame the timestamp travels with; the detector's own input may
  // have been converted or cropped on the way in.
  const timestampProcess = timestamp?.split('.')[0];
  const image = imageSources.find((source) => source === `${timestampProcess}.output_1`)
    || imageSources.find((source) => source === `${timestampProcess}.image`)
    || model.connections.find((c) => c.to.endsWith('.image')
      && typeOf(c.to.split('.')[0]) === 'image_object_detector')?.from
    || imageSources[0];

  return {
    detectionSources, imageSources, detections, image, timestamp, fileName,
  };
}

export function uniqueProcessName(model: EditorModel, base: string): string {
  const names = new Set(model.sections.map((section) => section.name));
  if (!names.has(base)) return base;
  let suffix = 2;
  while (names.has(`${base}${suffix}`)) suffix += 1;
  return `${base}${suffix}`;
}

export function connectLines(from: string, to: string): string[] {
  return [`connect from ${from}`, `        to   ${to}`];
}

function appendBlock(text: string, block: string[]): string {
  const { lines, eol } = splitLines(text);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return joinLines([...lines, '', ...block, ''], eol);
}

export const RULE = `# ${'='.repeat(77)}`;

export interface AddTrackerOptions {
  /** `include` target that declares `process tracker`... */
  include?: string;
  /** ...or the body of the tracker process (the lines after `process tracker`). */
  body?: string[];
  /** Process type of the tracker, to know which inputs it takes. */
  processType: string;
  detections: string;
  image: string;
  timestamp: string;
  fileName: string;
  /** Other connections the tracker's include needs, e.g. into a stabilizer. */
  extraConnections?: [string, string][];
}

/** Append a tracker, track classifier and track writer fed by a detection output. */
export function addTracker(text: string, model: EditorModel, options: AddTrackerOptions): string {
  if (hasTracker(model)) {
    throw new Error('This pipeline already has a tracker');
  }
  const ports = TRACKER_INPUT_PORTS[options.processType];
  if (!ports) {
    throw new Error(`Unsupported tracker process type "${options.processType}"`);
  }
  if (!options.include && !options.body?.length) {
    throw new Error('A tracker needs an include or a process body');
  }
  const inputs: Record<string, string> = {
    image: options.image,
    timestamp: options.timestamp,
    detected_object_set: options.detections,
  };
  const block = [
    RULE,
    '# Tracker (added in the DIVE pipeline editor)',
    '',
    ...(options.include
      ? [`include ${options.include}`]
      : ['process tracker', ...(options.body ?? [])]),
    '',
    ...(options.extraConnections ?? []).flatMap(([from, to]) => connectLines(from, to)),
    ...ports.flatMap((port) => connectLines(inputs[port], `tracker.${port}`)),
    '',
    'process track_classifier',
    '  :: refine_tracks',
    formatEntry('  ', 'refiner:type', 'average_tot'),
    formatEntry('  ', 'refiner:average_tot:tot_option', 'weighted_average'),
    '',
    'process track_writer',
    '  :: write_object_track',
    formatEntry('  ', 'file_name', 'computed_tracks.csv'),
    formatEntry('  ', 'writer:type', 'viame_csv'),
    formatEntry('  ', 'writer:viame_csv:stream_identifier', 'input_list.txt'),
    '',
    ...connectLines('tracker.object_track_set', 'track_classifier.object_track_set'),
    ...connectLines('track_classifier.object_track_set', 'track_writer.object_track_set'),
    ...connectLines(options.timestamp, 'track_writer.timestamp'),
    ...connectLines(options.fileName, 'track_writer.image_file_name'),
  ];
  return appendBlock(text, block);
}

export interface AddClassifierOptions {
  /** Name for the new process; must not be in use. */
  name: string;
  /** Detection output to classify, as `process.detected_object_set`. */
  target: string;
  image: string;
  /** Body of the classifier process (the lines after `process <name>`). */
  body: string[];
}

/**
 * Insert a detection classifier after a detection output. Everything in the
 * pipe's own file that consumed that output reads the classifier's instead.
 */
export function addClassifier(text: string, model: EditorModel, options: AddClassifierOptions): string {
  if (!/^[\w-]+$/.test(options.name)) {
    throw new Error('A process name can only contain letters, digits, "_" and "-"');
  }
  if (model.sections.some((section) => section.name === options.name)) {
    throw new Error(`A process named "${options.name}" already exists`);
  }
  const parsed = parsePipe(text);
  const consumers = parsed.connections.filter((connection) => connection.from === options.target);
  if (!consumers.length) {
    throw new Error(`Nothing in this pipeline file reads ${options.target}, so there is nowhere to insert a classifier`);
  }
  const { lines } = parsed;
  consumers.forEach((connection) => {
    lines[connection.fromLine] = lines[connection.fromLine]
      .replace(options.target, `${options.name}.detected_object_set`);
  });
  const block = [
    '# Classifier (added in the DIVE pipeline editor)',
    `process ${options.name}`,
    ...options.body,
    '',
    ...connectLines(options.image, `${options.name}.image`),
    ...connectLines(options.target, `${options.name}.detected_object_set`),
    '',
  ];
  lines.splice(Math.min(...consumers.map((connection) => connection.line)), 0, ...block);
  return joinLines(lines, parsed.eol);
}

/** Default NetHarn detection classifier body for a deployed model file. */
export function netharnClassifierBody(deployedPath: string): string[] {
  return [
    '  :: refine_detections',
    formatEntry('  ', 'refiner:type', 'netharn'),
    '',
    '  block refiner:netharn',
    formatEntry('    ', 'deployed', deployedPath),
    formatEntry('    ', 'batch_size', 'auto'),
    formatEntry('    ', 'area_pivot', '0'),
    formatEntry('    ', 'border_exclude', '0'),
    formatEntry('    ', 'chip_method', 'native_square'),
    formatEntry('    ', 'chip_width', '224'),
    formatEntry('    ', 'chip_expansion', '1.4'),
    formatEntry('    ', 'average_prior', 'False'),
    '  endblock',
  ];
}

/* ------------------------------------------------------------------------- *
 * Moving pipe text between directories
 * ------------------------------------------------------------------------- */

export interface Relocation {
  /** Absolute form of a `relativepath` value; return it unchanged if it is not relative. */
  resolvePath: (value: string) => string;
  /** Replacement for an include target; return it unchanged if it is not relative. */
  resolveInclude: (target: string) => string;
}

function relocateLines(parsed: ParsedPipe, relocation: Relocation): string[] {
  const lines = [...parsed.lines];
  parsed.includes.forEach((include) => {
    const source = lines[include.line];
    const split = commentStart(source);
    const indent = source.match(/^\s*/)?.[0] ?? '';
    lines[include.line] = `${indent}include ${relocation.resolveInclude(include.path)}${
      split < source.length ? ` ${source.slice(split)}` : ''}`;
  });
  parsed.sections.forEach((section) => section.entries.forEach((entry) => {
    if (!entry.relativepath || !entry.value) return;
    const source = lines[entry.line];
    const indent = source.match(/^\s*/)?.[0] ?? '';
    const leaf = entry.key.split(':').pop() ?? entry.key;
    const flags = source.slice(0, entry.valueSpan[0]).match(/\[[\w,\s]*\]/)?.[0] ?? '';
    const tail = source.slice(entry.valueSpan[1]);
    lines[entry.line] = `${formatEntry(indent, `${leaf}${flags}`, relocation.resolvePath(entry.value))}${tail}`;
  }));
  return lines;
}

/**
 * Rewrite a pipe so it works from another directory: `relativepath` values
 * become absolute paths and relative includes are re-pointed.
 */
export function relocatePipe(text: string, relocation: Relocation): string {
  const parsed = parsePipe(text);
  return joinLines(relocateLines(parsed, relocation), parsed.eol);
}

/**
 * The body of a process (the lines after `process <name>`) made independent
 * of the file it came from, for copying into another pipe.
 */
export function extractProcessBody(text: string, processName: string, relocation: Relocation): string[] {
  const parsed = parsePipe(text);
  const section = parsed.sections
    .find((candidate) => candidate.kind === 'process' && candidate.name === processName);
  if (!section) {
    throw new Error(`No process named "${processName}"`);
  }
  const lines = relocateLines(parsed, relocation);
  const body = lines.slice(section.line + 1, section.endLine + 1);
  // `process name :: type` keeps the type on the header line.
  const header = parsed.lines[section.line];
  if (/::/.test(header.slice(0, commentStart(header))) && section.processType) {
    body.unshift(`  :: ${section.processType}`);
  }
  return body;
}
