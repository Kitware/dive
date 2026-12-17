<script lang="ts">
import { defineComponent } from 'vue';

/**
 * A v-select option with its description in a tooltip. Bind the props of the
 * select's `item` slot to it and put the option's label in the default slot.
 *
 * The tooltip sits inside the row rather than wrapping it: as a wrapper its
 * activator props carry a ref, which replaces the one the select measures rows
 * with. Unmeasured rows leave the select's virtual scroller stuck on the first
 * few options, with the rest unreachable.
 */
export default defineComponent({
  name: 'DescribedSelectItem',
  props: {
    description: {
      type: String,
      default: '',
    },
  },
});
</script>

<template>
  <v-list-item>
    <template #title>
      <slot />
    </template>
    <v-tooltip
      activator="parent"
      location="left"
      :open-delay="250"
      :disabled="!description"
      max-width="300"
      content-class="pipeline-description-tooltip"
    >
      <span>{{ description }}</span>
    </v-tooltip>
  </v-list-item>
</template>
