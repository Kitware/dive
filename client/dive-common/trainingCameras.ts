/**
 * Which cameras of a stereo or multicamera dataset a training run uses.
 *
 * Each camera of such a dataset is a complete dataset of its own (its own
 * media and annotations), so training on one is training on that camera's
 * dataset, and training on all of them is training on each in turn. Single
 * camera datasets ignore the choice.
 *
 * "Left" and "right" are the cameras named so (`left`, `Left_Cam`, `leftCam`,
 * `cam-right`, `right1`; not `leftover` or `bright`), the first such for left
 * and the last for right when several are. When no name says so, the first and
 * last cameras in display order, never one named for the other side. Mirrored
 * in server/dive_server/crud.py (select_training_cameras).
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

function isNamedForSide(name: string, side: 'left' | 'right'): boolean {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  const sideWord = new RegExp(`^(cam(era)?)?${side}(cam(era)?)?$`);
  return words.some((word) => sideWord.test(word));
}

/**
 * The cameras to train on, from a dataset's camera names in display order.
 * Empty when every camera is named for the side that was not selected.
 */
export function selectTrainingCameras(
  orderedCameraNames: string[],
  selection: TrainingCameras = DEFAULT_TRAINING_CAMERAS,
): string[] {
  if (selection === 'all') {
    return [...orderedCameraNames];
  }
  const otherSide = selection === 'left' ? 'right' : 'left';
  const named = orderedCameraNames.filter((name) => isNamedForSide(name, selection));
  const candidates = named.length > 0
    ? named
    : orderedCameraNames.filter((name) => !isNamedForSide(name, otherSide));
  return selection === 'left' ? candidates.slice(0, 1) : candidates.slice(-1);
}
