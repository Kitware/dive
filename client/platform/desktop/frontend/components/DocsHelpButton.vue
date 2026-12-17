<script lang="ts">
import { defineComponent } from 'vue';

import { openLink } from '../api';

/** A small help icon that opens a page of the user guide in the system browser. */
export default defineComponent({
  name: 'DocsHelpButton',
  props: {
    href: {
      type: String,
      required: true,
    },
    title: {
      type: String,
      default: 'Open the user guide for this page',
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
  <v-btn
    icon
    size="small"
    :title="title"
    :aria-label="title"
    data-testid="docs-help-button"
    @click="open"
  >
    <v-icon size="small">
      mdi-help-circle-outline
    </v-icon>
  </v-btn>
</template>
