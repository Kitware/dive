<script lang="ts">
import {
  computed,
  defineComponent, onBeforeUnmount, onMounted, ref, Ref, watch,
} from 'vue';
import {
  cancelJob, deleteJob, getJobTypesStatus, getRecentJobs,
} from 'platform/web-girder/api/admin.service';
import type { DataTableHeader } from 'vuetify';
import JobProgress from 'platform/web-girder/components/job/JobProgress.vue';
import {
  all, getByValue, type GirderJob, type Status,
} from 'platform/web-girder/components/job/status';
import moment from 'moment';
import { isObject } from 'lodash';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { stopTraining } from 'platform/web-girder/api';
import notificationBus from 'platform/web-girder/plugins/notifications';
import { useJobs } from 'platform/web-girder/store/useJobs';

const JobStatus = all();
const JobStatusMap = {
  Cancelled: JobStatus.CANCELED,
  Error: JobStatus.ERROR,
  Success: JobStatus.SUCCESS,
  Inactive: JobStatus.INACTIVE,
  Queued: JobStatus.QUEUED,
  Running: JobStatus.RUNNING,
  Cancelling: JobStatus.WORKER_CANCELING,
} as Record<string, Status>;
/** Statuses each filter chip selects; Running includes the worker's data-transfer states. */
export const JobStatusFilter: Record<string, number[]> = {
  ...Object.fromEntries(Object.entries(JobStatusMap).map(([name, status]) => [name, [status.value]])),
  Running: [
    JobStatus.RUNNING,
    JobStatus.WORKER_FETCHING_INPUT,
    JobStatus.WORKER_CONVERTING_INPUT,
    JobStatus.WORKER_CONVERTING_OUTPUT,
    JobStatus.WORKER_PUSHING_OUTPUT,
  ].map((status) => status.value),
};
// Admins get no notifications for other users' jobs, so the table polls while shown.
const AdminJobPollMs = 60_000;

/**
 * Girder's worker plugin only moves INACTIVE, QUEUED or RUNNING jobs to CANCELING;
 * a cancel during a worker data-transfer state (820-823) is rejected with a 400.
 */
const CancelableStates = [JobStatus.INACTIVE, JobStatus.QUEUED, JobStatus.RUNNING]
  .map((status) => status.value);

/** A job the cancel endpoint accepts. */
export function isJobCancelable(status: number): boolean {
  return CancelableStates.includes(status);
}

