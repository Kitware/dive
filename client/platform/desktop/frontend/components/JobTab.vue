<script lang="ts">
import { defineComponent } from 'vue';
import { runningJobs } from '../store/jobs';

export default defineComponent({
  setup() {
    return { runningJobs };
  },
});
</script>

<template>
  <v-tab
    :to="{ name: 'jobs' }"
    data-testid="topbar-jobs-tab"
  >
    Jobs
    <v-badge
      :model-value="runningJobs.length >= 1"
      color="warning"
      floating
      location="bottom end"
      offset-x="-6"
      offset-y="28"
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
