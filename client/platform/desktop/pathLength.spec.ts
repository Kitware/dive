import {
  WINDOWS_DATA_PATH_BUDGET,
  WINDOWS_MAX_PATH,
  assertWindowsPathLength,
  isWindowsPlatform,
  windowsDataPathWarning,
  windowsPathLengthWarning,
} from './pathLength';

describe('pathLength', () => {
  it('detects Windows platforms only', () => {
    expect(isWindowsPlatform('win32')).toBe(true);
    expect(isWindowsPlatform('linux')).toBe(false);
    expect(isWindowsPlatform('darwin')).toBe(false);
  });

  it('does not warn about concrete paths on non-Windows platforms', () => {
    const longPath = `C:\\${'a'.repeat(WINDOWS_MAX_PATH)}`;
    expect(windowsPathLengthWarning(longPath, 'linux')).toBeNull();
  });

  it('warns when a concrete Windows path exceeds MAX_PATH', () => {
    const ok = `C:\\${'a'.repeat(WINDOWS_MAX_PATH - 3)}`;
    expect(ok.length).toBe(WINDOWS_MAX_PATH);
    expect(windowsPathLengthWarning(ok, 'win32')).toBeNull();

    const tooLong = `${ok}x`;
    const warning = windowsPathLengthWarning(tooLong, 'win32');
    expect(warning).toMatch(/exceeds the Windows limit/);
    expect(warning).toContain(String(tooLong.length));
  });

  it('warns when dataPath leaves too little room for job suffixes', () => {
    const short = 'C:\\VIAME_DATA';
    expect(windowsDataPathWarning(short, 'win32')).toBeNull();
    expect(windowsDataPathWarning(short, 'linux')).toBeNull();

    const long = `C:\\Users\\example\\${'nested\\'.repeat(20)}VIAME_DATA`;
    expect(long.length).toBeGreaterThan(WINDOWS_MAX_PATH - WINDOWS_DATA_PATH_BUDGET);
    const warning = windowsDataPathWarning(long, 'win32');
    expect(warning).toMatch(/Project Data Storage Path/);
    expect(warning).toMatch(/C:\\VIAME_DATA/);
  });

  it('assertWindowsPathLength throws a contextual error on Windows only', () => {
    const tooLong = `C:\\${'a'.repeat(WINDOWS_MAX_PATH)}`;
    expect(() => assertWindowsPathLength(tooLong, 'Job working directory', 'win32'))
      .toThrow(/Job working directory: Path is/);
    expect(() => assertWindowsPathLength(tooLong, 'Job working directory', 'linux'))
      .not.toThrow();
  });
});
