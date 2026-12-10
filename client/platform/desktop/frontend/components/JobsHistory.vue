<script lang="ts">
import moment from 'moment';
import {
  defineComponent,
  ref,
  onBeforeUnmount,
} from 'vue';

import { DesktopJob } from 'platform/desktop/constants';
import { cancelJob } from 'platform/desktop/frontend/api';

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
      /* methods */
      openPath,
      toggleVisibleOutput,
      cancelInProgressJob,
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
                  See job working directory for full console log.
                  <br>
                  {{ job.job.workingDir }}
                </p>
              </v-card>
            </v-row>
          </v-card>
        </v-col>
      </v-row>
    </v-col>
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

.selectable {
  cursor: pointer;

  &:hover {
    opacity: 0.8;
  }
}
</style>
