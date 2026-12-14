<script lang="ts">
import { defineComponent } from 'vue';
import { useJobs } from 'platform/web-girder/store/useJobs';

export default defineComponent({
  name: 'JobsTab',
  setup() {
    const { runningJobIds } = useJobs();
    return { runningJobIds };
  },
});
</script>

<template>
  <v-tab
    to="/jobs"
    data-testid="topbar-jobs-tab"
  >
    Jobs
    <v-badge
      :model-value="runningJobIds"
      color="warning"
      floating
      location="bottom end"
      offset-x="-6"
      offset-y="16"
    >
      <template #badge>
        <v-icon
          class="mdi-spin"
          size="x-small"
        >
          mdi-autorenew
        </v-icon>
      </template>
      <v-icon>mdi-format-list-checks</v-icon>
    </v-badge>
  </v-tab>
</template>
