<script lang="ts">
import { defineComponent } from 'vue';
import FilterList from 'vue-media-annotator/components/Types/FilterList.vue';
import GroupList from 'vue-media-annotator/components/GroupList.vue';

import StackedVirtualSidebarContainer from 'dive-common/components/StackedVirtualSidebarContainer.vue';
import {
  useGroupFilterControls, useGroupStyleManager, useReadOnlyMode,
} from 'vue-media-annotator/provides';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';

export default defineComponent({
  name: 'GroupSidebar',

  components: {
    GroupList,
    FilterList,
    StackedVirtualSidebarContainer,
  },

  props: {
    width: {
      type: Number,
      default: 300,
    },
  },

  setup() {
    const groupFilterControls = useGroupFilterControls();
    const styleManager = useGroupStyleManager();
    const readOnlyMode = useReadOnlyMode();
    const { visible } = usePrompt();

    return {
      styleManager,
      groupFilterControls,
      readOnlyMode,
      visible,
    };
  },
});
</script>

<template>
  <StackedVirtualSidebarContainer
    data-testid="sidebar-group"
    :width="width"
    :enable-slot="false"
  >
    <template #default="{ topHeight, bottomHeight }">
      <FilterList
        :show-empty-types="true"
        :height="topHeight - 46"
        :width="width"
        :style-manager="styleManager"
        :filter-controls="groupFilterControls"
        group
        class="flex-shrink-1 flex-grow-1"
      />
      <v-divider class="flex-0-0" />
      <GroupList
        class="flex-grow-0 flex-shrink-0"
        :height="bottomHeight"
        :hotkeys-disabled="visible() || readOnlyMode"
      />
    </template>
  </StackedVirtualSidebarContainer>
</template>
