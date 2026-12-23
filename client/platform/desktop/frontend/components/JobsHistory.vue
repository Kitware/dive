<script lang="ts">
import moment from 'moment';
import {
  computed,
  defineComponent,
  nextTick,
  ref,
  onBeforeUnmount,
} from 'vue';

import { DesktopJob, TrainingStopState } from 'platform/desktop/constants';
import {
  cancelJob, readJobLog, stopTrainingJob, trainingStopState,
} from 'platform/desktop/frontend/api';
import stopTrainingPrompt from 'dive-common/stopTrainingPrompt';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';

import BrowserLink from './BrowserLink.vue';
import NavigationBar from './NavigationBar.vue';
import { datasets } from '../store/dataset';
import {
  recentHistory, truncateOutputAtLines, gpuJobQueue, deleteJobs,
} from '../store/jobs';

export default defineComponent({
  components: {
    BrowserLink,
    NavigationBar,
  },
  setup() {
    const { prompt } = usePrompt();
    const visibleOutput = ref(null as string | null);
    const deleting = ref(false);
    /** How many history cards to mount; full list stays in the store. */
    const pageSize = 25;
    const visibleCount = ref(pageSize);

    /* clockDriver causes the page to re-render every second */
    const clockDriver = ref(0);
    const clockDriverInterval = setInterval(() => {
      clockDriver.value += 1;
    }, 1000);
    onBeforeUnmount(() => clearInterval(clockDriverInterval));

    const finishedJobs = computed(() => recentHistory.value
      .filter((entry) => entry.job.endTime !== undefined)
      .map((entry) => entry.job));
    // recentHistory is newest-first; only mount a window so the 1s clock
    // refresh does not re-render every card when DIVE_Jobs is large.
    const visibleHistory = computed(() => recentHistory.value.slice(0, visibleCount.value));
    const hiddenCount = computed(() => Math.max(0, recentHistory.value.length - visibleCount.value));

    function showMoreJobs() {
      visibleCount.value += pageSize;
    }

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

    /* By job key. Read back from disk, so leaving this page forgets nothing. */
    const stopStates = ref<Record<string, TrainingStopState>>({});

    function canStopTraining(job: DesktopJob) {
      return job.jobType === 'training' && job.pid > 0 && job.exitCode === null && !job.cancelledJob;
    }

    async function refreshStopStates() {
      const pending = recentHistory.value
        .map(({ job }) => job)
        .filter((job) => canStopTraining(job) && !stopStates.value[job.key]?.requested);
      await Promise.all(pending.map(async (job) => {
        stopStates.value[job.key] = await trainingStopState(job);
      }));
    }
    refreshStopStates();
    const stopStatesInterval = setInterval(refreshStopStates, 5000);
    onBeforeUnmount(() => clearInterval(stopStatesInterval));

    async function stopAndKeepModel(job: DesktopJob): Promise<void> {
      const confirmed = await prompt(stopTrainingPrompt(job.title));
      // The job may have ended while the question was open
      if (!confirmed || !canStopTraining(job)) return;
      await stopTrainingJob(job);
      await refreshStopStates();
    }

    async function cancelInProgressJob(job: DesktopJob): Promise<void> {
      if (job.pid > 0 && job.exitCode === null && !job.cancelledJob) {
        await cancelJob(job);
      }
    }

    async function confirmAndDelete(jobs: DesktopJob[], title: string, text: string[]) {
      if (!jobs.length) return;
      const confirmed = await prompt({
        title,
        text,
        positiveButton: 'Delete',
        negativeButton: 'Cancel',
        confirm: true,
      });
      if (!confirmed) return;
      deleting.value = true;
      try {
        await deleteJobs(jobs);
        if (fullLog.value.job && jobs.some((job) => job.key === fullLog.value.job?.key)) {
          fullLog.value.open = false;
        }
      } catch (err) {
        prompt({
          title: 'Delete Failed',
          text: err instanceof Error ? err.message : String(err),
          positiveButton: 'OK',
        });
      } finally {
        deleting.value = false;
      }
    }

    async function deleteJob(job: DesktopJob) {
      if (job.endTime === undefined) return;
      await confirmAndDelete(
        [job],
        'Delete job history',
        [
          'Remove this job from history and delete its working directory on disk?',
          'If this was an interrupted training run, its resume state is deleted too.',
          'Pipeline outputs already imported into a dataset, and trained models under DIVE_Pipelines, are not affected.',
        ],
      );
    }

    async function clearFinishedJobs() {
      await confirmAndDelete(
        finishedJobs.value,
        'Clear finished jobs',
        [
          `Remove ${finishedJobs.value.length} finished job(s) from history and delete their working directories?`,
          'Running jobs are kept. Interrupted training folders (resume state) are removed with the rest.',
          'Pipeline outputs already imported into a dataset, and trained models under DIVE_Pipelines, are not affected.',
        ],
      );
    }

    return {
      clockDriver,
      datasets,
      recentHistory,
      visibleHistory,
      hiddenCount,
      finishedJobs,
      deleting,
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
      deleteJob,
      clearFinishedJobs,
      showMoreJobs,
      stopStates,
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
          <div class="d-flex align-center mb-4 flex-wrap">
            <h1
              class="text-headline-large font-weight-light mb-0"
              data-testid="desktop-jobs-history-title"
            >
              Job History ({{ recentHistory.length }})
            </h1>
            <v-spacer />
            <v-btn
              v-if="finishedJobs.length"
              variant="outlined"
              size="small"
              color="error"
              class="ml-2"
              :loading="deleting"
              data-testid="desktop-jobs-history-clear"
              @click="clearFinishedJobs"
            >
              <v-icon
                size="small"
                start
              >
                mdi-delete-sweep
              </v-icon>
              Clear finished ({{ finishedJobs.length }})
            </v-btn>
          </div>
          <v-card
            v-for="(job, index) in visibleHistory"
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
                    v-else-if="job.job.interrupted"
                    color="warning"
                  >
                    mdi-alert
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
                  <span
                    v-if="job.job.interrupted"
                    class="text-warning text-body-medium ms-2"
                  >
                    (interrupted)
                  </span>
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
                <div v-if="job.job.exitCode === null && stopStates[job.job.key]?.supported">
                  <v-btn
                    variant="text"
                    size="small"
                    class="mb-2 text-warning-lighten-3 text-decoration-none"
                    :disabled="job.job.pid <= 0 || stopStates[job.job.key].requested"
                    @click="stopAndKeepModel(job.job)"
                  >
                    <v-icon
                      color="warning-lighten-3"
                      class="pr-2"
                    >
                      mdi-content-save-check-outline
                    </v-icon>
                    {{ stopStates[job.job.key].requested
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
                <v-btn
                  v-if="job.job.endTime !== undefined"
                  variant="text"
                  size="small"
                  class="mb-2 text-error-lighten-3 text-decoration-none"
                  :disabled="deleting"
                  :data-testid="'desktop-jobs-history-delete-' + index"
                  @click="deleteJob(job.job)"
                >
                  <v-icon
                    color="error-lighten-3"
                    class="pr-2"
                  >
                    mdi-delete
                  </v-icon>
                  Delete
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
          <div
            v-if="hiddenCount > 0"
            class="d-flex justify-center mb-4"
          >
            <v-btn
              variant="outlined"
              data-testid="desktop-jobs-history-show-more"
              @click="showMoreJobs"
            >
              Show more ({{ hiddenCount }} older)
            </v-btn>
          </div>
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
