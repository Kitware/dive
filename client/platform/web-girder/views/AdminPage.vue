<script>

import AddOns from './Admin/Addons.vue';
import AdminRecents from './Admin/AdminRecents.vue';
import UserRecents from './Admin/UserRecents.vue';
import AdminJobs from './Admin/AdminJobs.vue';
import AdminBranding from './Admin/AdminBranding.vue';
import AdminStats from './Admin/AdminStats.vue';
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
    AdminUpdate,
  },
  props: {
  },

  data() {
    return {
      currentTab: null,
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
      <v-card-title class="text-title-large">
        <v-tabs
          v-model="currentTab"
          data-testid="girder-admin-tabs"
        >
          <v-tab data-testid="girder-admin-tab-recents">
            Recents
          </v-tab>
          <v-tab data-testid="girder-admin-tab-users">
            Users
          </v-tab>
          <v-tab data-testid="girder-admin-tab-jobs">
            Jobs
          </v-tab>
          <v-tab data-testid="girder-admin-tab-addons">
            Addons
          </v-tab>
          <v-tab data-testid="girder-admin-tab-branding">
            Branding
          </v-tab>
          <v-tab data-testid="girder-admin-tab-stats">
            Stats
          </v-tab>
          <v-tab data-testid="girder-admin-tab-update">
            Update
          </v-tab>
        </v-tabs>
      </v-card-title>
      <v-tabs-items v-model="currentTab">
        <v-tab-item>
          <AdminRecents />
        </v-tab-item>
        <v-tab-item>
          <UserRecents />
        </v-tab-item>
        <v-tab-item>
          <AdminJobs />
        </v-tab-item>
        <v-tab-item>
          <AddOns @addon-job-run="currentTab = 2" />
        </v-tab-item>
        <v-tab-item>
          <AdminBranding />
        </v-tab-item>
        <v-tab-item>
          <AdminStats />
        </v-tab-item>
        <v-tab-item>
          <AdminUpdate />
        </v-tab-item>
      </v-tabs-items>

      <v-card-text />
    </v-card>
  </v-container>
</template>
