// Admin endpoints used for review and managment
import girderRest from 'platform/web-girder/plugins/girder';
import type { GirderModel } from '@girder/components';
import type { GirderJob } from 'platform/web-girder/components/job/status';

export interface JobTypeStatus {
  status: number[];
  types: string[];
}

/** A job as `job/all` returns it to a site admin; the owner is absent for jobs no user started. */
export type AdminJob = GirderJob & { type: string; userId?: string; ownerLogin?: string | null };

function getRecentDatasets(limit: number, offset: number) {
  return girderRest.get(`dive_dataset?limit=${limit}&sort=created&sortdir=-1&offset=${offset}&published=false&shared=false`);
}

function getJobTypesStatus() {
  return girderRest.get<JobTypeStatus>('job/typeandstatus/all');
}

function getRecentJobs(limit: number, offset: number, statuses?: number[], types?: string[]) {
  return girderRest.get<AdminJob[]>('job/all', {
    params: {
      limit,
      offset,
      statuses: JSON.stringify(statuses),
      sort: 'created',
      sortdir: -1,
      types: JSON.stringify(types),
    },
  });
}

function getRecentUsers(limit: number, offset: number) {
  return girderRest.get<GirderModel[]>(`user?limit=${limit}&sort=created&sortdir=-1&offset=${offset}`);
}

function cancelJob(jobId: string) {
  return girderRest.put(`job/${jobId}/cancel`);
}

function deleteJob(jobId: string) {
  return girderRest.delete(`job/${jobId}`);
}

export {
  getRecentDatasets,
  getRecentJobs,
  getRecentUsers,
  getJobTypesStatus,
  cancelJob,
  deleteJob,
};
