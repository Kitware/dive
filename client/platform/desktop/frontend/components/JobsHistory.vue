<script lang="ts">
import moment from 'moment';
import {
  defineComponent,
  nextTick,
  ref,
  onBeforeUnmount,
} from 'vue';

import { DesktopJob } from 'platform/desktop/constants';
import {
  cancelJob, readJobLog, stopTrainingJob, trainingStopSupported,
} from 'platform/desktop/frontend/api';

import BrowserLink from './BrowserLink.vue';
import NavigationBar from './NavigationBar.vue';
import { datasets } from '../store/dataset';
import { recentHistory, truncateOutputAtLines, gpuJobQueue } from '../store/jobs';

export default defineComponent({
  components: {
    BrowserLink,
    NavigationBar,
  },
  setup() {
    const visibleOutput = ref(null as string | null);

    /* clockDriver causes the page to re-render every second */
    const clockDriver = ref(0);
    const clockDriverInterval = setInterval(() => {
      clockDriver.value += 1;
    }, 1000);
    onBeforeUnmount(() => clearInterval(clockDriverInterval));

    function toggleVisibleOutput(job: DesktopJob) {
      if (job.key === visibleOutput.value) {
        visibleOutput.value = null;
      } else {
        visibleOutput.value = job.key;
      }
    }

    async function openPath(job: DesktopJob) {
      if (job.workingDir) await window.diveDesktop.openPath(job.workingDir);
    }

    const fullLog = ref({
      open: false,
      job: null as DesktopJob | null,
      text: '',
      truncated: false,
      path: '',
      loading: false,
      error: '',
    });
    const fullLogEl = ref<HTMLElement | null>(null);

    async function loadFullLog() {
      const { job } = fullLog.value;
      if (!job) {
        return;
      }
      fullLog.value.loading = true;
      try {
        const result = await readJobLog(job);
        Object.assign(fullLog.value, result, { error: '' });
        await nextTick();
        if (fullLogEl.value) {
          fullLogEl.value.scrollTop = fullLogEl.value.scrollHeight;
        }
      } catch (err) {
        fullLog.value.error = err instanceof Error ? err.message : String(err);
      } finally {
        fullLog.value.loading = false;
      }
    }

    async function showLogFile() {
      if (fullLog.value.path) await window.diveDesktop.openPath(fullLog.value.path);
    }

    function openFullLog(job: DesktopJob) {
      Object.assign(fullLog.value, {
        open: true, job, text: '', truncated: false, path: '', error: '',
      });
      loadFullLog();
    }

    const stopRequestedKeys = ref<string[]>([]);
    const stopSupportedKeys = ref<string[]>([]);

    /* The button only appears once the job's trainer reports it can stop early */
    async function refreshStopSupport() {
      const pending = recentHistory.value.filter(({ job }) => job.jobType === 'training'
        && job.exitCode === null && job.pid > 0 && !stopSupportedKeys.value.includes(job.key));
      const supported = await Promise.all(pending.map(({ job }) => trainingStopSupported(job)));
      const found = pending.filter((_, i) => supported[i]).map(({ job }) => job.key);
      if (found.length) {
        stopSupportedKeys.value = [...stopSupportedKeys.value, ...found];
      }
    }
    refreshStopSupport();
    const stopSupportInterval = setInterval(refreshStopSupport, 5000);
    onBeforeUnmount(() => clearInterval(stopSupportInterval));

    async function stopAndKeepModel(job: DesktopJob): Promise<void> {
      if (job.pid > 0 && job.exitCode === null && !job.cancelledJob) {
        await stopTrainingJob(job);
        stopRequestedKeys.value = [...stopRequestedKeys.value, job.key];
      }
    }

    async function cancelInProgressJob(job: DesktopJob): Promise<void> {
      if (job.pid > 0 && job.exitCode === null && !job.cancelledJob) {
        await cancelJob(job);
      }
    }

    return {
      clockDriver,
      datasets,
      recentHistory,
      gpuJobQueue,
      moment,
      visibleOutput,
      truncateOutputAtLines,
      fullLog,
      fullLogEl,
      /* methods */
      openPath,
      openFullLog,
      loadFullLog,
      showLogFile,
      toggleVisibleOutput,
      cancelInProgressJob,
      stopRequestedKeys,
      stopSupportedKeys,
      stopAndKeepModel,
    };
  },
});
</script>

