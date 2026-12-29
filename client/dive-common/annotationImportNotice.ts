/** How copying an imported camera's annotations to the other cameras ended. */
export type CameraCopyResult =
  /** Not requested, or nothing could be copied. */
  | 'none'
  /** Some annotations were copied and saved; others failed. */
  | 'partial'
  /** Copied and saved. */
  | 'complete'
  /** Copied in the viewer, but saving failed. */
  | 'unsaved';

const CopyOutcome: Record<CameraCopyResult, string> = {
  none: 'Annotations on other cameras were not changed.',
  partial: 'Only some annotations were copied to other cameras.',
  complete: 'Copied annotations to other cameras.',
  unsaved: 'Annotations copied to other cameras are not saved.',
};

/** Classify a finished copy from its counts and whether the save succeeded. */
export function cameraCopyResult(
  transferred: number,
  failed: number,
  saved: boolean,
): CameraCopyResult {
  if (transferred === 0) {
    return 'none';
  }
  if (!saved) {
    return 'unsaved';
  }
  return failed > 0 ? 'partial' : 'complete';
}

/** Text confirming an import; camera is null for a single-camera dataset. */
export function annotationImportNotice(
  fileName: string,
  camera: string | null,
  copy: CameraCopyResult,
): string {
  if (!camera) {
    return `Imported ${fileName}.`;
  }
  return `Imported ${fileName} into camera "${camera}". ${CopyOutcome[copy]}`;
}
