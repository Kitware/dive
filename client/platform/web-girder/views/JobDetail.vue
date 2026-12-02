<script lang="ts">
import {
  computed, defineComponent, nextTick, ref, toRef, watch,
} from 'vue';
import { all, getByValue } from '@girder/components/src/components/Job/status';

import girderRest from 'platform/web-girder/plugins/girder';
import { useJobLog } from '../store/useJobLog';

const JobStatus = all();

export default defineComponent({
  name: 'JobDetail',
  props: {
    jobId: {
      type: String,
      required: true,
    },
  },
  setup(props) {
    const {
      job, log, visibleLog, hiddenChars, loading, error, running, showFullLog, refresh,
    } = useJobLog(toRef(props, 'jobId'));
    const logContainer = ref<HTMLElement | null>(null);
    const follow = ref(true);
    const canceling = ref(false);

    const status = computed(() => (job.value ? getByValue(job.value.status) : undefined));

    function scrollToEnd() {
      follow.value = true;
      nextTick(() => {
        const el = logContainer.value;
        if (el) {
          el.scrollTop = el.scrollHeight;
        }
      });
    }

    function onScroll() {
      const el = logContainer.value;
      if (el) {
        follow.value = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
      }
    }

    watch(visibleLog, () => {
      if (follow.value) {
        scrollToEnd();
      }
    });

    const cancelError = ref('');
    const cancelRequested = computed(
      () => !!job.value && job.value.status === JobStatus.WORKER_CANCELING.value,
    );

    async function cancel() {
      canceling.value = true;
      cancelError.value = '';
      try {
        await girderRest.put(`job/${props.jobId}/cancel`);
        await refresh();
      } catch (err) {
        cancelError.value = `Could not cancel the job: ${(err as Error).message}`;
      } finally {
        canceling.value = false;
      }
    }

    function downloadLog() {
      const url = URL.createObjectURL(new Blob([log.value], { type: 'text/plain' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `job-${props.jobId}.log`;
      anchor.click();
      URL.revokeObjectURL(url);
    }

    return {
      job,
      visibleLog,
      hiddenChars,
      loading,
      error,
      running,
      showFullLog,
      status,
      follow,
      canceling,
      cancelError,
      cancelRequested,
      logContainer,
      refresh,
      scrollToEnd,
      onScroll,
      cancel,
      downloadLog,
    };
  },
});
</script>

<template>
  <v-container
    fluid
    class="job-detail d-flex flex-column"
  >
    <div class="d-flex align-center flex-wrap mb-2">
      <v-btn
        icon
        :to="{ name: 'jobs' }"
        class="mr-2"
      >
        <v-icon>mdi-arrow-left</v-icon>
      </v-btn>
      <div class="text-h6 mr-4">
        {{ job ? (job.title || job.type || jobId) : jobId }}
      </div>
      <v-chip
        v-if="status"
        small
        :color="status.color"
        text-color="white"
        class="mr-4"
      >
        <v-icon
          small
          left
          :class="running ? 'mdi-spin' : undefined"
        >
          {{ status.icon }}
        </v-icon>
        {{ status.text }}
      </v-chip>
      <span
        v-if="job"
        class="text-caption grey--text mr-4"
      >
        Updated {{ new Date(job.updated).toLocaleString() }}
      </span>
      <v-spacer />
      <v-btn
        v-if="job && job.dataset_id"
        small
        depressed
        class="mr-2"
        :to="{ name: 'viewer', params: { id: job.dataset_id } }"
      >
        <v-icon
          small
          left
        >
          mdi-eye
        </v-icon>
        Dataset
      </v-btn>
      <v-btn
        small
        depressed
        class="mr-2"
        :loading="loading"
        @click="refresh"
      >
        <v-icon
          small
          left
        >
          mdi-refresh
        </v-icon>
        Refresh
      </v-btn>
      <v-btn
        small
        depressed
        class="mr-2"
        :disabled="!job"
        @click="downloadLog"
      >
        <v-icon
          small
          left
        >
          mdi-download
        </v-icon>
        Log
      </v-btn>
      <v-btn
        small
        depressed
        class="mr-2"
        :href="`/girder/#job/${jobId}`"
        target="_blank"
        rel="noopener noreferrer"
      >
        <v-icon
          small
          left
        >
          mdi-open-in-new
        </v-icon>
        Girder
      </v-btn>
      <v-btn
        v-if="running"
        small
        depressed
        color="error"
        :loading="canceling"
        :disabled="cancelRequested"
        @click="cancel"
      >
        {{ cancelRequested ? 'Canceling…' : 'Cancel job' }}
      </v-btn>
    </div>
    <v-alert
      v-if="error || cancelError"
      type="error"
      dense
    >
      {{ error || cancelError }}
    </v-alert>
    <div
      v-if="hiddenChars"
      class="text-caption mb-1"
    >
      Showing the end of the log.
      <a @click="showFullLog = true">Show the full log</a>
    </div>
    <div class="log-wrapper">
      <pre
        ref="logContainer"
        class="log"
        @scroll="onScroll"
      >{{ visibleLog }}</pre>
      <v-btn
        v-if="!follow"
        small
        color="primary"
        class="jump-to-end"
        @click="scrollToEnd"
      >
        <v-icon
          small
          left
        >
          mdi-arrow-collapse-down
        </v-icon>
        Jump to end
      </v-btn>
    </div>
  </v-container>
</template>

<style lang="scss" scoped>
.job-detail {
  height: calc(100vh - 112px);
}
.log-wrapper {
  position: relative;
  flex: 1;
  min-height: 0;
}
.log {
  height: 100%;
  overflow: auto;
  margin: 0;
  padding: 8px 12px;
  background-color: #111;
  color: #ddd;
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-all;
}
.jump-to-end {
  position: absolute;
  right: 24px;
  bottom: 16px;
}
</style>
