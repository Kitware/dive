<script>

import AddOns from './Admin/Addons.vue';
import AdminRecents from './Admin/AdminRecents.vue';
import UserRecents from './Admin/UserRecents.vue';
import AdminJobs from './Admin/AdminJobs.vue';
import AdminBranding from './Admin/AdminBranding.vue';
import AdminStats from './Admin/AdminStats.vue';
import AdminTrainingLimit from './Admin/AdminTrainingLimit.vue';
import AdminUploadedPipelines from './Admin/AdminUploadedPipelines.vue';
import AdminUpdate from './Admin/AdminUpdate.vue';

export default {
  name: 'AdminPage',
  components: {
    AddOns,
    AdminRecents,
    UserRecents,
    AdminJobs,
    AdminBranding,
    AdminStats,
    AdminTrainingLimit,
    AdminUploadedPipelines,
    AdminUpdate,
  },
  props: {
  },

  data() {
    return {
      currentTab: 0,
    };
  },
};
</script>

<template>
  <v-container>
    <v-card
      class="mt-4"
      data-testid="girder-admin-card"
    >
      <v-card-title class="text-title-large pa-4">
        <v-tabs
          v-model="currentTab"
          color="primary"
          data-testid="girder-admin-tabs"
        >
          <v-tab
            :value="0"
            data-testid="girder-admin-tab-recents"
          >
            Recents
          </v-tab>
          <v-tab
            :value="1"
            data-testid="girder-admin-tab-users"
          >
            Users
          </v-tab>
          <v-tab
            :value="2"
            data-testid="girder-admin-tab-jobs"
          >
            Jobs
          </v-tab>
          <v-tab
            :value="3"
            data-testid="girder-admin-tab-addons"
          >
            Addons
          </v-tab>
          <v-tab
            :value="4"
            data-testid="girder-admin-tab-branding"
          >
            Branding
          </v-tab>
          <v-tab
            :value="5"
            data-testid="girder-admin-tab-stats"
          >
            Stats
          </v-tab>
          <v-tab
            :value="6"
            data-testid="girder-admin-tab-update"
          >
            Update
          </v-tab>
        </v-tabs>
      </v-card-title>
      <v-tabs-window v-model="currentTab">
        <v-tabs-window-item :value="0">
          <AdminRecents />
        </v-tabs-window-item>
        <v-tabs-window-item :value="1">
          <UserRecents />
        </v-tabs-window-item>
        <v-tabs-window-item :value="2">
          <AdminTrainingLimit />
          <AdminUploadedPipelines />
          <AdminJobs />
        </v-tabs-window-item>
        <v-tabs-window-item :value="3">
          <AddOns @addon-job-run="currentTab = 2" />
        </v-tabs-window-item>
        <v-tabs-window-item :value="4">
          <AdminBranding />
        </v-tabs-window-item>
        <v-tabs-window-item :value="5">
          <AdminStats />
        </v-tabs-window-item>
        <v-tabs-window-item :value="6">
          <AdminUpdate />
        </v-tabs-window-item>
      </v-tabs-window>

      <v-card-text />
    </v-card>
  </v-container>
</template>
