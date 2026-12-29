<script lang="ts">
import {
  defineComponent, onBeforeMount, ref,
} from 'vue';
import {
  DEFAULT_JOBS_DISABLED_MESSAGE,
  putJobsDisabled,
} from 'platform/web-girder/api/configuration.service';
import { useConfig } from 'platform/web-girder/store/useConfig';
import AdminContainerUpdate from './AdminContainerUpdate.vue';

export default defineComponent({
  name: 'AdminUpdate',
  components: { AdminContainerUpdate },
  setup() {
    const {
      jobsDisabled: configJobsDisabled,
      jobsDisabledMessage: configJobsDisabledMessage,
      updatePending,
      loadConfig,
      setJobsDisabled,
      setJobsDisabledMessage,
    } = useConfig();

    const savingJobsDisabled = ref(false);
    const jobsDisabled = ref(false);
    const jobsDisabledMessage = ref(DEFAULT_JOBS_DISABLED_MESSAGE);
    const jobsDisabledSaved = ref(false);

    const loadJobsDisabled = async () => {
      await loadConfig();
      jobsDisabled.value = configJobsDisabled.value;
      jobsDisabledMessage.value = configJobsDisabledMessage.value || DEFAULT_JOBS_DISABLED_MESSAGE;
    };

    onBeforeMount(loadJobsDisabled);

    const saveJobsDisabled = async () => {
      savingJobsDisabled.value = true;
      jobsDisabledSaved.value = false;
      try {
        const message = jobsDisabledMessage.value.trim() || DEFAULT_JOBS_DISABLED_MESSAGE;
        const { data } = await putJobsDisabled({
          disabled: jobsDisabled.value,
          message,
        });
        jobsDisabled.value = data.disabled;
        jobsDisabledMessage.value = data.message || DEFAULT_JOBS_DISABLED_MESSAGE;
        setJobsDisabled(data.disabled);
        setJobsDisabledMessage(data.message);
        jobsDisabledSaved.value = true;
      } finally {
        savingJobsDisabled.value = false;
      }
    };

    return {
      updatePending,
      loadJobsDisabled,
      jobsDisabled,
      jobsDisabledMessage,
      savingJobsDisabled,
      jobsDisabledSaved,
      saveJobsDisabled,
      DEFAULT_JOBS_DISABLED_MESSAGE,
    };
  },
});
</script>

<template>
  <v-container>
    <!-- A pending update disables jobs itself. The setting here applies again once it is done. -->
    <v-card
      v-if="!updatePending"
      class="mb-4"
      data-testid="girder-admin-update-card"
    >
      <v-card-title> Disable Jobs </v-card-title>
      <v-card-text>
        <p>
          Temporarily prevent users from launching new pipeline and training jobs
          while updates are performed. Disabled job buttons are grayed out and show
          the message below as a tooltip.
        </p>
        <v-switch
          v-model="jobsDisabled"
          label="Disable running jobs"
          color="warning"
          hide-details
          class="mb-4"
        />
        <v-textarea
          v-model="jobsDisabledMessage"
          label="Disabled jobs message"
          :placeholder="DEFAULT_JOBS_DISABLED_MESSAGE"
          rows="2"
          auto-grow
          variant="outlined"
          clearable
          hint="Shown as a tooltip on disabled Run Pipeline and Run Training buttons"
          persistent-hint
        />
        <v-alert
          v-if="jobsDisabledSaved"
          type="success"
          density="compact"
          class="mt-4"
        >
          Job disable settings saved.
        </v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          color="warning"
          class="ml-2"
          :loading="savingJobsDisabled"
          @click="saveJobsDisabled"
        >
          Save Job Settings
        </v-btn>
      </v-card-actions>
    </v-card>

    <AdminContainerUpdate @pending="loadJobsDisabled" />
  </v-container>
</template>
