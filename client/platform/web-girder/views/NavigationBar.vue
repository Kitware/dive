<script lang="ts">
import { defineComponent } from 'vue';

import { GirderSearch } from '@girder/components/src';
import NavigationTitle from 'dive-common/components/NavigationTitle.vue';
import UserGuideButton from 'dive-common/components/UserGuideButton.vue';

import { useBrand } from '../store/useBrand';
import { useConfig } from '../store/useConfig';
import { useLocation } from '../store/useLocation';
import { useGirderRest } from '../plugins/girder';
import JobsTab from './JobsTab.vue';

export default defineComponent({
  name: 'GenericNavigationBar',
  components: {
    NavigationTitle,
    UserGuideButton,
    JobsTab,
    GirderSearch,
  },
  setup() {
    const girderRest = useGirderRest();
    const { brandData } = useBrand();
    const { pipelinesEnabled, trainingEnabled } = useConfig();
    const { locationRoute, setRouteFromLocation } = useLocation();

    return {
      girderRest,
      brandData,
      pipelinesEnabled,
      trainingEnabled,
      locationRoute,
      setRouteFromLocation,
    };
  },
  computed: {
    isAdmin() {
      if (this.girderRest) {
        return this.girderRest?.user?.admin || false;
      }
      return false;
    },
  },
  async created() {
    this.girderRest.$on('logout', this.onLogout);
  },
  beforeDestroy() {
    this.girderRest.$off('logout', this.onLogout);
  },
  methods: {
    onLogout() {
      this.$router.push({ name: 'login' });
    },
    logout() {
      this.girderRest.logout();
    },
  },
});
</script>

<template>
  <div>
    <v-app-bar
      app
      data-testid="topbar-app-bar"
    >
      <NavigationTitle :name="brandData.name" />
      <v-tabs
        icons-and-text
        color="accent"
        class="mx-2"
        data-testid="topbar-nav-tabs"
      >
        <v-tab
          exact
          :to="locationRoute"
          data-testid="topbar-data-tab"
        >
          Data
          <v-icon>mdi-database</v-icon>
        </v-tab>
        <JobsTab />
        <v-tab
          v-if="pipelinesEnabled || trainingEnabled"
          to="/trained-models"
          data-testid="topbar-models-tab"
        >
          Models <v-icon>mdi-brain</v-icon>
        </v-tab>
        <v-tab v-if="pipelinesEnabled" to="/query">
          Query <v-icon>mdi-magnify</v-icon>
        </v-tab>
        <v-tab
          to="/review"
          data-testid="topbar-review-tab"
        >
          Review <v-icon>mdi-view-grid-outline</v-icon>
        </v-tab>
        <v-tab
          v-if="pipelinesEnabled"
          to="/scoring"
          data-testid="topbar-scoring-tab"
        >
          Scoring <v-icon>mdi-chart-box-outline</v-icon>
        </v-tab>
        <v-tab
          v-if="isAdmin"
          to="/admin"
          data-testid="topbar-admin-tab"
        >
          Admin <v-icon>mdi-badge-account</v-icon>
        </v-tab>
      </v-tabs>
      <v-spacer />
      <GirderSearch
        :search-types="['user', 'folder']"
        placeholder="search"
        hide-options-menu
        hide-search-icon
        class="mx-2 grow"
        data-testid="topbar-search"
        @select="setRouteFromLocation"
      />
      <user-guide-button />
      <v-btn
        text
        data-testid="topbar-logout-btn"
        @click="logout"
      >
        Logout
      </v-btn>
    </v-app-bar>
    <v-banner
      v-if="brandData.alertMessage"
      color="warning"
      app
      data-testid="girder-alert-banner"
    >
      <v-icon
        class="pr-2"
        large
      >
        mdi-alert-circle
      </v-icon>
      {{ brandData.alertMessage }}
    </v-banner>
  </div>
</template>
