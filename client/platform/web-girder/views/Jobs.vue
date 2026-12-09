<script lang="ts">
import {
  defineComponent, onBeforeUnmount, ref, watch,
} from 'vue';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';
import { GirderJobList } from '@girder/components/src';
import { setUsePrivateQueue, stopTraining } from 'platform/web-girder/api';
import eventBus from 'platform/web-girder/eventBus';
import { useGirderRest } from 'platform/web-girder/plugins/girder';
import { useConfig } from '../store/useConfig';
import { useJobs } from '../store/useJobs';

export default defineComponent({
  name: 'Jobs',
  components: { GirderJobList },
  setup() {
    const { mdAndDown } = useDiveDisplay();
    const privateQueueEnabled = ref(false);
    const loading = ref(true);
    const restClient = useGirderRest();
    const { distributedWorkerEnabled } = useConfig();
    const { runningJobIds } = useJobs();
    const outstandingJobs = ref(0);
    const jobList = ref<{ refreshJobList:() => void } | null>(null);

    // The list only reloads on job notifications, which a dropped socket misses.
    const refreshJobList = () => jobList.value?.refreshJobList();
    eventBus.$on('jobs-synced', refreshJobList);
    onBeforeUnmount(() => eventBus.$off('jobs-synced', refreshJobList));

    watch(runningJobIds, () => {
      restClient.get('job/queued').then(({ data }) => {
        outstandingJobs.value = data.outstanding;
      });
    });

    const stopRequestedJobIds = ref<string[]>([]);

    /** A running training job whose trainer can stop early and keep its model. */
    function canStopTraining(item: { status: number; dive_stop_supported?: boolean }) {
      return item.status === 2 && !!item.dive_stop_supported;
    }

    function isStopRequested(item: { _id: string; dive_stop_training?: boolean }) {
      return !!item.dive_stop_training || stopRequestedJobIds.value.includes(item._id);
    }

    async function stopTrainingJob(jobId: string) {
      await stopTraining(jobId);
      stopRequestedJobIds.value = [...stopRequestedJobIds.value, jobId];
    }

    async function setPrivateQueueEnabled(value: boolean) {
      loading.value = true;
      const resp = await setUsePrivateQueue(restClient.user._id, value);
      privateQueueEnabled.value = resp.data.user_private_queue_enabled;
      loading.value = false;
    }

    restClient.fetchUser()
      .then((user) => {
        privateQueueEnabled.value = user.user_private_queue_enabled;
        loading.value = false;
      });
    restClient.get('job/queued').then(({ data }) => {
      outstandingJobs.value = data.outstanding;
    });

    return {
      mdAndDown,
      privateQueueEnabled,
      distributedWorkerEnabled,
      loading,
      outstandingJobs,
      jobList,
      /* methods */
      canStopTraining,
      isStopRequested,
      stopTrainingJob,
      setPrivateQueueEnabled,
    };
  },
});
</script>

