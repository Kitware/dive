<script lang="ts">
import {
  Job,
  JobType,
} from 'platform/desktop/constants';
import {
  defineComponent,
  ref,
  Ref,
  watch,
  onMounted,
} from 'vue';
import {
  queuedCpuJobs,
  queuedGpuJobs,
  removeJobFromQueue,
  // removeJobFromQueue,
} from 'platform/desktop/frontend/store/jobs';
import type { ScoringSource } from 'dive-common/scoring/types';
import { datasets } from '../store/dataset';

export default defineComponent({
  setup() {
    function datasetName(id: string) {
      return datasets.value[id]?.name || id;
    }

    const queuedJobSpecs: Ref<Job[]> = ref([]);
    function updateQueuedJobSpecs() {
      queuedJobSpecs.value = [];
      queuedGpuJobs.value.forEach((spec: Job) => queuedJobSpecs.value.push(spec));
      queuedCpuJobs.value.forEach((spec: Job) => queuedJobSpecs.value.push(spec));
    }
    watch([() => queuedCpuJobs, () => queuedGpuJobs], updateQueuedJobSpecs, { deep: true });

    function getQueuedJobTitle(jobSpec: Job): string {
      if (jobSpec.type === JobType.Conversion) {
        return `conversion: ${datasets.value[jobSpec.meta.id]?.name || jobSpec.meta.id}`;
      }
      if (jobSpec.type === JobType.RunPipeline) {
        return `pipeline: ${datasets.value[jobSpec.datasetId]?.name || jobSpec.datasetId}`;
      }
      if (jobSpec.type === JobType.ExportTrainedPipeline) {
        return `export trained pipeline: ${jobSpec.path}`;
      }
      if (jobSpec.type === JobType.BuildSearchIndex) {
        return `indexing: ${datasetName(jobSpec.datasetId)} (${jobSpec.method})`;
      }
      if (jobSpec.type === JobType.RunTraining) {
        const title = `training: ${datasetName(jobSpec.datasetIds[0])}`;
        if (jobSpec.datasetIds.length > 1) {
          return `${title} (and ${jobSpec.datasetIds.length - 1} more)`;
        }
        return title;
      }
      if (jobSpec.type === JobType.RunScoring) {
        const label = (source: ScoringSource) => source.label || datasetName(source.datasetId);
        const [first] = jobSpec.pairs;
        let { title } = jobSpec;
        if (!title && first) {
          title = `${label(first.computed)} vs ${label(first.truth)}`;
          if (jobSpec.pairs.length > 1) {
            title += ` (+${jobSpec.pairs.length - 1} more)`;
          }
        }
        return `scoring: ${title || 'no sequences'}`;
      }
      return 'queued job';
    }

    function getJobDatasets(jobSpec: Job): string[] {
      if (jobSpec.type === JobType.Conversion) {
        return [jobSpec.meta.id];
      }
      if (jobSpec.type === JobType.RunPipeline || jobSpec.type === JobType.BuildSearchIndex) {
        return [jobSpec.datasetId];
      }
      if (jobSpec.type === JobType.RunTraining) {
        return jobSpec.datasetIds;
      }
      if (jobSpec.type === JobType.RunScoring) {
        return [...new Set(jobSpec.pairs.flatMap((pair) => [pair.computed.datasetId, pair.truth.datasetId]))];
      }
      return [];
    }

    onMounted(() => {
      updateQueuedJobSpecs();
    });

    return {
      JobType,
      queuedJobSpecs,
      datasets,
      datasetName,
      getQueuedJobTitle,
      getJobDatasets,
      removeJobFromQueue,
    };
  },
});
</script>

<template>
  <v-container>
    <v-col>
      <v-row>
        <v-col>
          <h1
            class="text-headline-large mb-4 font-weight-light"
            data-testid="desktop-jobs-queued-title"
          >
            Queued Jobs ({{ queuedJobSpecs.length }})
          </h1>
          <v-card
            v-for="jobSpec, index in queuedJobSpecs"
            :key="index"
            :data-testid="'desktop-jobs-queued-row-' + index"
          >
            <v-row>
              <v-col cols="9">
                <v-card-title class="text-primary-lighten-3 text-decoration-none pt-0">
                  <v-icon class="pr-4">
                    mdi-timer-sand
                  </v-icon>
                  {{ getQueuedJobTitle(jobSpec) }}
                </v-card-title>
                <v-card-text>
                  <table class="key-value-table">
                    <tr v-if="jobSpec.type === JobType.RunPipeline || jobSpec.type === JobType.ExportTrainedPipeline">
                      <td>Pipe</td>
                      <td>{{ jobSpec.pipeline.name }}</td>
                    </tr>
                    <tr v-if="getJobDatasets(jobSpec).length > 0">
                      <td>Datasets</td>
                      <td>
                        <span
                          v-for="dataset in getJobDatasets(jobSpec)"
                          :key="dataset"
                        >
                          <router-link
                            class="mr-1"
                            :to="{ name: 'viewer', params: { id: dataset } }"
                          >
                            {{ datasetName(dataset) }}
                          </router-link>
                        </span>
                      </td>
                    </tr>
                  </table>
                </v-card-text>
              </v-col>
              <v-col cols="3">
                <v-btn
                  variant="text"
                  size="small"
                  class="mb-2 text-error-lighten-3 tet-decoration-none"
                  @click="removeJobFromQueue(jobSpec)"
                >
                  <v-icon
                    color="error-lighten-3"
                    class="pr-2"
                  >
                    mdi-cancel
                  </v-icon>
                  Cancel Job
                </v-btn>
              </v-col>
            </v-row>
          </v-card>
        </v-col>
      </v-row>
    </v-col>
  </v-container>
</template>

<style lang="scss" scoped>
@import 'dive-common/components/styles/KeyValueTable.scss';
</style>
