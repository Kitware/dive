import npath from 'path';
import fs from 'fs-extra';

/** VIAME installs ship RELEASE_NOTES.md whose first line is e.g. "v0.23.6 - 10/08/2026". */
const ReleaseNotesFile = 'RELEASE_NOTES.md';
// Optional suffix like "-rc1" or ".dev2"; a bare trailing "." or "-" is not part of the version.
const VersionPattern = /^\s*v?(\d+\.\d+\.\d+(?:[-.][0-9A-Za-z]+)*)/i;

/**
 * Read the installed VIAME version from its release notes.
 * Returns null when the install has no release notes or they don't start with a version.
 */
export default async function getViameVersion(viamePath: string): Promise<string | null> {
  if (!viamePath) return null;
  try {
    const contents = await fs.readFile(npath.join(viamePath, ReleaseNotesFile), 'utf8');
    const firstLine = contents.split(/\r?\n/, 1)[0];
    const match = VersionPattern.exec(firstLine);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
