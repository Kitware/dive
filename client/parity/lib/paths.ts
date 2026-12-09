import { resolve } from 'node:path';

export const parityRoot = resolve(__dirname, '..');
export const clientRoot = resolve(parityRoot, '..');

/** `baseline` writes reference captures; `check` captures and compares against them. */
export type ParityMode = 'baseline' | 'check';

export function parityMode(): ParityMode {
  return process.env.PARITY_MODE === 'baseline' ? 'baseline' : 'check';
}

export const baselineDir = resolve(parityRoot, process.env.PARITY_BASELINE_DIR || 'baselines');
export const reportDir = resolve(parityRoot, 'report');
export const currentDir = resolve(reportDir, 'current');
export const diffDir = resolve(reportDir, 'diff');
export const resultsDir = resolve(reportDir, 'results');

/** Filesystem-safe slug for scenario/state names. */
export function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Relative key used for a captured state: `<viewport>/<scenario>/<state>`. */
export function stateKey(viewport: string, scenario: string, state: string): string {
  return [slug(viewport), slug(scenario), slug(state)].join('/');
}