export default defineComponent({
  name: 'AdminJobs',
  components: {
    JobProgress,
  },
  setup() {
    const limit = ref(50);
    const offset = ref(0);
    const jobs = useJobs();
    const { prompt } = usePrompt();
    const table: Ref<(GirderJob & {type: string})[]> = ref([]);
    const jobTypes: Ref<string[]> = ref(['convert', 'celery', 'large_image_tiff', 'pipelines', 'private', 'training', 'DIVE Batch Postprocess']);
    const jobStatusList: Ref<string[]> = ref(['Cancelled', 'Error', 'Inactive', 'Queued', 'Running', 'Cancelling', 'Success']);
    const filterStatus: Ref<string[]> = ref(['Queued', 'Running', 'Error', 'Inactive']);
    const filterTypes: Ref<string[]> = ref(jobTypes.value);
    const trainingInputList: Ref<[string, number][]> = ref([]);
    const trainingListDialog = ref(false);
    const nowrap = { class: 'text-no-wrap' };
    const headers: Ref<DataTableHeader[]> = ref([
      { title: 'Title', key: 'title', cellProps: { class: 'admin-job-title-cell' } },
      { title: 'Type', key: 'type', cellProps: nowrap },
      { title: 'Login', key: 'login', cellProps: nowrap },
      { title: 'User Dir', key: 'userDir', cellProps: nowrap },
      { title: 'Created', key: 'created', cellProps: nowrap },
      { title: 'Updated', key: 'modified', cellProps: nowrap },
      { title: 'Status', key: 'status' },
      { title: 'Info', key: 'params' },
      { title: 'Actions', key: 'actions', cellProps: nowrap },
    ]);
    const initTypes = async () => {
      const typesAndStatus = (await getJobTypesStatus());
      typesAndStatus.data.types.forEach((type) => {
        if (!jobTypes.value.includes(type)) {
          jobTypes.value.push(type);
        }
      });
      filterTypes.value = typesAndStatus.data.types;
    };
    let latestRequest = 0;
    const getData = async () => {
      latestRequest += 1;
      const request = latestRequest;
      const statusNums = filterStatus.value.flatMap(
        (status) => JobStatusFilter[status] ?? [],
      );
      const { data: jobList } = await getRecentJobs(
        limit.value,
        offset.value,
        statusNums,
        filterTypes.value,
      );
      // A slow background refresh must not overwrite a newer filter change.
      if (request === latestRequest) {
        table.value = jobList;
      }
    };
    const refreshInBackground = () => {
      if (document.visibilityState === 'visible') {
        getData().catch(() => undefined);
      }
    };
    const data = computed(() => table.value.map(
      (item) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let params: Record<string, any> = {};
        // Prefer the persisted job.params blob (pipelines/training), then celery kwargs.
        // Kwargs may arrive as an object or JSON string; nested .params must be unwrapped
        // in both cases or login/userDir show as Unknown.
        const jobParams = (item as GirderJob & { params?: Record<string, unknown> }).params;
        if (isObject(jobParams) && Object.keys(jobParams).length) {
          params = jobParams;
        } else {
          let raw: Record<string, unknown> = {};
          if (typeof item.kwargs === 'string') {
            try {
              raw = JSON.parse(item.kwargs) || {};
            } catch {
              raw = {};
            }
          } else if (isObject(item.kwargs)) {
            raw = item.kwargs as Record<string, unknown>;
          }
          if (isObject(raw.params)) {
            params = raw.params as Record<string, unknown>;
          } else {
            params = raw;
          }
        }
        const datasetId = (item as GirderJob & { dataset_id?: string }).dataset_id
          || params?.input_folder
          || params?.folderId
          || params?.source_folder_id
          || null;
        return {
          title: item?.title || 'Unknown',
          type: item.type,
          login: params?.user_login || 'Unknown',
          userDir: params?.user_id || params?.userId || 'Unknown',
          created: moment(item.created).format('M/D/YY h:mm a'),
          createdTitle: moment(item.created).format('dddd, MMMM D, YYYY @ h:mm a'),
          updated: item.updated,
          modified: moment(item.updated).format('M/D/YY h:mm a'),
          modifiedTitle: moment(item.updated).format('dddd, MMMM D, YYYY @ h:mm a'),
          status: item.status,
          params,
          datasetId,
          // Set by the server once the trainer can stop early and keep its model
          stopSupported: !!(item as GirderJob & { dive_stop_supported?: boolean }).dive_stop_supported,
          stopRequested: !!(item as GirderJob & { dive_stop_training?: boolean }).dive_stop_training,
          actions: item._id,
        };
      },
    ));
    let pollTimer: number | undefined;
    onMounted(async () => {
      pollTimer = window.setInterval(refreshInBackground, AdminJobPollMs);
      document.addEventListener('visibilitychange', refreshInBackground);
      notificationBus.on('start', refreshInBackground);
      await initTypes();
      await getData();
    });
    onBeforeUnmount(() => {
      window.clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', refreshInBackground);
      notificationBus.off('start', refreshInBackground);
    });

    watch(() => jobs.runningJobIds.value, async (current: boolean, prev: boolean) => {
      if (prev !== current) {
        await getData();
      }
    });

    const formatStatus = (status: number, updated: string) => {
      const statusDef = getByValue(status) ?? {
        text: 'Unknown', value: status, icon: 'mdi-help', color: 'grey',
      };
      return {
        statusText: statusDef.text,
        statusColor: statusDef.color,
        statusTextColor: 'white',
        statusIcon: statusDef.icon,
        updateString: moment(updated).format('dddd, MMMM D, YYYY @ h:mm a'),
        progressNumber: 100,
        indeterminate: statusDef.indeterminate || statusDef.value === 2,
        // A canceling job's cancel icon stays still; it is not work in progress.
        class: (statusDef.indeterminate || statusDef.value === 2)
          && statusDef.value !== JobStatus.WORKER_CANCELING.value ? ['mdi-spin'] : undefined,
      };
    };
    const getJobStatusColor = (status: string) => JobStatusMap[status]?.color || 'default';

    const modifyJob = async (state: 'Delete' | 'Cancel', jobId: string, title: string) => {
      const result = await prompt({
        title: `${state} Job`,
        text: ['Do you want to delete thie following job?', title],
        confirm: true,
      });
      if (!result) {
        return;
      }
      if (state === 'Delete') {
        await deleteJob(jobId);
      } else if (state === 'Cancel') {
        await cancelJob(jobId);
      }
      await getData();
    };

    const stopTrainingJob = async (jobId: string, title: string) => {
      const result = await prompt({
        title: 'Stop Training and Keep Model',
        text: [
          'Stop this training job after its current step and keep the best model so far?',
          title,
        ],
        confirm: true,
      });
      if (!result) {
        return;
      }
      await stopTraining(jobId);
      await getData();
    };

    const viewTrainingList = (inputList: [string, number][]) => {
      trainingInputList.value = inputList;
      trainingListDialog.value = true;
    };

    return {
      table,
      headers,
      data,
      getData,
      formatStatus,
      jobTypes,
      jobStatusList,
      filterTypes,
      filterStatus,
      getJobStatusColor,
      modifyJob,
      stopTrainingJob,
      isJobCancelable,
      runningStatus: JobStatus.RUNNING.value,
      // View Training Datasets
      viewTrainingList,
      trainingInputList,
      trainingListDialog,
    };
  },

});
</script>