<template>
  <v-container>
    <v-col>
      <v-row>
        <span style="display: none;">{{ clockDriver }}</span>
        <v-col>
          <h1
            class="text-headline-large mb-4 font-weight-light"
            data-testid="desktop-jobs-history-title"
          >
            Job History ({{ recentHistory.length }})
          </h1>
          <v-card
            v-for="(job, index) in recentHistory.slice().reverse()"
            :key="`${job.job.key}_${job.job.exitCode}_${job.job.cancelledJob}`"
            class=" mb-4"
            min-width="100%"
            :data-testid="'desktop-jobs-history-row-' + index"
          >
            <v-progress-linear
              :color="job.job.exitCode === 0 ? 'success' : 'primary'"
              :indeterminate="job.job.exitCode === null"
              :model-value="100"
            />
            <v-row
              no-gutters
              class="pt-3"
            >
              <v-col cols="1">
                <div class="mt-2 d-flex flex-row justify-center">
                  <v-icon
                    v-if="job.job.exitCode === null"
                    class="mdi-spin"
                  >
                    mdi-autorenew
                  </v-icon>
                  <v-icon
                    v-else-if="job.job.exitCode === 0"
                    color="success"
                  >
                    mdi-check-circle
                  </v-icon>
                  <v-icon
                    v-else-if="job.job.cancelledJob"
                    color="warning"
                  >
                    mdi-cancel
                  </v-icon>
                  <v-icon
                    v-else
                    color="error"
                  >
                    mdi-close
                  </v-icon>
                </div>
              </v-col>
              <v-col cols="8">
                <v-card-title class="text-primary-lighten-3 text-decoration-none pt-0">
                  {{ job.job.jobType }}:
                  <template v-if="job.job.datasetIds.length > 0">
                    {{ datasets[job.job.datasetIds[0]]
                      ? datasets[job.job.datasetIds[0]].name : job.job.datasetIds.join(', ') }}
                  </template>
                  <template v-else>
                    {{ job.job.title }}
                  </template>
                </v-card-title>
                <v-card-subtitle>
                  <table class="key-value-table">
                    <tbody>
                      <tr v-if="'pipeline' in job.job.args">
                        <td>Pipe</td>
                        <td>{{ job.job.args.pipeline.pipe }}</td>
                      </tr>
                      <tr>
                        <td>PID</td>
                        <!-- A negative pid is the placeholder a job carries
                             while its inputs are being prepared and no process
                             exists yet. -->
                        <td>{{ job.job.pid >= 0 ? job.job.pid : 'starting…' }}</td>
                      </tr>
                      <tr v-if="job.job.datasetIds.length > 0">
                        <td>datasets</td>
                        <td>
                          <span
                            v-for="dataset in job.job.datasetIds"
                            :key="dataset"
                          >
                            <router-link
                              class="mr-1"
                              :to="{ name: 'viewer', params: { id: dataset } }"
                            >
                              {{ dataset }}
                            </router-link>
                          </span>
                        </td>
                      </tr>
                      <tr v-if="job.job.workingDir">
                        <td>work dir</td>
                        <td>
                          <span
                            class="selectable"
                            @click="openPath(job.job)"
                          >
                            <span class="text-decoration-underline">show in file manager</span>
                            <v-icon
                              size="small"
                              class="mx-2"
                            >
                              mdi-folder-open
                            </v-icon>
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </v-card-subtitle>
              </v-col>
              <v-col cols="3">
                <div class="ma-3">
                  <v-icon class="pr-2">
                    mdi-calendar
                  </v-icon>
                  {{ moment(job.job.startTime).fromNow() }}
                </div>
                <div
                  class="ma-3 pr-2"
                >
                  <v-icon class="pr-2">
                    mdi-timer
                  </v-icon>
                  <span>
                    {{
                      moment.utc(
                        moment(job.job.endTime || moment())
                          .diff(moment(job.job.startTime)),
                      )
                        .format("HH:mm:ss")
                    }}
                  </span>
                </div>
                <div v-if="job.job.exitCode === null && stopSupportedKeys.includes(job.job.key)">
                  <v-btn
                    variant="text"
                    size="small"
                    class="mb-2 text-warning-lighten-3 text-decoration-none"
                    :disabled="job.job.pid <= 0 || stopRequestedKeys.includes(job.job.key)"
                    @click="stopAndKeepModel(job.job)"
                  >
                    <v-icon
                      color="warning-lighten-3"
                      class="pr-2"
                    >
                      mdi-content-save-check-outline
                    </v-icon>
                    {{ stopRequestedKeys.includes(job.job.key)
                      ? 'Stopping, saving model...' : 'Stop and Keep Model' }}
                  </v-btn>
                </div>
                <div v-if="job.job.exitCode === null">
                  <v-btn
                    variant="text"
                    size="small"
                    class="mb-2 text-error-lighten-3 text-decoration-none"
                    :disabled="job.job.pid <= 0"
                    @click="cancelInProgressJob(job.job)"
                  >
                    <v-icon
                      color="error-lighten-3"
                      class="pr-2"
                    >
                      mdi-cancel
                    </v-icon>
                    Cancel Job
                  </v-btn>
                </div>
                <v-btn
                  variant="text"
                  size="small"
                  class="mb-2 text-primary-lighten-3 text-decoration-none"
                  @click="toggleVisibleOutput(job.job)"
                >
                  <v-icon
                    color="primary-lighten-3"
                    class="pr-2"
                  >
                    mdi-console
                  </v-icon> {{ job.job.key === visibleOutput ? 'Hide' : 'Show' }} Console Log
                </v-btn>
                <v-btn
                  v-if="job.job.workingDir"
                  variant="text"
                  size="small"
                  class="mb-2 text-primary-lighten-3 text-decoration-none"
                  @click="openFullLog(job.job)"
                >
                  <v-icon
                    color="primary-lighten-3"
                    class="pr-2"
                  >
                    mdi-text-box-outline
                  </v-icon> Full Log
                </v-btn>
              </v-col>
            </v-row>
            <v-row
              v-if="visibleOutput === job.job.key"
              class="pa-3"
              no-gutters
            >
              <v-card
                flat
                rounded
                color="black"
                min-width="100%"
                height="220"
                class="px-4 py-1"
                style="overflow-y: auto;"
              >
                <p
                  v-for="(line, i) in job.truncatedLogs.slice().reverse()"
                  :key="line + i"
                  class="my-1 terminal"
                >
                  {{ job.totalLogLength - i - 1 }}. {{ line.replace('\n', '') }}
                </p>
                <p
                  v-if="job.totalLogLength >= truncateOutputAtLines"
                  class="my-1 terminal terminal-meta"
                >
                  ______________________________
                  <br><br>
                  Logging truncated at {{ truncateOutputAtLines }} most recent lines.
                  <a @click="openFullLog(job.job)">Open the full log</a>
                </p>
              </v-card>
            </v-row>
          </v-card>
        </v-col>
      </v-row>
    </v-col>
    <v-dialog
      v-model="fullLog.open"
      max-width="1200"
    >
      <v-card>
        <v-card-title>
          {{ fullLog.job ? fullLog.job.title : '' }}
          <v-spacer />
          <v-btn
            size="small"
            variant="flat"
            class="mr-2"
            :loading="fullLog.loading"
            @click="loadFullLog"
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
            :disabled="!fullLog.path"
            @click="showLogFile"
          >
            <v-icon
              size="small"
              start
            >
              mdi-folder-open
            </v-icon>
            Show file
          </v-btn>
        </v-card-title>
        <v-card-text>
          <v-alert
            v-if="fullLog.error"
            type="error"
            density="compact"
          >
            {{ fullLog.error }}
          </v-alert>
          <div
            v-if="fullLog.truncated"
            class="text-body-small mb-1"
          >
            Showing the end of a large log. Use "Show file" for all of it.
          </div>
          <pre
            ref="fullLogEl"
            class="full-log terminal"
          >{{ fullLog.text }}</pre>
        </v-card-text>
      </v-card>
    </v-dialog>
  </v-container>
</template>

<style lang="scss" scoped>
@import 'dive-common/components/styles/KeyValueTable.scss';

.terminal {
  font-family: monospace;
  font-size: 12px;

  &.terminal-meta {
    opacity: 0.7;
  }
}

.full-log {
  height: 70vh;
  overflow: auto;
  margin: 0;
  padding: 8px 12px;
  background-color: black;
  white-space: pre-wrap;
  word-break: break-all;
}

.selectable {
  cursor: pointer;

  &:hover {
    opacity: 0.8;
  }
}
</style>
