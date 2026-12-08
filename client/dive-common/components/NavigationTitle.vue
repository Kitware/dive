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
  <v-toolbar-title class="my-title mx-5">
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
.my-title {
  overflow: unset;

  /* v4 moved v2's title clipping (overflow/ellipsis) onto an inner placeholder. */
  :deep(.v-toolbar-title__placeholder) {
    overflow: unset;
  }
}
</style>
