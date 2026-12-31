import type { Pipe, Pipelines, SubType } from 'dive-common/apispec';
import {
  MultiType,
  multiCamPipelineMarkers,
  stereoPipelineMarker,
} from 'dive-common/constants';
import { pipelineDisplayName, sortPipes } from 'dive-common/pipelineNames';

type MultiCamMetaShape = {
  cameras?: Record<string, unknown>;
  cameraOrder?: string[];
};

/** Camera count from Girder folder meta or loaded dataset meta. */
export function getMultiCamCameraCount(meta: {
  type?: string;
  multiCam?: MultiCamMetaShape;
  multiCamMedia?: MultiCamMetaShape;
} | null | undefined): number {
  if (meta?.type !== 'multi') {
    return 1;
  }
  const storage = meta.multiCamMedia ?? meta.multiCam;
  if (!storage) {
    return 1;
  }
  const { cameras, cameraOrder } = storage;
  if (cameraOrder?.length) {
    if (cameras) {
      const ordered = cameraOrder.filter((name) => name in cameras);
      if (ordered.length > 0) {
        return ordered.length;
      }
    }
    return cameraOrder.length;
  }
  const count = cameras ? Object.keys(cameras).length : 0;
  return count > 0 ? count : 1;
}

function shouldShowMultiCamPipelineCategory(
  categoryName: string,
  subTypeList: SubType[],
  cameraNumbers: number[],
  datasetTypes?: (string | null | undefined)[],
): boolean {
  const expectedCameras = Number.parseInt(categoryName.split('-')[0], 10);
  if (!subTypeList.length || !cameraNumbers.length) {
    return false;
  }
  if (!cameraNumbers.every((count) => count === expectedCameras)) {
    return false;
  }
  // Stereoscopic datasets use stereo pipelines, not X-cam categories.
  if (subTypeList.some((item) => item === 'stereo')) {
    return false;
  }
  if (datasetTypes?.length) {
    const allMulti = datasetTypes.every((t) => t === MultiType || t === 'multi');
    if (!allMulti) {
      return false;
    }
  }
  if (expectedCameras === 3) {
    // Server only allows 3 cameras for multicam; show 3-cam when not stereo.
    return subTypeList.every((item) => item === 'multicam' || item === null);
  }
  return subTypeList.every((item) => item === 'multicam');
}

function pipelineMatchesExcludedTerm(pipe: Pipe, terms: string[]): boolean {
  const hay = `${pipe.name} ${pipelineDisplayName(pipe)} ${pipe.type} ${pipe.pipe}`.toLowerCase();
  return terms.some((term) => hay.includes(term.toLowerCase()));
}

/** Remove categories or pipes whose names contain any excluded term (e.g. seagis on web). */
export function excludePipelinesMatchingTerms(
  pipelines: Pipelines,
  terms: string[],
): Pipelines {
  if (!terms.length) {
    return pipelines;
  }
  const result = {} as Pipelines;
  Object.entries(pipelines).forEach(([categoryName, category]) => {
    if (terms.some((term) => categoryName.toLowerCase().includes(term.toLowerCase()))) {
      return;
    }
    const pipes = category.pipes.filter((pipe) => !pipelineMatchesExcludedTerm(pipe, terms));
    if (pipes.length) {
      result[categoryName] = { ...category, pipes };
    }
  });
  return result;
}

/**
 * Filter pipeline categories for the run-pipeline menu (matches desktop behavior).
 *
 * - stereo: only when every selected dataset is stereoscopic
 * - 2-cam / 3-cam: only when every selected dataset is multicam and all share that camera count
 * - other categories: always shown (except the special categories above when not applicable)
 * - pipes the user may not run (uploads on web) are left out
 */
export function filterPipelinesForDatasets(
  pipelines: Pipelines,
  subTypeList: SubType[],
  cameraNumbers: number[],
  datasetTypes?: (string | null | undefined)[],
  excludePipelineTerms: string[] = [],
): Pipelines {
  const sortedPipelines = {} as Pipelines;
  const allStereo = subTypeList.length > 0 && subTypeList.every((item) => item === 'stereo');

  Object.entries(pipelines).forEach(([name, unsortedCategory]) => {
    const category = {
      ...unsortedCategory,
      pipes: sortPipes(unsortedCategory.pipes.filter((pipe) => pipe.runnable !== false)),
    };

    if (allStereo && name === stereoPipelineMarker) {
      sortedPipelines[name] = category;
    } else if (multiCamPipelineMarkers.includes(name)
      && shouldShowMultiCamPipelineCategory(name, subTypeList, cameraNumbers, datasetTypes)) {
      sortedPipelines[name] = category;
    }
    if (name !== stereoPipelineMarker
      && !multiCamPipelineMarkers.includes(name)) {
      sortedPipelines[name] = category;
    }
  });

  return orderPipelineCategories(
    excludePipelinesMatchingTerms(sortedPipelines, excludePipelineTerms),
  );
}

/** Menu order for known categories; anything else keeps its discovery order after them. */
export const pipelineCategoryOrder = [
  'detector', 'tracker', 'stereo', 'filter', 'transcode', 'utility', 'generate', 'trained',
];

export function orderPipelineCategories(pipelines: Pipelines): Pipelines {
  const rank = (name: string) => {
    const index = pipelineCategoryOrder.indexOf(name);
    return index === -1 ? pipelineCategoryOrder.length : index;
  };
  const ordered = {} as Pipelines;
  Object.keys(pipelines)
    .map((name, index) => ({ name, index }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .forEach(({ name }) => { ordered[name] = pipelines[name]; });
  return ordered;
}

/**
 * Pipes whose title, name, description or owner login contains the search text,
 * case-insensitively.
 */
export function searchPipes(pipes: Pipe[], text: string): Pipe[] {
  const needle = text.trim().toLowerCase();
  if (!needle) {
    return pipes;
  }
  return pipes.filter((pipe) => (
    pipelineDisplayName(pipe).toLowerCase().includes(needle)
    || pipe.name.toLowerCase().includes(needle)
    || (pipe.metadata?.description ?? '').toLowerCase().includes(needle)
    || (pipe.ownerLogin ?? '').toLowerCase().includes(needle)
  ));
}

export interface PipeGroup {
  key: 'all' | 'mine' | 'shared';
  /** Subheader text; null when the list is not split. */
  title: string | null;
  pipes: Pipe[];
}

/**
 * Split pipes into the current user's and everyone else's, own first. Pipes
 * with no owner (desktop, built-in pipelines) count as the user's. The list
 * stays whole when there is no user or nothing belongs to someone else.
 */
export function groupPipesByOwner(pipes: Pipe[], currentUserId: string): PipeGroup[] {
  const isShared = (pipe: Pipe) => (
    !!currentUserId && !!pipe.ownerId && pipe.ownerId !== currentUserId
  );
  const shared = pipes.filter(isShared);
  if (!shared.length) {
    return [{ key: 'all', title: null, pipes }];
  }
  const mine = pipes.filter((pipe) => !isShared(pipe));
  const byOwner = shared
    .map((pipe, index) => ({ pipe, index }))
    .sort((a, b) => (a.pipe.ownerLogin ?? '').localeCompare(b.pipe.ownerLogin ?? '')
      || a.index - b.index)
    .map(({ pipe }) => pipe);
  const groups: PipeGroup[] = [];
  if (mine.length) {
    groups.push({ key: 'mine', title: 'My models', pipes: mine });
  }
  groups.push({ key: 'shared', title: 'Shared with me', pipes: byOwner });
  return groups;
}
