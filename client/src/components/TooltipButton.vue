<script lang="ts">
import { defineComponent, PropType } from 'vue';

export default defineComponent({
  name: 'TooltipButton',
  props: {
    icon: {
      type: String as PropType<string>,
      required: true,
    },
    tooltipText: {
      type: String as PropType<string>,
      required: true,
    },
    disabled: {
      type: Boolean as PropType<boolean>,
      default: false,
    },
    color: {
      type: String as PropType<string>,
      default: undefined,
    },
    delay: {
      type: Number,
      default: 600,
    },
    size: {
      type: String,
      default: 'small',
    },
    outlined: {
      type: Boolean,
      default: false,
    },
    tile: {
      type: Boolean,
      default: false,
    },
  },

  emits: ['click'],
});
</script>

<template>
  <v-tooltip
    location="bottom"
    :open-delay="delay"
  >
    <template #activator="{ props }">
      <v-btn
        :size="['small', 'x-small'].includes(size) ? size : undefined"
        icon
        :disabled="disabled"
        :color="color"
        variant="text"
        :outlined="outlined"
        :tile="tile"
        class="ma-0"
        v-bind="props"
        @click="$emit('click', $event)"
      >
        <!-- v2 drew an x-small icon button's icon at 18px, small and default at 24px. -->
        <v-icon :size="size === 'x-small' ? 18 : undefined">
          {{ icon }}
        </v-icon>
      </v-btn>
    </template>
    <span>{{ tooltipText }}</span>
  </v-tooltip>
</template>
