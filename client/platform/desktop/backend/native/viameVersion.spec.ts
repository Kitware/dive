import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import getViameVersion from './viameVersion';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive viame version '));
});

afterEach(async () => {
  await fs.remove(root);
});

describe('getViameVersion', () => {
  it('reads the version from the first line of RELEASE_NOTES.md', async () => {
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), 'v0.23.6 - 10/08/2026\r\n====\n\n- notes v9.9.9\n');
    expect(await getViameVersion(root)).toBe('0.23.6');
  });

  it('accepts a version without a leading v', async () => {
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), '1.0.0\n');
    expect(await getViameVersion(root)).toBe('1.0.0');
  });

  it('keeps pre-release suffixes but drops trailing punctuation', async () => {
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), 'v0.24.0-rc1 - 01/02/2027\n');
    expect(await getViameVersion(root)).toBe('0.24.0-rc1');
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), 'v0.24.0. Initial release\n');
    expect(await getViameVersion(root)).toBe('0.24.0');
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), 'v0.24.0- 01/02/2027\n');
    expect(await getViameVersion(root)).toBe('0.24.0');
  });

  it('returns null when the first line has no version', async () => {
    await fs.writeFile(path.join(root, 'RELEASE_NOTES.md'), 'Release Notes\nv0.23.6\n');
    expect(await getViameVersion(root)).toBeNull();
  });

  it('returns null when release notes are missing or the path is empty', async () => {
    expect(await getViameVersion(root)).toBeNull();
    expect(await getViameVersion('')).toBeNull();
  });
});
