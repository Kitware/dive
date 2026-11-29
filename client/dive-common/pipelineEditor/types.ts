import type { Pipe } from 'dive-common/apispec';
import type { MultiCameraLayout, StereoPairing } from './multiCamera';
import type { PipeSource } from './pipeText';

/** A pipeline opened for editing. */
export interface PipelineSourceBundle {
  /** Absolute path of the .pipe file. */
  path: string;
  source: PipeSource;
  /** False when the file cannot be written (e.g. an install owned by another user). */
  writable: boolean;
  /** True when an unedited original is kept and can be restored. */
  hasOriginal: boolean;
  /** True for pipelines shipped with VIAME or an add-on, false for the user's own. */
  builtin: boolean;
}

/** A stage that can be added to a pipeline. */
export interface PipelineComponent {
  id: string;
  label: string;
  description: string;
  /** `include` target that declares the stage... */
  include?: string;
  /** ...or the process body to copy in (the lines after `process <name>`). */
  body?: string[];
  processType: string;
  /** Connections the stage needs beyond its standard inputs, as [port role, target]. */
  extraInputs?: { role: 'image' | 'timestamp'; to: string }[];
}

export interface PipelineComponents {
  trackers: PipelineComponent[];
  classifiers: PipelineComponent[];
}

export interface SavePipelineCopyArgs {
  pipe: Pipe;
  text: string;
  name: string;
}

export interface ConvertPipelineArgs extends SavePipelineCopyArgs {
  layout: MultiCameraLayout;
  /** How a stereo tracker pairs left and right tracks. */
  pairing?: StereoPairing;
}
