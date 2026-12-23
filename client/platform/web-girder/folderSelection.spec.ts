import readFolderSelection from './folderSelection';

function file(relativePath: string): File {
  const f = new File(['x'], relativePath.split('/').pop() as string);
  Object.defineProperty(f, 'webkitRelativePath', { value: relativePath });
  return f;
}

describe('readFolderSelection', () => {
  it('names the selection after the picked folder and flattens its files', () => {
    const result = readFolderSelection([file('dive 01/a.png'), file('dive 01/b.png')]);
    expect(result.folderName).toBe('dive 01');
    expect(result.files.map((f) => f.name)).toEqual(['a.png', 'b.png']);
    expect(result.files.every((f) => !f.webkitRelativePath)).toBe(true);
    expect(result.skipped).toEqual([]);
  });

  it('leaves out subfolders and reports each one once', () => {
    const result = readFolderSelection([
      file('scene/thumbs/a.png'), file('scene/thumbs/deep/b.png'), file('scene/a.png'),
    ]);
    expect(result.folderName).toBe('scene');
    expect(result.files.map((f) => f.name)).toEqual(['a.png']);
    expect(result.skipped).toEqual([
      { name: 'thumbs/', reason: 'Files in subfolders are not uploaded' },
    ]);
  });

  it('returns no files when the folder only holds subfolders', () => {
    const result = readFolderSelection([file('scene/left/a.png'), file('scene/right/a.png')]);
    expect(result.files).toEqual([]);
    expect(result.skipped.map(({ name }) => name)).toEqual(['left/', 'right/']);
  });
});
