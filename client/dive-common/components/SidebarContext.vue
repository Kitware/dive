<script lang="ts">
import { computed, defineComponent, type CSSProperties } from 'vue';
import context from 'dive-common/store/context';
import { useDiveApplication } from 'vue-media-annotator/use/useDiveVuetify';

export default defineComponent({
  props: {
    width: {
      type: Number,
      default: 300,
    },
    sidebarMode: {
      type: String,
      default: 'left',
    },
  },
  setup(props) {
    const { appTopOffset } = useDiveApplication();
    const options = computed(() => Object.entries(context.componentMap).map(([value, entry]) => ({
      text: entry.description,
      value,
    })));
    function sidebarStyle(top: number): CSSProperties {
      if (props.sidebarMode === 'bottom') {
        // In bottom mode, use fixed positioning to overlay on the right side
        // Match the toolbar offset used by v-main and stop above the 260px bottom panel.
        return {
          position: 'fixed',
          top: `${top}px`,
          right: '0',
          height: `calc(100vh - ${top}px - 260px)`,
          overflowY: 'hidden',
          zIndex: 10,
        };
      }
      return {
        height: `calc(100vh - ${top}px)`,
        overflowY: 'hidden',
        zIndex: 1,
      };
    }
    return {
      context, options, sidebarStyle, appTopOffset,
    };
  },
});
</script>

<template>
  <div>
    <v-card
      v-if="context.state.active !== null"
      data-testid="sidebar-context"
      :width="width"
      rounded="0"
      border
      class="d-flex flex-column context-sidebar-panel"
      :style="sidebarStyle(appTopOffset)"
    >
      <div data-testid="sidebar-context-header" class="d-flex align-center mx-1">
        <v-select
          :items="options"
          item-title="text"
          item-value="value"
          :model-value="context.state.active"
          :menu-props="{ contentClass: 'sidebar-context-menu' }"
          :list-props="{ density: 'compact' }"
          density="compact"
          variant="solo"
          flat
          hide-details
          style="max-width: 240px;"
          @update:model-value="context.toggle($event)"
        />
        <v-spacer />
        <v-btn
          data-testid="sidebar-context-close-btn"
          icon
          color="white"
          variant="text"
          class="flex-grow-0 flex-shrink-1"
          @click="context.toggle(null)"
        >
          <v-icon>
            mdi-close
          </v-icon>
        </v-btn>
      </div>
      <div data-testid="sidebar-context-content" class="sidebar-content">
        <slot
          v-bind="{ name: context.state.active, subCategory: context.state.subCategory }"
        />
      </div>
    </v-card>
  </div>
</template>

<style lang="scss">
/* The select's menu is teleported out of this component, so this can't be scoped.
   Matches the v2 dense list: 13px / 500 titles. */
.sidebar-context-menu .v-list-item-title {
  font-size: 0.8125rem;
  font-weight: 500;
}
</style>

<style scoped lang="scss">
.context-sidebar-panel {
  transition: none !important;
}

.sidebar-content {
  overflow-y: auto;
}
</style>
