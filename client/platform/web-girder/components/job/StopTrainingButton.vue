<script lang="ts">
import { computed, defineComponent, PropType } from 'vue';
import { isAxiosError } from 'axios';
import stopTrainingPrompt from 'dive-common/stopTrainingPrompt';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { stopTraining } from 'platform/web-girder/api';
import { all, type GirderJob } from './status';

/** A job with the fields the server sets while its trainer can stop early. */
type TrainingJob = Pick<GirderJob, '_id' | 'title' | 'status'> & {
  dive_stop_supported?: boolean;
  dive_stop_training?: boolean;
};

/** Stops a running training job and keeps its model. Hidden for jobs that can't. */
export default defineComponent({
  name: 'StopTrainingButton',
  // Attributes such as class belong on the button, not on the tooltip
  inheritAttrs: false,
  props: {
    job: { type: Object as PropType<TrainingJob>, required: true },
  },
  emits: ['changed'],
  setup(props, { emit }) {
    const { prompt } = usePrompt();
    const visible = computed(() => (
      props.job.status === all().RUNNING.value && !!props.job.dive_stop_supported));

    async function stop() {
      const { _id: jobId, title } = props.job;
      if (!await prompt(stopTrainingPrompt(title || 'Training'))) return;
      try {
        await stopTraining(jobId);
      } catch (err) {
        await prompt({
          title: 'Could Not Stop Training',
          text: isAxiosError(err) ? (err.response?.data?.message || err.message) : String(err),
          positiveButton: 'OK',
        });
      }
      // Also after a refusal: the job has usually ended, so its row is out of date
      emit('changed');
    }

    return { visible, stop };
  },
});
</script>

<template>
  <v-tooltip
    v-if="visible"
    location="bottom"
  >
    <template #activator="{ props }">
      <v-btn
        size="x-small"
        variant="flat"
        :disabled="job.dive_stop_training"
        color="warning"
        v-bind="{ ...$attrs, ...props }"
        @click="stop"
      >
        <v-icon size="small">
          mdi-content-save-check-outline
        </v-icon>
      </v-btn>
    </template>
    <span v-if="job.dive_stop_training">
      Stop requested; the model is saved once the current step ends
    </span>
    <span v-else>Stop training now and keep the best model so far</span>
  </v-tooltip>
</template>
