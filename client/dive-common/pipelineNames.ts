import type { Pipe, TrainingConfig } from 'dive-common/apispec';
import { simplifyTrainingName } from 'dive-common/constants';

/**
 * List label for a pipe. `pipe.name` stays filename-derived because it is also
 * used to build output paths, where a free-text header value is not safe.
 */
export function pipelineDisplayName(pipe: Pipe): string {
  return pipe.metadata?.name || pipe.name;
}

/** Selects hand over the bare value when it matches none of their items. */
export function trainingConfigDisplayName(config: TrainingConfig | string): string {
  if (typeof config === 'string') return simplifyTrainingName(config);
  return config.displayName || simplifyTrainingName(config.name);
}

function compareLabels(a: string, b: string): number {
  const aLower = a.toLowerCase();
  const bLower = b.toLowerCase();
  if (aLower > bLower) return 1;
  if (aLower < bLower) return -1;
  return 0;
}

function mentionsDefault(...names: string[]): boolean {
  return names.some((name) => name.toLowerCase().includes('default'));
}

function isDefaultPipe(pipe: Pipe): boolean {
  // Desktop trained pipes carry a full path; only the filename counts.
  const filename = pipe.pipe.split(/[\\/]/).pop() ?? '';
  return mentionsDefault(filename, pipe.name, pipelineDisplayName(pipe));
}

/** Pipes with "default" in their filename or title first, then by label. */
export function sortPipes(pipes: Pipe[]): Pipe[] {
  return [...pipes].sort((a, b) => (
    Number(isDefaultPipe(b)) - Number(isDefaultPipe(a))
    || compareLabels(pipelineDisplayName(a), pipelineDisplayName(b))
  ));
}

/** The preselected config first, then other "default" configs, then by label. */
export function sortTrainingConfigs(
  configs: TrainingConfig[],
  defaultConfig: string,
): TrainingConfig[] {
  const rank = (config: TrainingConfig) => {
    if (config.name === defaultConfig) return 0;
    return mentionsDefault(config.name, trainingConfigDisplayName(config)) ? 1 : 2;
  };
  return [...configs].sort((a, b) => (
    rank(a) - rank(b)
    || compareLabels(trainingConfigDisplayName(a), trainingConfigDisplayName(b))
  ));
}