<template>
  <v-container>
    <v-card data-testid="girder-admin-jobs-card">
      <v-card-title> Recent Jobs </v-card-title>
      <v-card-text>
        <v-row data-testid="girder-admin-jobs-type-filter">
          <v-combobox
            v-model="filterTypes"
            :items="jobTypes"
            chips
            closable-chips
            label="Job Types"
            multiple
            variant="outlined"
            @update:model-value="getData"
          >
            <template #chip="{ props, item }">
              <v-chip v-bind="props">
                <strong>{{ item }}</strong>&nbsp;
              </v-chip>
            </template>
          </v-combobox>
        </v-row>
        <v-row>
          <v-combobox
            v-model="filterStatus"
            :items="jobStatusList"
            chips
            closable-chips
            label="Job Statuses"
            multiple
            variant="outlined"
            @update:model-value="getData"
          >
            <template #chip="{ props, item }">
              <v-chip
                v-bind="props"
                :color="getJobStatusColor(item)"
                variant="flat"
              >
                <strong>{{ item }}</strong>&nbsp;
              </v-chip>
            </template>
          </v-combobox>
        </v-row>
        <v-data-table
          :headers="headers"
          :items="data"
          :items-per-page="-1"
          hide-default-footer
          data-testid="girder-admin-jobs-table"
          class="elevation-1"
        >
          <template #[`item.title`]="{ item }">
            <div
              class="admin-job-title"
              :title="item.title"
            >
              {{ item.title }}
            </div>
          </template>
          <template #[`item.userDir`]="{ item }">
            <div v-if="item.userDir === 'Unknown'">
              Unknown
            </div>
            <v-tooltip
              v-else
              location="bottom"
            >
              <template #activator="{ props }">
                <v-btn
                  size="small"
                  variant="flat"
                  :to="`/user/${item.userDir}`"
                  color="info"
                  class="ma-1"
                  v-bind="props"
                >
                  <v-icon size="small">
                    mdi-account
                  </v-icon>
                </v-btn>
              </template>
              <span>Launch User Directory</span>
            </v-tooltip>
          </template>
          <template #[`item.type`]="{ item }">
            {{ item.type }}
          </template>
          <template #[`item.created`]="{ item }">
            <span :title="item.createdTitle">{{ item.created }}</span>
          </template>
          <template #[`item.modified`]="{ item }">
            <span :title="item.modifiedTitle">{{ item.modified }}</span>
          </template>
          <template #[`item.status`]="{ item }">
            <JobProgress :formatted-job="formatStatus(item.status, item.updated)" />
          </template>
          <template #[`item.params`]="{ item }">
            <div v-if="item.type === 'training' && item.params.dataset_input_list">
              <v-tooltip
                location="bottom"
              >
                <template #activator="{ props }">
                  <v-btn
                    size="x-small"
                    variant="flat"
                    color="info"
                    class="ml-0"
                    v-bind="props"
                    @click="viewTrainingList(item.params.dataset_input_list)"
                  >
                    <v-icon size="small">
                      mdi-eye
                    </v-icon>
                  </v-btn>
                </template>
                <span>View Training List</span>
              </v-tooltip>
            </div>
            <div v-else-if="item.datasetId">
              <v-tooltip
                location="bottom"
              >
                <template #activator="{ props }">
                  <v-btn
                    size="x-small"
                    variant="flat"
                    :to="{ name: 'viewer', params: { id: item.datasetId } }"
                    color="info"
                    class="ml-0"
                    v-bind="props"
                  >
                    <v-icon size="small">
                      mdi-eye
                    </v-icon>
                  </v-btn>
                </template>
                <span>Launch dataset viewer</span>
              </v-tooltip>
            </div>
          </template>
          <template #[`item.actions`]="{ item }">
            <v-tooltip location="bottom">
              <template #activator="{ props }">
                <v-btn
                  size="x-small"
                  variant="flat"
                  :to="{ name: 'job', params: { jobId: item.actions } }"
                  color="info"
                  class="ma-1"
                  v-bind="props"
                >
                  <v-icon size="small">
                    mdi-text-box-outline
                  </v-icon>
                </v-btn>
              </template>
              <span>View job logs and manage job</span>
            </v-tooltip>
            <v-tooltip
              v-if="item.status === runningStatus && item.stopSupported"
              location="bottom"
            >
              <template #activator="{ props }">
                <v-btn

                  size="x-small"
                  variant="flat"
                  :disabled="item.stopRequested"
                  color="warning"
                  class="ma-2"
                  v-bind="props"
                  @click="stopTrainingJob(item.actions, item.title)"
                >
                  <v-icon size="small">
                    mdi-content-save-check-outline
                  </v-icon>
                </v-btn>
              </template>
              <span v-if="item.stopRequested">
                Stop requested; the model is saved once the current step ends
              </span>
              <span v-else>Stop training now and keep the best model so far</span>
            </v-tooltip>
            <v-tooltip
              v-if="isJobCancelable(item.status)"
              location="bottom"
            >
              <template #activator="{ props }">
                <v-btn
                  size="x-small"
                  variant="flat"
                  color="warning"
                  class="ma-1"
                  v-bind="props"
                  @click="modifyJob('Cancel', item.actions, item.title)"
                >
                  <v-icon size="small">
                    mdi-close-circle-outline
                  </v-icon>
                </v-btn>
              </template>
              <span>Cancel Job</span>
            </v-tooltip>
            <v-tooltip
              location="bottom"
            >
              <template #activator="{ props }">
                <v-btn
                  size="x-small"
                  variant="flat"
                  color="error"
                  class="ma-1"
                  v-bind="props"
                  @click="modifyJob('Delete', item.actions, item.title)"
                >
                  <v-icon size="small">
                    mdi-delete
                  </v-icon>
                </v-btn>
              </template>
              <span>Delete Job</span>
            </v-tooltip>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
    <v-dialog
      v-model="trainingListDialog"
      width="250"
      color="blue-grey-darken-4"
    >
      <v-card>
        <v-card-title> Training Datasets </v-card-title>
        <v-card-text>
          <v-row
            v-for="(item, index) in trainingInputList"
            :key="item[0]"
            class="my-2 mx-auto"
          >
            <v-col>
              <span> Training Dataset # {{ index }} </span>
            </v-col>
            <v-col>
              <v-tooltip
                location="bottom"
              >
                <template #activator="{ props }">
                  <v-btn
                    variant="flat"
                    size="small"
                    :to="{ name: 'viewer', params: { id: item[0] } }"
                    color="info"
                    class="mx-3"
                    v-bind="props"
                  >
                    <v-icon size="small">
                      mdi-eye
                    </v-icon>
                  </v-btn>
                </template>
                <span>Launch dataset viewer</span>
              </v-tooltip>
            </v-col>
          </v-row>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn
            color="default"
            variant="flat"
            @click="trainingListDialog = false"
          >
            Dismiss
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<style lang="scss" scoped>
/* max-width: 0 lets the title column absorb whatever width the others leave,
   instead of growing the table past its container. */
:deep(.admin-job-title-cell) {
  width: 100%;
  max-width: 0;
}

.admin-job-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
