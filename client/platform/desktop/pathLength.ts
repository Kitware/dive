/**
 * Windows path-length helpers.
 *
 * Classic Win32 APIs (and many tools VIAME shells into) still enforce MAX_PATH
 * of 260 characters including the terminating NUL, so the usable string length
 * is 259. Long paths built from the DIVE storage folder, a dataset/video name,
 * and job suffixes fail without a clear error — warn early, and reject paths
 * that would break.
 */

/** Usable Win32 MAX_PATH (260 including the terminating NUL). */
export const WINDOWS_MAX_PATH = 259;

/**
 * Conservative budget for characters DIVE may append under the Project Data
 * Storage Path. Worst common case is a jobs-output transcode:
 *   DIVE_Jobs_Output/{pipe}_{datasetId}_{isoTs}/{pipe}_{datasetId}_{isoTs}.mp4
 */
export const WINDOWS_DATA_PATH_BUDGET = 180;

export function isWindowsPlatform(platform: NodeJS.Platform | string = process.platform): boolean {
  return platform === 'win32';
}

/**
 * Warning when a concrete absolute path already exceeds the Windows limit.
 * Returns null when the platform is not Windows or the path fits.
 */
export function windowsPathLengthWarning(
  absolutePath: string,
  platform: NodeJS.Platform | string = process.platform,
): string | null {
  if (!isWindowsPlatform(platform)) {
    return null;
  }
  if (absolutePath.length <= WINDOWS_MAX_PATH) {
    return null;
  }
  return (
    `Path is ${absolutePath.length} characters, which exceeds the Windows limit `
    + `of ${WINDOWS_MAX_PATH}. Shorten the Project Data Storage Path or use a `
    + 'shorter dataset/video name.'
  );
}

/**
 * Proactive Settings warning when dataPath leaves too little room for
 * DIVE-generated job and pipeline paths.
 */
export function windowsDataPathWarning(
  dataPath: string,
  platform: NodeJS.Platform | string = process.platform,
): string | null {
  if (!isWindowsPlatform(platform)) {
    return null;
  }
  if (!dataPath) {
    return null;
  }
  const remaining = WINDOWS_MAX_PATH - dataPath.length;
  if (remaining >= WINDOWS_DATA_PATH_BUDGET) {
    return null;
  }
  return (
    `Project Data Storage Path is ${dataPath.length} characters. On Windows, DIVE `
    + `job and pipeline paths can add roughly ${WINDOWS_DATA_PATH_BUDGET} more `
    + 'characters (storage folder + dataset/video name + job suffix). Paths longer '
    + `than ${WINDOWS_MAX_PATH} characters cause pipeline processing to fail. `
    + 'Choose a shorter path closer to the drive root (for example C:\\VIAME_DATA).'
  );
}

/** Throw when a concrete path would exceed the Windows limit. */
export function assertWindowsPathLength(
  absolutePath: string,
  what: string,
  platform: NodeJS.Platform | string = process.platform,
): void {
  const warning = windowsPathLengthWarning(absolutePath, platform);
  if (warning) {
    throw new Error(`${what}: ${warning}`);
  }
}
