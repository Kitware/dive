import { ref } from 'vue';

import {
  DEFAULT_JOBS_DISABLED_MESSAGE,
  getConfig,
} from 'platform/web-girder/api/configuration.service';

export interface ConfigState {
  pipelinesEnabled: boolean;
  trainingEnabled: boolean;
  jobsDisabled: boolean;
  jobsDisabledMessage: string;
  /** A container update is waiting or running, which is why jobs are disabled. */
  updatePending: boolean;
  maxTrainingHours: number | null;
  /** The current user is in the group that may import and run uploaded pipelines. */
  canRunUploadedPipelines: boolean;
}

const pipelinesEnabled = ref(false);
const trainingEnabled = ref(false);
const jobsDisabled = ref(false);
const jobsDisabledMessage = ref(DEFAULT_JOBS_DISABLED_MESSAGE);
const updatePending = ref(false);
const maxTrainingHours = ref<number | null>(null);
const canRunUploadedPipelines = ref(false);

export function useConfig() {
  function getPipelinesEnabled(): boolean {
    return pipelinesEnabled.value;
  }

  function setPipelinesEnabled(value: boolean): void {
    pipelinesEnabled.value = value;
  }

  function getTrainingEnabled(): boolean {
    return trainingEnabled.value;
  }

  function setTrainingEnabled(value: boolean): void {
    trainingEnabled.value = value;
  }

  function getJobsDisabled(): boolean {
    return jobsDisabled.value;
  }

  function setJobsDisabled(value: boolean): void {
    jobsDisabled.value = value;
  }

  function getJobsDisabledMessage(): string {
    return jobsDisabledMessage.value;
  }

  function setJobsDisabledMessage(value: string): void {
    jobsDisabledMessage.value = value || DEFAULT_JOBS_DISABLED_MESSAGE;
  }

  function setMaxTrainingHours(value: number | null): void {
    maxTrainingHours.value = value;
  }

  function setCapabilities(payload: Partial<ConfigState>): void {
    pipelinesEnabled.value = payload.pipelinesEnabled ?? false;
    trainingEnabled.value = payload.trainingEnabled ?? false;
    jobsDisabled.value = payload.jobsDisabled ?? false;
    jobsDisabledMessage.value = payload.jobsDisabledMessage || DEFAULT_JOBS_DISABLED_MESSAGE;
    updatePending.value = payload.updatePending ?? false;
    maxTrainingHours.value = payload.maxTrainingHours ?? null;
    canRunUploadedPipelines.value = payload.canRunUploadedPipelines ?? false;
  }

  async function loadConfig(): Promise<void> {
    const { data } = await getConfig();
    setCapabilities({
      pipelinesEnabled: !!data.pipelinesEnabled,
      trainingEnabled: !!data.trainingEnabled,
      jobsDisabled: !!data.jobsDisabled,
      jobsDisabledMessage: data.jobsDisabledMessage || DEFAULT_JOBS_DISABLED_MESSAGE,
      updatePending: !!data.updatePending,
      maxTrainingHours: data.maxTrainingHours ?? null,
      canRunUploadedPipelines: !!data.canRunUploadedPipelines,
    });
  }

  return {
    pipelinesEnabled,
    trainingEnabled,
    jobsDisabled,
    jobsDisabledMessage,
    updatePending,
    maxTrainingHours,
    canRunUploadedPipelines,
    setMaxTrainingHours,
    getPipelinesEnabled,
    setPipelinesEnabled,
    getTrainingEnabled,
    setTrainingEnabled,
    getJobsDisabled,
    setJobsDisabled,
    getJobsDisabledMessage,
    setJobsDisabledMessage,
    setCapabilities,
    loadConfig,
  };
}
