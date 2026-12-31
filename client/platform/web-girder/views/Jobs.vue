<script lang="ts">
import {
  defineComponent, onBeforeUnmount, ref, watch,
} from 'vue';
import { useDiveDisplay } from 'vue-media-annotator/use/useDiveVuetify';
import { GirderJobList } from 'platform/web-girder/components/job';
import StopTrainingButton from 'platform/web-girder/components/job/StopTrainingButton.vue';
import eventBus from 'platform/web-girder/eventBus';
import { useGirderRest } from 'platform/web-girder/plugins/girder';
import { useJobs } from '../store/useJobs';

export default defineComponent({
  name: 'Jobs',
  components: { GirderJobList, StopTrainingButton },
  setup() {
    const { mdAndDown } = useDiveDisplay();
    const restClient = useGirderRest();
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

    restClient.get('job/queued').then(({ data }) => {
      outstandingJobs.value = data.outstanding;
    });

    return {
      mdAndDown,
      outstandingJobs,
      jobList,
      /* methods */
      refreshJobList,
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
          location="bottom"
        >
          <template #activator="{ props }">
            <v-btn
              size="x-small"
              variant="flat"
              :to="{ name: 'viewer', params: { id: item.dataset_id } }"
              color="info"
              class="mr-2"
              v-bind="props"
            >
              <v-icon size="small">
                mdi-eye
              </v-icon>
            </v-btn>
          </template>
          <span>Launch dataset viewer</span>
        </v-tooltip>

        <v-tooltip
          v-if="item.type == 'export' && item.statusText == 'Success'"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-btn
              size="x-small"
              variant="flat"
              :href="`/#/folder/${JSON.parse(item.kwargs).params.input_folder}`"
              color="info"
              class="mr-2"
              v-bind="props"
            >
              <v-icon size="small">
                mdi-folder
              </v-icon>
            </v-btn>
          </template>
          <span>Navigate to exported file</span>
        </v-tooltip>

        <StopTrainingButton
          :job="item"
          class="mr-2"
          @changed="refreshJobList"
        />

        <v-tooltip location="bottom">
          <template #activator="{ props }">
            <v-btn
              size="x-small"
              variant="flat"
              :to="{ name: 'job', params: { jobId: item._id } }"
              color="info"
              class="mr-2"
              v-bind="props"
            >
              <v-icon size="small">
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
        border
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
    </v-card>
  </v-container>
</template>
