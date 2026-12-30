import type { TrackData } from 'vue-media-annotator/track';
import type { GroupData } from 'vue-media-annotator/Group';
import type { LastAnnotationImport, SaveDetectionsArgs } from 'dive-common/apispec';

import { announceSave } from 'platform/web-girder/annotationSaves';
import girderRest from 'platform/web-girder/plugins/girder';
import { AnnotationsCurrentVersion } from 'platform/desktop/constants';
import { resolveDatasetFolderId } from './multicamResolve';

export interface Revision {
  additions: Readonly<number>;
  deletions: Readonly<number>;
  author_id: Readonly<string>;
  author_name: Readonly<string>;
  created: Readonly<string>;
  dataset: Readonly<string>;
  description: Readonly<string>;
  revision: Readonly<number>;
  set?: Readonly<string>;
}

export interface Label {
  _id: string;
  count: number;
  datasets: Record<string, {
    id: string;
    name: string;
    color?: string;
  }>;
}

async function loadDetections(datasetId: string, revision?: number, set?: string) {
  const { folderId } = await resolveDatasetFolderId(datasetId);
  const params: Record<string, unknown> = { folderId };
  if (revision !== undefined) {
    params.revision = revision;
  }
  if (params !== undefined) {
    params.set = set;
  }
  // Independent requests: fetch them together rather than one after another.
  const [tracks, groups, sets] = await Promise.all([
    girderRest.get<TrackData[]>('dive_annotation/track', { params }),
    girderRest.get<GroupData[]>('dive_annotation/group', { params }),
    girderRest.get<string[]>('dive_annotation/sets', { params }),
  ]);
  return {
    tracks: tracks.data,
    groups: groups.data,
    sets: sets.data,
    version: AnnotationsCurrentVersion,
  };
}

/** Review needs only the live tracks; retain the normal Girder access checks. */
async function loadReviewTracks(datasetId: string): Promise<TrackData[]> {
  const { folderId } = await resolveDatasetFolderId(datasetId);
  return (await girderRest.get<TrackData[]>('dive_annotation/track', {
    params: { folderId },
  })).data;
}

async function loadRevisions(
  datasetId: string,
  limit?: number,
  offset?: number,
  sort?: string,
  set?: string,
) {
  const { folderId } = await resolveDatasetFolderId(datasetId);
  return girderRest.get<Revision[]>('dive_annotation/revision', {
    params: {
      folderId, sortdir: -1, limit, offset, sort, set,
    },
  });
}

/** The server labels every file import "Import <FORMAT> from <file name>". */
const ImportRevisionPattern = /^Import \S+ from (.+)$/;
/**
 * Output names of pipelines run before the server labeled their revisions
 * "Pipeline ...": those runs were logged as imports of these files.
 */
const PipelineOutputPattern = /^(detector_output|track_output|output_tracks|computed_(tracks|detections)_.+)(_filtered)?\.csv$/;
/** Revisions searched for the newest import; older ones are not worth more requests. */
const ImportRevisionSearchLimit = 50;

/**
 * Pick the newest annotation file import into one annotation set ('' is the
 * default set) out of a revision log sorted newest first. changedSince says
 * whether any later revision of that set (a save, a pipeline run) altered the
 * annotations after that file was loaded.
 */
function lastImportFromRevisions(revisions: readonly Revision[], set = ''): LastAnnotationImport | null {
  // Without a set the server lists the revisions of every set.
  const inSet = revisions.filter((revision) => (revision.set || '') === set);
  for (let i = 0; i < inSet.length; i += 1) {
    const fileName = ImportRevisionPattern.exec(inSet[i].description)?.[1];
    if (fileName && !PipelineOutputPattern.test(fileName)) {
      return { fileName, created: inSet[i].created, changedSince: i > 0 };
    }
  }
  return null;
}

/**
 * The annotation file most recently imported into this dataset (for a
 * composite multicam id, into that camera), read from the revision log.
 */
async function getLastAnnotationImport(
  datasetId: string,
  set?: string,
): Promise<LastAnnotationImport | null> {
  const { data } = await loadRevisions(datasetId, ImportRevisionSearchLimit, 0, undefined, set);
  return lastImportFromRevisions(data, set);
}

async function saveDetections(datasetId: string, args: SaveDetectionsArgs) {
  const { folderId } = await resolveDatasetFolderId(datasetId);
  const response = await girderRest.patch('dive_annotation', args, {
    params: { folderId },
  });
  announceSave(datasetId);
  return response;
}

async function getLabels() {
  const response = await girderRest.get<Label[]>('dive_annotation/labels');
  return response;
}

export {
  getLabels,
  getLastAnnotationImport,
  lastImportFromRevisions,
  loadDetections,
  loadReviewTracks,
  loadRevisions,
  saveDetections,
};
