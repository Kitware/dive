<script lang="ts">
import { computed, defineComponent, PropType } from 'vue';
import type { Track3dViewerLayout } from 'dive-common/store/settings';

interface LayoutOption {
  value: Track3dViewerLayout;
  title: string;
  subtitle?: string;
}

/** The 3D viewer's on/off button, with a menu choosing where the viewer opens. */
export default defineComponent({
  name: 'Track3dViewerToggle',
  props: {
    modelValue: { type: Boolean, required: true },
    layout: { type: String as PropType<Track3dViewerLayout>, required: true },
    multiCamera: { type: Boolean, default: false },
  },
  emits: ['update:modelValue', 'update:layout'],
  setup(props, { emit }) {
    const options = computed<LayoutOption[]>(() => (props.multiCamera ? [
      { value: 'above', title: 'All cameras, 3D above' },
      { value: 'beside', title: 'All cameras, 3D beside' },
      { value: 'selected', title: 'One camera + 3D', subtitle: 'Shows the selected camera only' },
    ] : [
      { value: 'above', title: '3D above' },
      { value: 'beside', title: '3D beside' },
    ]));
    const activeLayout = computed(() => (
      !props.multiCamera && props.layout === 'selected' ? 'beside' : props.layout
    ));

    function chooseLayout(layout: Track3dViewerLayout) {
      emit('update:layout', layout);
      emit('update:modelValue', true);
    }

    return { options, activeLayout, chooseLayout };
  },
});
</script>

<template>
  <div class="d-flex align-center flex-shrink-0 mx-1">
    <v-tooltip location="bottom" :z-index="20">
      <template #activator="{ props: tooltipProps }">
        <v-btn
          v-bind="tooltipProps"
          data-testid="annotator-track-3d-viewer-toggle"
          class="rounded-e-0"
          :color="modelValue ? 'primary' : undefined"
          :variant="modelValue ? 'flat' : 'text'"
          size="small"
          prepend-icon="mdi-axis-arrow"
          @click="$emit('update:modelValue', !modelValue)"
        >
          3D
        </v-btn>
      </template>
      <span>Toggle the Track 3D Viewer</span>
    </v-tooltip>
    <v-menu location="bottom end">
      <template #activator="{ props: menuProps }">
        <v-btn
          v-bind="menuProps"
          data-testid="annotator-track-3d-viewer-layout"
          class="rounded-s-0 px-0"
          min-width="24"
          :color="modelValue ? 'primary' : undefined"
          :variant="modelValue ? 'flat' : 'text'"
          size="small"
          title="3D viewer layout"
          aria-label="3D viewer layout"
        >
          <v-icon>mdi-menu-down</v-icon>
        </v-btn>
      </template>
      <v-list density="compact">
        <v-list-item
          v-for="option in options"
          :key="option.value"
          :data-testid="`track-3d-viewer-layout-${option.value}`"
          :title="option.title"
          :subtitle="option.subtitle"
          :active="modelValue && activeLayout === option.value"
          @click="chooseLayout(option.value)"
        />
      </v-list>
    </v-menu>
  </div>
</template>