<template>
  <v-container :fluid="mdAndDown">
    <v-alert
      v-if="outstandingJobs"
      type="warning"
      data-testid="girder-jobs-queue-alert"
    >
      There are {{ outstandingJobs }} jobs currently in the job queue (including yours).
      Jobs will be processed in the order in which they are received.
    </v-alert>
    <GirderJobList
      ref="jobList"
      data-testid="girder-jobs-list"
    >
      <template #jobwidget="{ item }">
        <v-tooltip
          v-if="item.dataset_id"
          bottom
        >
          <template #activator="{ on, attrs }">
            <v-btn
              v-bind="attrs"
              x-small
              depressed
              :to="{ name: 'viewer', params: { id: item.dataset_id } }"
              color="info"
              class="mr-2"
              v-on="on"
            >
              <v-icon small>
                mdi-eye
              </v-icon>
            </v-btn>
          </template>
          <span>Launch dataset viewer</span>
        </v-tooltip>

        <v-tooltip
          v-if="item.type == 'export' && item.statusText == 'Success'"
          bottom
        >
          <template #activator="{ on, attrs }">
            <v-btn
              v-bind="attrs"
              x-small
              depressed
              :href="`/#/folder/${JSON.parse(item.kwargs).params.input_folder}`"
              color="info"
              class="mr-2"
              v-on="on"
            >
              <v-icon small>
                mdi-folder
              </v-icon>
            </v-btn>
          </template>
          <span>Navigate to exported file</span>
        </v-tooltip>

        <v-tooltip
          v-if="canStopTraining(item)"
          bottom
        >
          <template #activator="{ on, attrs }">
            <v-btn
              v-bind="attrs"
              x-small
              depressed
              :disabled="isStopRequested(item)"
              color="warning"
              class="mr-2"
              v-on="on"
              @click="stopTrainingJob(item._id)"
            >
              <v-icon small>
                mdi-content-save-check-outline
              </v-icon>
            </v-btn>
          </template>
          <span v-if="isStopRequested(item)">
            Stop requested; the model is saved once the current step ends
          </span>
          <span v-else>Stop training now and keep the best model so far</span>
        </v-tooltip>

        <v-tooltip bottom>
          <template #activator="{ on, attrs }">
            <v-btn
              v-bind="attrs"
              x-small
              depressed
              :to="{ name: 'job', params: { jobId: item._id } }"
              color="info"
              class="mr-2"
              v-on="on"
            >
              <v-icon small>
                mdi-text-box-outline
              </v-icon>
            </v-btn>
          </template>
          <span>View job logs and manage job</span>
        </v-tooltip>
        <span>{{ item.statusText.replace('Inactive', 'Queued') }}</span>
      </template>
    </GirderJobList>
    <v-card
      class="mt-4 pa-6"
      data-testid="girder-jobs-runner-info"
    >
      <v-card
        outlined
        class="mb-6"
        data-testid="girder-jobs-shared-runner"
      >
        <v-card-title>
          Shared Job Runner
        </v-card-title>
        <v-card-text>
          <p class="text-white">
            The job runner is shared between all users of this system and has
            limited GPU capacity. Jobs in queue will be processed in the order in
            which they are received.
          </p>
        </v-card-text>
      </v-card>
      <v-card
        v-if="distributedWorkerEnabled"
        outlined
        data-testid="girder-jobs-private-runner"
      >
        <v-card-title>
          Private Job runner
        </v-card-title>
        <v-card-text>
          <p class="text-white">
            You can run your own personal, dedicated job runner anywhere you have
            compute resources. This could be a lab workstation or a cloud environment like
            Google Cloud. You'll need a local installation of VIAME.
          </p>
          <v-switch
            :input-value="privateQueueEnabled"
            :loading="loading"
            :disabled="loading"
            label="Enable private runner queue"
            hide-details
            @change="setPrivateQueueEnabled"
          />
          <v-alert
            v-if="privateQueueEnabled"
            type="warning"
            class="my-5"
            outlined
          >
            You have enabled the private queue. Jobs created by your user
            account must be processed by a private runner, and will remain
            queued until you configure one.
          </v-alert>
        </v-card-text>
        <v-card-title>
          Complete documentation
        </v-card-title>
        <v-card-text>
          <v-btn
            depressed
            class="mr-3"
            href="https://kitware.github.io/dive/Deployment-Overview/"
          >
            Deployment documentation
          </v-btn>
          <v-btn
            depressed
            href="https://kitware.github.io/dive/Deployment-Docker-Compose/"
          >
            Docker docs
          </v-btn>
        </v-card-text>
        <v-card-title>
          Docker Quickstart
        </v-card-title>
        <v-card-text>
          <p class="text-white">
            Run the worker container under nvidia-docker.
          </p>
          <pre class="code-container">docker run --rm --name dive_worker \
      --gpus all \
      --ipc host \
      --volume "/opt/noaa/viame:/tmp/addons/extracted:ro" \
      -e "WORKER_CONCURRENCY=2" \
      -e "DIVE_USERNAME=username" \
      -e "DIVE_PASSWORD=CHANGEME" \
      -e "DIVE_API_URL=https://viame.kitware.com/api/v1" \
      kitware/viame-worker:gpu</pre>
        </v-card-text>
      </v-card>
    </v-card>
  </v-container>
</template>

<style lang="scss" scoped>
.code-container {
  background-color: black;
  padding: 10px;
  border-radius: 5px;
}
</style>
