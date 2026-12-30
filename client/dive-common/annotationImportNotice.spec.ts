import { annotationImportNotice, cameraCopyResult } from './annotationImportNotice';

describe('annotation import notice', () => {
  it.each([
    [0, 0, true, 'none'],
    [0, 3, true, 'none'],
    [2, 0, true, 'complete'],
    [2, 1, true, 'partial'],
    [2, 0, false, 'unsaved'],
    [2, 1, false, 'unsaved'],
  ])('classifies %i copied, %i failed, saved %s as %s', (transferred, failed, saved, expected) => {
    expect(cameraCopyResult(transferred, failed, saved)).toBe(expected);
  });

  it('names only the file for a single-camera dataset', () => {
    expect(annotationImportNotice('a.csv', null, 'none')).toBe('Imported a.csv.');
  });

  it('says a failed save left the copies unsaved', () => {
    expect(annotationImportNotice('a.csv', 'left', 'unsaved'))
      .toBe('Imported a.csv into camera "left". Annotations copied to other cameras are not saved.');
  });
});
