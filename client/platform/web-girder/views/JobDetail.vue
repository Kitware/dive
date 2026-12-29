<script lang="ts">
import {
  computed, defineComponent, nextTick, onBeforeUnmount, ref, toRef, watch,
} from 'vue';
import { all, getByValue } from 'platform/web-girder/components/job/status';
import {
  buildLogDownload, describeJob, describeProgress, findFirstError, formatDuration, formatSince,
  jobTimes, redactParams,
} from 'platform/web-girder/components/job/jobDetails';

import girderRest from 'platform/web-girder/plugins/girder';
import { LogTailLines, useJobLog } from '../store/useJobLog';

const JobStatus = all();
/** Girder's AccessType.WRITE. */
const GirderAccessWrite = 1;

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
      job, log, visibleLog, hiddenChars, loading, error, running, showFullLog, holdTail, refresh,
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

    watch(follow, (following) => {
      holdTail.value = !following;
    });

    watch(showFullLog, () => {
      const el = logContainer.value;
      if (!el || follow.value) {
        return;
      }
      const fromEnd = el.scrollHeight - el.scrollTop;
      nextTick(() => {
        el.scrollTop = el.scrollHeight - fromEnd;
      });
    });

    const canCancel = computed(() => {
      const { user } = girderRest;
      if (!running.value || !user || !job.value) return false;
      // Girder's cancel endpoint needs WRITE on the job. Jobs copy their dataset's
      // access, so collaborators with write access to the dataset may cancel too.
      const level = job.value._accessLevel;
      if (typeof level === 'number') return level >= GirderAccessWrite;
      return !!user.admin || job.value.userId === user._id;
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

    // Keeps the run time (seconds) and the time since the last update (minutes) current.
    const now = ref(Date.now());
    let clock = 0;
    watch(running, (isRunning) => {
      window.clearInterval(clock);
      now.value = Date.now();
      clock = window.setInterval(() => { now.value = Date.now(); }, isRunning ? 1000 : 30_000);
    }, { immediate: true });
    onBeforeUnmount(() => window.clearInterval(clock));

    const progress = computed(() => (running.value ? describeProgress(job.value?.progress) : null));
    const sinceUpdate = computed(() => formatSince(job.value?.updated, now.value));
    const times = computed(() => (job.value ? jobTimes(job.value, now.value) : null));
    const details = computed(() => (job.value ? describeJob(job.value) : null));
    const paramsText = computed(() => (
      job.value?.params ? JSON.stringify(redactParams(job.value.params), null, 2) : ''
    ));
    const firstError = computed(() => (
      job.value?.status === JobStatus.ERROR.value ? findFirstError(log.value) : null
    ));

    const copied = ref(false);
    const copyFailed = ref(false);
    const errorExcerpt = ref<HTMLElement | null>(null);
    async function copyError() {
      if (!firstError.value) return;
      copyFailed.value = false;
      try {
        // Undefined outside a secure context (a plain-http server that is not localhost).
        if (!navigator.clipboard) throw new Error('Clipboard unavailable');
        await navigator.clipboard.writeText(firstError.value.text);
        copied.value = true;
        window.setTimeout(() => { copied.value = false; }, 2000);
      } catch {
        // Select the excerpt so it can be copied by hand.
        copyFailed.value = true;
        const el = errorExcerpt.value;
        const selection = window.getSelection();
        if (el && selection) {
          const range = document.createRange();
          range.selectNodeContents(el);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      }
    }

    /** Scroll the log so the character at `offset` of the full log is near the top. */
    async function showInLog(offset: number) {
      follow.value = false;
      if (offset < hiddenChars.value) {
        showFullLog.value = true;
      }
      // Let the full log render and the full-log scroll restore run first.
      await nextTick();
      await nextTick();
      const el = logContainer.value;
      const node = el?.firstChild;
      if (!el || !node || node.nodeType !== Node.TEXT_NODE) return;
      const local = Math.min(Math.max(offset - hiddenChars.value, 0), (node as Text).length);
      const range = document.createRange();
      range.setStart(node, local);
      range.setEnd(node, Math.min(local + 1, (node as Text).length));
      const top = range.getBoundingClientRect().top - el.getBoundingClientRect().top;
      el.scrollTop += top - 16;
    }

    function downloadLog() {
      if (!job.value) return;
      const text = buildLogDownload(job.value, log.value);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `job-${props.jobId}.log`;
      anchor.click();
      // Revoking right away can cancel the download in some browsers (Safari).
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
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
      canCancel,
      logContainer,
      refresh,
      scrollToEnd,
      onScroll,
      cancel,
      downloadLog,
      progress,
      times,
      details,
      paramsText,
      firstError,
      copied,
      copyFailed,
      errorExcerpt,
      copyError,
      showInLog,
      formatDuration,
      sinceUpdate,
      tailLines: LogTailLines.toLocaleString(),
      statusText: (value: number) => getByValue(value)?.text ?? String(value),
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
      <div class="text-headline-small mr-4">
        {{ job ? (job.title || job.type || jobId) : jobId }}
      </div>
      <v-chip
        v-if="status"
        size="small"
        :color="status.color"
        variant="flat"
        class="mr-4"
      >
        <v-icon
          size="small"
          start
          :class="running && !cancelRequested ? 'mdi-spin' : undefined"
        >
          {{ status.icon }}
        </v-icon>
        {{ status.text }}
        <v-icon
          v-if="cancelRequested"
          size="small"
          end
          class="mdi-spin"
        >
          mdi-sync
        </v-icon>
      </v-chip>
      <span
        v-if="job && job.updated"
        class="text-body-small text-grey mr-4"
      >
        Updated {{ new Date(job.updated).toLocaleString() }}
        <span v-if="sinceUpdate">({{ sinceUpdate }} ago)</span>
      </span>
      <v-spacer />
      <v-btn
        v-if="job && job.dataset_id"
        size="small"
        variant="flat"
        class="mr-2"
        :to="{ name: 'viewer', params: { id: job.dataset_id } }"
      >
        <v-icon
          size="small"
          start
        >
          mdi-eye
        </v-icon>
        Dataset
      </v-btn>
      <v-btn
        size="small"
        variant="flat"
        class="mr-2"
        :loading="loading"
        @click="refresh"
      >
        <v-icon
          size="small"
          start
        >
          mdi-refresh
        </v-icon>
        Refresh
      </v-btn>
      <v-btn
        size="small"
        variant="flat"
        class="mr-2"
        :href="`/girder/#job/${jobId}`"
        target="_blank"
        rel="noopener noreferrer"
      >
        <v-icon
          size="small"
          start
        >
          mdi-open-in-new
        </v-icon>
        Girder
      </v-btn>
      <v-btn
        v-if="canCancel"
        size="small"
        variant="flat"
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
      density="compact"
    >
      {{ error || cancelError }}
    </v-alert>
    <div
      v-if="progress"
      class="mb-2"
    >
      <div class="text-body-small mb-1">
        {{ progress.label }}
      </div>
      <v-progress-linear
        :model-value="progress.percent ?? 0"
        :indeterminate="progress.percent === null"
        color="light-blue"
        height="8"
        rounded
      />
    </div>
    <v-alert
      v-if="firstError"
      type="error"
      variant="tonal"
      density="compact"
      class="mb-2 flex-grow-0"
      title="First error in the log"
    >
      <pre
        ref="errorExcerpt"
        class="error-excerpt"
      >{{ firstError.text }}</pre>
      <div
        v-if="copyFailed"
        class="text-body-small mt-1"
      >
        Couldn't copy to the clipboard. The error is selected: press Ctrl+C (⌘C) to copy it.
      </div>
      <div class="mt-2">
        <v-btn
          size="small"
          variant="flat"
          class="mr-2"
          @click="copyError"
        >
          <v-icon
            size="small"
            start
          >
            {{ copied ? 'mdi-check' : 'mdi-content-copy' }}
          </v-icon>
          {{ copied ? 'Copied' : 'Copy error' }}
        </v-btn>
        <v-btn
          size="small"
          variant="flat"
          @click="showInLog(firstError.start)"
        >
          <v-icon
            size="small"
            start
          >
            mdi-text-search
          </v-icon>
          Show in log
        </v-btn>
      </div>
    </v-alert>
    <v-expansion-panels
      v-if="job && details"
      class="mb-2 flex-grow-0"
      variant="accordion"
    >
      <v-expansion-panel>
        <v-expansion-panel-title class="py-2">
          <span class="text-body-medium">
            Details
            <span class="text-grey ml-2">
              <template v-if="details.rows.length">
                {{ details.rows[0].label }}: {{ details.rows[0].value }} ·
              </template>
              Waited {{ formatDuration(times ? times.queuedMs : null) }} ·
              Ran {{ formatDuration(times ? times.runMs : null) }}
            </span>
          </span>
        </v-expansion-panel-title>
        <v-expansion-panel-text>
          <div class="details-body">
            <table class="details-table">
              <tbody>
                <tr>
                  <th>Job ID</th>
                  <td>{{ job._id }}</td>
                </tr>
                <tr v-if="job.type">
                  <th>Type</th>
                  <td>{{ job.type }}</td>
                </tr>
                <tr
                  v-for="row in details.rows"
                  :key="row.label"
                >
                  <th>{{ row.label }}</th>
                  <td>{{ row.value }}</td>
                </tr>
                <tr v-if="job.created">
                  <th>Created</th>
                  <td>{{ new Date(job.created).toLocaleString() }}</td>
                </tr>
                <tr>
                  <th>Queue wait</th>
                  <td>{{ formatDuration(times ? times.queuedMs : null) }}</td>
                </tr>
                <tr>
                  <th>Run time</th>
                  <td>{{ formatDuration(times ? times.runMs : null) }}</td>
                </tr>
                <tr v-if="job.timestamps && job.timestamps.length">
                  <th>History</th>
                  <td>
                    <div
                      v-for="(stamp, i) in job.timestamps"
                      :key="i"
                    >
                      {{ statusText(stamp.status) }} at {{ new Date(stamp.time).toLocaleString() }}
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
            <div
              v-if="details.links.length"
              class="mt-2"
            >
              <v-btn
                v-for="link in details.links"
                :key="link.label"
                :to="link.to"
                size="small"
                variant="tonal"
                class="mr-2 mb-1"
              >
                {{ link.label }}
              </v-btn>
            </div>
            <details
              v-if="paramsText"
              class="mt-2"
            >
              <summary class="text-body-small">
                Input parameters
              </summary>
              <pre class="params">{{ paramsText }}</pre>
            </details>
          </div>
        </v-expansion-panel-text>
      </v-expansion-panel>
    </v-expansion-panels>
    <div class="log-panel">
      <div class="log-header d-flex align-center flex-wrap">
        <v-icon
          size="small"
          class="mr-2"
        >
          mdi-console
        </v-icon>
        <span class="text-title-small mr-3">Job log</span>
        <span
          v-if="hiddenChars"
          class="text-body-small text-grey mr-1"
        >
          Showing the last {{ tailLines }} lines.
        </span>
        <a
          v-if="hiddenChars"
          class="text-body-small"
          @click="showFullLog = true"
        >Show the full log</a>
        <v-spacer />
        <span
          class="text-body-small mr-3"
          :class="follow ? 'text-success' : 'text-grey'"
        >
          <v-icon size="x-small">{{ follow ? 'mdi-arrow-down-bold' : 'mdi-pause' }}</v-icon>
          {{ follow ? 'Following' : 'Paused' }}
        </span>
        <v-btn
          size="small"
          variant="text"
          :disabled="!job"
          @click="downloadLog"
        >
          <v-icon
            size="small"
            start
          >
            mdi-download
          </v-icon>
          Download log
        </v-btn>
      </div>
      <div class="log-wrapper">
        <pre
          ref="logContainer"
          class="log"
          @scroll="onScroll"
        >{{ visibleLog }}</pre>
        <v-btn
          v-if="!follow"
          size="small"
          color="primary"
          class="jump-to-end"
          @click="scrollToEnd"
        >
          <v-icon
            size="small"
            start
          >
            mdi-arrow-collapse-down
          </v-icon>
          Jump to end
        </v-btn>
      </div>
    </div>
  </v-container>
</template>

<style lang="scss" scoped>
.job-detail {
  height: calc(100vh - 112px);
  overflow-y: auto;
  // Size to content. v-alert sets a zero flex-basis, which leaves only its padding.
  > :not(.log-panel) {
    flex: none;
  }
}
.log-panel {
  display: flex;
  flex-direction: column;
  flex: 1 0 0;
  // Keep the log usable when the error and details take the room; the page scrolls instead.
  min-height: 240px;
  border: 1px solid rgba(var(--v-border-color), 0.3);
  border-radius: 6px;
  overflow: hidden;
}
.log-header {
  padding: 4px 8px 4px 12px;
  background-color: rgba(var(--v-theme-on-surface), 0.06);
  border-bottom: 1px solid rgba(var(--v-border-color), 0.3);
}
.log-wrapper {
  position: relative;
  flex: 1;
  min-height: 0;
}
.log {
  height: 100%;
  font-family: 'Roboto Mono', Menlo, Consolas, monospace;
  overflow: auto;
  margin: 0;
  padding: 8px 12px;
  background-color: #111;
  color: #ddd;
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
  // Wrap between words; break only what is too long for a line, such as a path.
  overflow-wrap: anywhere;
}
.error-excerpt,
.params {
  max-height: 200px;
  overflow: auto;
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  white-space: pre-wrap;
  // Wrap between words; break only what is too long for a line, such as a path.
  overflow-wrap: anywhere;
}
.error-excerpt {
  // Neutral text: the alert's red on dark red is hard to read at this size.
  color: rgb(var(--v-theme-on-surface));
}
.details-body {
  max-height: 40vh;
  overflow: auto;
}
.details-table {
  border-collapse: collapse;
  font-size: 13px;
  th {
    text-align: left;
    font-weight: 500;
    padding: 2px 16px 2px 0;
    vertical-align: top;
    white-space: nowrap;
    opacity: 0.7;
  }
  td {
    padding: 2px 0;
    word-break: break-all;
  }
}
.jump-to-end {
  position: absolute;
  right: 24px;
  bottom: 16px;
}
</style>
