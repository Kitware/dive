import type { Pipe } from './apispec';
import {
  pipelineDisplayName, sortPipes, sortTrainingConfigs, trainingConfigDisplayName,
} from './pipelineNames';

function pipe(name: string, filename: string, title?: string): Pipe {
  return {
    name, type: 'detector', pipe: filename, metadata: title ? { name: title } : undefined,
  };
}

describe('pipelineNames', () => {
  it('prefers the declared name over the filename-derived one', () => {
    expect(pipelineDisplayName(pipe('fish v2', 'detector_fish_v2.pipe', 'Reef Fish'))).toBe('Reef Fish');
    expect(pipelineDisplayName(pipe('fish v2', 'detector_fish_v2.pipe'))).toBe('fish v2');
    expect(trainingConfigDisplayName({ name: 'train_a.conf', displayName: 'A' })).toBe('A');
    expect(trainingConfigDisplayName({ name: 'train_a.conf' })).toBe('train_a');
    expect(trainingConfigDisplayName('train_a.conf')).toBe('train_a');
  });

  it('puts pipes with default in the filename or title first, then sorts by label', () => {
    const pipes = [
      pipe('zebra', 'detector_zebra.pipe', 'Aardvark'),
      pipe('arctic', 'detector_arctic.pipe'),
      pipe('fish', 'detector_fish.pipe', 'The DEFAULT fish model'),
      pipe('default', 'detector_default.pipe', 'Generic'),
    ];
    expect(sortPipes(pipes).map((p) => p.name)).toEqual(['default', 'fish', 'zebra', 'arctic']);
    expect(pipes[0].name).toBe('zebra');
  });

  it('ignores default in the folder of a trained pipe', () => {
    const pipes = [
      pipe('b', '/default/DIVE_Pipelines/b/detector.pipe'),
      pipe('a', 'C:\\default\\DIVE_Pipelines\\a\\detector.pipe'),
      pipe('c Default', '/data/c/detector.pipe'),
    ];
    expect(sortPipes(pipes).map((p) => p.name)).toEqual(['c Default', 'a', 'b']);
  });

  it('keeps the preselected training config ahead of the other defaults', () => {
    const configs = [
      { name: 'train_aug.conf' },
      { name: 'train_classifier_default.conf' },
      { name: 'train_detector_default.conf' },
      { name: 'train_yolo.conf', displayName: 'Default YOLO' },
    ];
    expect(sortTrainingConfigs(configs, 'train_detector_default.conf').map((c) => c.name)).toEqual([
      'train_detector_default.conf',
      'train_yolo.conf',
      'train_classifier_default.conf',
      'train_aug.conf',
    ]);
  });
});
