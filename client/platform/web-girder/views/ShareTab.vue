<script lang="ts">
import { defineComponent } from 'vue';
import { useLocation } from '../store/useLocation';

export default defineComponent({
  name: 'ShareTab',
  props: {
    value: {
      type: Number,
      required: true,
    },
  },
  setup() {
    const { locationRoute, setSelected } = useLocation();

    const clearSelected = () => {
      setSelected([]);
    };

    return {
      locationRoute,
      clearSelected,
    };
  },
});
</script>

<template>
  <v-tabs
    align-tabs="end"
    color="primary"
    class="px-4 flex-grow-1"
    data-testid="girder-share-tabs"
    @update:model-value="clearSelected"
  >
    <v-tab
      :to="locationRoute"
      data-testid="girder-browse-tab"
    >
      <v-icon class="mr-2">
        mdi-folder-multiple
      </v-icon>
      Browse Data
    </v-tab>
    <v-tab
      :to="{ name: 'shared' }"
      data-testid="girder-shared-tab"
    >
      <v-tooltip
        location="bottom"
        open-delay="200"
        max-width="320"
      >
        <template #activator="{ props }">
          <span
            class="d-inline-flex align-center"
            v-bind="props"
          >
            <v-icon class="tab-icon">
              mdi-share-variant
            </v-icon>
            Shared with Me
          </span>
        </template>
        <span>
          Private datasets another user shared with you through access control.
          Public datasets editable by all users are not listed here.
        </span>
      </v-tooltip>
    </v-tab>
    <v-tab
      :to="{ name: 'summary' }"
      data-testid="girder-summary-tab"
    >
      <v-icon class="tab-icon">
        mdi-tag
      </v-icon>
      Label summaries
    </v-tab>
  </v-tabs>
</template>

<style scoped>
/* v2 drew unselected tabs at 60% of the text color. */
.v-tabs :deep(.v-tab:not(.v-tab--selected)) {
  color: rgba(var(--v-theme-on-surface), 0.6);
}

.tab-icon {
  width: 28px;
  margin-right: 10px;
}
</style>
