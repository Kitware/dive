import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';
import girderRest from 'platform/web-girder/plugins/girder';
import { getLastAnnotationImport, lastImportFromRevisions, loadReviewTracks } from './annotation.service';
import type { Revision } from './annotation.service';
import { resolveDatasetFolderId } from './multicamResolve';

vi.mock('platform/web-girder/plugins/girder', () => ({ default: { get: vi.fn() } }));
vi.mock('./multicamResolve', () => ({ resolveDatasetFolderId: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe('web review annotations', () => {
  it('resolves camera folders and fetches only tracks using the authenticated client', async () => {
    vi.mocked(resolveDatasetFolderId).mockResolvedValue({ folderId: 'camera', compositeId: 'parent/left' });
    const tracks = [{ id: 1 }];
    vi.mocked(girderRest.get).mockResolvedValue({ data: tracks });
    await expect(loadReviewTracks('parent/left')).resolves.toBe(tracks);
    expect(resolveDatasetFolderId).toHaveBeenCalledWith('parent/left');
    expect(girderRest.get).toHaveBeenCalledExactlyOnceWith('dive_annotation/track', {
      params: { folderId: 'camera' },
    });
  });

  it('propagates denied access', async () => {
    vi.mocked(resolveDatasetFolderId).mockResolvedValue({ folderId: 'private', compositeId: null });
    vi.mocked(girderRest.get).mockRejectedValue(new Error('Forbidden'));
    await expect(loadReviewTracks('private')).rejects.toThrow('Forbidden');
  });
});

function revision(number: number, description: string, set = ''): Revision {
  return {
    additions: 0,
    deletions: 0,
    author_id: 'u',
    author_name: 'user',
    created: `2026-11-0${number}T00:00:00Z`,
    dataset: 'camera',
    description,
    revision: number,
    set,
  };
}

describe('last annotation import', () => {
  it('reads the file name out of the newest import revision', () => {
    expect(lastImportFromRevisions([
      revision(3, 'Import VIAME_CSV from left detections.csv'),
      revision(2, 'Import DIVE_JSON from older.json'),
    ])).toEqual({
      fileName: 'left detections.csv',
      created: '2026-11-03T00:00:00Z',
      changedSince: false,
    });
  });

  it('flags annotations changed after the import', () => {
    expect(lastImportFromRevisions([
      revision(3, 'save'),
      revision(2, 'Import VIAME_CSV from tracks.csv'),
    ])).toMatchObject({ fileName: 'tracks.csv', changedSince: true });
  });

  it('returns null when nothing was imported', () => {
    expect(lastImportFromRevisions([revision(1, 'save')])).toBeNull();
    expect(lastImportFromRevisions([])).toBeNull();
  });

  it('ignores revisions of other annotation sets', () => {
    const revisions = [
      revision(3, 'save', 'setA'),
      revision(2, 'Import DIVE_JSON from test.json', 'setA'),
      revision(1, 'Import DIVE_JSON from truth.json'),
    ];
    expect(lastImportFromRevisions(revisions)).toMatchObject({ fileName: 'truth.json', changedSince: false });
    expect(lastImportFromRevisions(revisions, 'setA')).toMatchObject({ fileName: 'test.json', changedSince: true });
    expect(lastImportFromRevisions(revisions, 'setB')).toBeNull();
  });

  it.each([
    'Pipeline fish detector wrote track_output.csv',
    'Import VIAME_CSV from track_output.csv',
    'Import VIAME_CSV from detector_output_filtered.csv',
    'Import VIAME_CSV from computed_tracks_left.csv',
  ])('treats "%s" as a pipeline run, not an import', (description) => {
    expect(lastImportFromRevisions([revision(1, description)])).toBeNull();
    expect(lastImportFromRevisions([
      revision(2, description),
      revision(1, 'Import VIAME_CSV from tracks.csv'),
    ])).toMatchObject({ fileName: 'tracks.csv', changedSince: true });
  });

  it('asks for the revisions of the camera folder and annotation set', async () => {
    vi.mocked(resolveDatasetFolderId).mockResolvedValue({ folderId: 'camera', compositeId: 'parent/left' });
    vi.mocked(girderRest.get).mockResolvedValue({
      data: [
        revision(2, 'Import VIAME_CSV from other.csv'),
        revision(1, 'Import VIAME_CSV from tracks.csv', 'setA'),
      ],
    });
    await expect(getLastAnnotationImport('parent/left', 'setA')).resolves.toMatchObject({
      fileName: 'tracks.csv',
    });
    expect(resolveDatasetFolderId).toHaveBeenCalledWith('parent/left');
    expect(girderRest.get).toHaveBeenCalledExactlyOnceWith('dive_annotation/revision', {
      params: expect.objectContaining({ folderId: 'camera', set: 'setA', limit: 50 }),
    });
  });
});
