<script lang="ts">
import { computed, defineComponent } from 'vue';

import { formatJob } from './jobFormatter';
import type { GirderJob } from './status';
import JobProgress from './JobProgress.vue';

export default defineComponent({
  name: 'JobTable',
  components: { JobProgress },
  props: {
    jobs: {
      type: Array,
      required: true,
    },
    options: {
      type: Object,
      required: true,
    },
    morePages: {
      type: Boolean,
      default: true,
    },
  },
  emits: ['update:options', 'job-click'],
  setup(props, { slots, emit }) {
    // Vue 2 GWC emitted job-click for a click anywhere on the row.
    function onRowClick(event: Event, { item }: { item: unknown }) {
      emit('job-click', event, item);
    }

    const headers = [
      { title: 'Job Title', key: 'title' },
      { title: 'Type', key: 'type' },
      { title: 'Last Updated', key: 'updated' },
      { title: 'Status', key: 'status' },
    ];

    const items = computed(() => (props.jobs as GirderJob[]).map((job) => formatJob(job)));

    const pageRange = computed(() => {
      const opts = props.options as { itemsPerPage: number; page: number };
      const first = (opts.itemsPerPage * (opts.page - 1)) + 1;
      const last = (first + props.jobs.length) - 1;
      return { first, last };
    });

    const serverItemsLength = computed(() => {
      let { last } = pageRange.value;
      if (props.morePages) {
        last += 1;
      }
      return last;
    });

    const tableHeaders = computed(() => (
      slots.jobwidget
        ? [...headers, {
          title: '', key: 'jobwidget', sortable: false, align: 'end' as const,
        }]
        : headers
    ));

    return {
      // Vuetify 2's default footer options, without "All" (the list pages on the server).
      itemsPerPageOptions: [5, 10, 15],
      onRowClick,
      items,
      pageRange,
      serverItemsLength,
      tableHeaders,
    };
  },
});
</script>

<template>
  <v-data-table-server
    :headers="tableHeaders"
    :items="items"
    :items-length="serverItemsLength"
    :items-per-page="options.itemsPerPage"
    :page="options.page"
    :sort-by="options.sortBy"
    :items-per-page-options="itemsPerPageOptions"
    page-text="{0}-{1}"
    item-value="_id"
    @update:options="$emit('update:options', $event)"
    @click:row="onRowClick"
  >
    <template #item.title="{ item }">
      <span class="one-line">{{ item.title }}</span>
    </template>
    <template #item.type="{ item }">
      <span class="one-line">{{ item.type }}</span>
    </template>
    <template #item.updated="{ item }">
      <span class="one-line">{{ item.updateString }}</span>
    </template>
    <template #item.status="{ item }">
      <job-progress :formatted-job="item" />
    </template>
    <template
      v-if="$slots.jobwidget"
      #item.jobwidget="slotProps"
    >
      <slot
        name="jobwidget"
        v-bind="slotProps"
      />
    </template>
  </v-data-table-server>
</template>

<style lang="scss" scoped>
.one-line {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
