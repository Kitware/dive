<script lang="ts">
import {
  defineComponent,
  ref,
} from 'vue';

import BrowserLink from './BrowserLink.vue';
import NavigationBar from './NavigationBar.vue';
import JobsHistory from './JobsHistory.vue';
import JobsQueued from './JobsQueued.vue';

export default defineComponent({
  components: {
    BrowserLink,
    NavigationBar,
    JobsHistory,
    JobsQueued,
  },
  setup() {
    const tab = ref('history');
    return {
      tab,
    };
  },
});
</script>

<template>
  <v-main>
    <navigation-bar />
    <v-tabs
      v-model="tab"
      align-tabs="center"
      data-testid="desktop-jobs-tabs"
    >
      <v-tab
        value="history"
        style="flex-grow:1"
        data-testid="desktop-jobs-history-tab"
      >
        Job History
      </v-tab>
      <v-tab
        value="queued"
        style="flex-grow:1"
        data-testid="desktop-jobs-queued-tab"
      >
        Queued Jobs
      </v-tab>
    </v-tabs>
    <v-tabs-window v-model="tab">
      <v-tabs-window-item value="history">
        <jobs-history />
      </v-tabs-window-item>
      <v-tabs-window-item value="queued">
        <jobs-queued />
      </v-tabs-window-item>
    </v-tabs-window>
  </v-main>
</template>
