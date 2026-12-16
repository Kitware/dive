/**
 * Which cameras of a stereo or multicamera dataset a training run uses.
 *
 * Each camera of such a dataset is a complete dataset of its own (its own
 * media and annotations), so training on one is training on that camera's
 * dataset, and training on all of them is training on each in turn. Single
 * camera datasets ignore the choice.
 *
 * "Left" and "right" are the cameras named so (any name with a `left` or
 * `right` segment, e.g. `left`, `Left_Cam`, `cam-right`), the first such for
 * left and the last for right when several are; when no name says so, the
 * first and last cameras in display order. Mirrored in
 * server/dive_server/crud_rpc.py (select_training_cameras).
 */

export type TrainingCameras = 'all' | 'left' | 'right';

export const DEFAULT_TRAINING_CAMERAS: TrainingCameras = 'all';

export const TRAINING_CAMERA_OPTIONS: { text: string; value: TrainingCameras }[] = [
  { text: 'All cameras', value: 'all' },
  { text: 'Left camera only', value: 'left' },
  { text: 'Right camera only', value: 'right' },
];

export function isTrainingCameras(value: unknown): value is TrainingCameras {
  return value === 'all' || value === 'left' || value === 'right';
}

function hasSegment(name: string, segment: string): boolean {
  return name.toLowerCase().split(/[^a-z0-9]+/).includes(segment);
}

/**
 * The cameras to train on, from a dataset's camera names in display order.
 */
export function selectTrainingCameras(
  orderedCameraNames: string[],
  selection: TrainingCameras = DEFAULT_TRAINING_CAMERAS,
): string[] {
  if (orderedCameraNames.length === 0 || selection === 'all') {
    return [...orderedCameraNames];
  }
  const named = orderedCameraNames.filter((name) => hasSegment(name, selection));
  const candidates = named.length > 0 ? named : orderedCameraNames;
  return [candidates[selection === 'left' ? 0 : candidates.length - 1]];
}
