<script lang="ts">
import { defineComponent, PropType } from 'vue';

import { openLink } from '../api';

export default defineComponent({
  props: {
    href: {
      type: String,
      required: true,
    },
    display: {
      type: String as PropType<'block'|'inline'>,
      default: 'block',
    },
  },
  setup(props) {
    function open() {
      openLink(props.href);
    }
    return { open };
  },
});
</script>

<template>
  <span
    class="link"
    :style="{ display }"
    @click="open"
  >
    <slot />
  </span>
</template>

<style scoped>
.link {
  color: rgb(var(--v-theme-primary-lighten-3));
  cursor: pointer;
}
</style>
