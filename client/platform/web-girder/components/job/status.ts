/**
 * Girder job statuses, as girder_web_components' Vue 2 build shipped them
 * (`src/components/Job/status`). GWC's Vue 3 build has no job components, so
 * DIVE keeps its own copy. Colors are Vuetify 4 names (`grey-lighten-1`).
 */
import type { GirderModelBase } from '@girder/components';

export interface Status {
  value: number;
  text: string;
  icon: string;
  color: string;
  textColor?: string;
  indeterminate?: boolean;
  class?: string[];
}

export type StatusMap = Record<string, Status>;

/** A Girder job document (girder_jobs `job` model). */
export interface GirderJob extends GirderModelBase {
  _accessLevel: number;
  status: number;
  title?: string;
  type?: string;
  args: unknown[];
  asynchronous: boolean;
  celeryTaskId: string;
  handler: string;
  interval: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  jobInfoSpec: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  kwargs: any;
}

const statusMap: StatusMap = {
  INACTIVE: {
    value: 0,
    text: 'Inactive',
    icon: 'mdi-pause',
    color: 'grey-lighten-1',
  },
  QUEUED: {
    value: 1,
    text: 'Queued',
    icon: 'mdi-dots-horizontal',
    color: 'yellow-darken-2',
    indeterminate: true,
  },
  RUNNING: {
    value: 2,
    text: 'Running',
    icon: 'mdi-autorenew',
    color: 'light-blue',
    class: ['mdi-spin'],
  },
  SUCCESS: {
    value: 3,
    text: 'Success',
    icon: 'mdi-check-circle',
    color: 'green',
  },
  ERROR: {
    value: 4,
    text: 'Error',
    icon: 'mdi-alert-circle',
    color: 'red',
  },
  CANCELED: {
    value: 5,
    text: 'Canceled',
    icon: 'mdi-close-circle',
    color: 'grey-darken-1',
  },
  WORKER_FETCHING_INPUT: {
    value: 820,
    text: 'Fetching input',
    icon: 'mdi-cloud-download',
    color: 'light-blue-lighten-2',
    indeterminate: true,
  },
  WORKER_CONVERTING_INPUT: {
    value: 821,
    text: 'Converting input',
    icon: 'mdi-shuffle',
    color: 'lime',
    indeterminate: true,
  },
  WORKER_CONVERTING_OUTPUT: {
    value: 822,
    text: 'Converting output',
    icon: 'mdi-shuffle',
    color: 'lime',
    indeterminate: true,
  },
  WORKER_PUSHING_OUTPUT: {
    value: 823,
    text: 'Pushing output',
    icon: 'mdi-cloud-upload',
    color: 'light-blue-lighten-2',
    indeterminate: true,
  },
  WORKER_CANCELING: {
    value: 824,
    text: 'Canceling',
    icon: 'mdi-alert',
    color: 'grey-darken-1',
    indeterminate: true,
  },
};

function all(): StatusMap {
  return statusMap;
}

function get(statusName: string): Status | undefined {
  return statusMap[statusName];
}

function getByValue(value: number): Status | undefined {
  return Object.values(statusMap).find((status) => status.value === value);
}

function register(status: StatusMap = {}) {
  Object.assign(statusMap, status);
}

export {
  all,
  get,
  getByValue,
  register,
};
