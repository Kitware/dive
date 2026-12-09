<script>
export default {
  name: 'NavigationTitle',
  props: {
    name: {
      type: String,
      default: 'DIVE',
    },
  },
  computed: {
    version() {
      return process.env.VUE_APP_GIT_HASH;
    },
  },
};
</script>

<template>
  <v-toolbar-title class="my-title">
    <v-tooltip
      open-delay="200"
      location="bottom"
    >
      <template #activator="{ props }">
        <span v-bind="props">
          <slot>{{ name }}</slot>
        </span>
      </template>
      <span>{{ version }}</span>
    </v-tooltip>
  </v-toolbar-title>
</template>

<style lang="scss" scoped>
/* v4's toolbar title defaults to flex-grow, which opens a gap before the tabs. */
.my-title {
  flex: 0 0 auto;
  overflow: unset;
  margin-inline: 12px 8px;

  /* v4 moved v2's title clipping (overflow/ellipsis) onto an inner placeholder. */
  :deep(.v-toolbar-title__placeholder) {
    overflow: unset;
  }
}
</style>
