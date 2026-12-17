<script lang="ts">
import {
  defineComponent, inject, onBeforeUnmount, onMounted, reactive, ref, watch,
} from 'vue';

import type { RestClient } from '@girder/components';

import FilterForm from './FilterForm.vue';
import JobTable from './JobTable.vue';

interface NotificationBus {
  on(event: string, handler: () => void): void;
  off(event: string, handler: () => void): void;
}

export default defineComponent({
  name: 'GirderJobList',
  components: {
    JobTable,
    FilterForm,
  },
  emits: ['job-click'],
  setup() {
    const girderRest = inject<RestClient>('girderRest')!;
    const notificationBus = inject<NotificationBus>('notificationBus')!;

    const jobFilter = reactive({
      status: null as number | null,
      jobType: null as string | null,
    });
    // Vuetify 4 data-table options. Newest first, as Girder's own default.
    const options = reactive({
      itemsPerPage: 10,
      page: 1,
      sortBy: [{ key: 'updated', order: 'desc' }] as { key: string; order?: 'asc' | 'desc' | boolean }[],
    });
    const morePages = ref(true);
    const refresh = ref(0);
    const jobs = ref<Record<string, unknown>[]>([]);
    const typeAndStatusList = ref({ statuses: [] as number[], types: [] as string[] });

    // Only the newest request may write the table: filter changes and bursts of
    // job notifications start overlapping fetches that can resolve out of order.
    let jobsRequest = 0;
    async function loadJobs() {
      jobsRequest += 1;
      const request = jobsRequest;
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      girderRest.user;
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      refresh.value;
      const params: Record<string, unknown> = {
        limit: options.itemsPerPage + 1,
        offset: options.itemsPerPage * (options.page - 1),
      };
      // The Vue 2 list sent `sort` as an array (`sort[0]=updated`), which Girder ignored.
      const [sort] = options.sortBy;
      if (sort) {
        params.sort = sort.key;
        params.sortdir = sort.order === 'asc' ? 1 : -1;
      }
      if (jobFilter.status !== null) {
        params.statuses = JSON.stringify([jobFilter.status]);
      }
      if (jobFilter.jobType !== null) {
        params.types = JSON.stringify([jobFilter.jobType]);
      }
      const resp = await girderRest.get('job', { params });
      if (request !== jobsRequest) {
        return;
      }
      morePages.value = resp.data.length >= (params.limit as number);
      jobs.value = resp.data.slice(0, options.itemsPerPage);
    }

    async function loadTypeAndStatus() {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      girderRest.user;
      const resp = await girderRest.get('job/typeandstatus');
      typeAndStatusList.value = resp.data;
    }

    type SortItem = { key: string; order?: 'asc' | 'desc' | boolean };
    /**
     * v-data-table-server emits update:options on mount and with every change,
     * including keys the list doesn't use (groupBy, search). Copy only what
     * loadJobs reads, and only when it changed, so the options watcher doesn't
     * fetch again for nothing (e.g. right after the onMounted fetch).
     */
    function updateOptions(next: { page: number; itemsPerPage: number; sortBy: SortItem[] }) {
      if (next.page !== options.page) {
        options.page = next.page;
      }
      if (next.itemsPerPage !== options.itemsPerPage) {
        options.itemsPerPage = next.itemsPerPage;
      }
      if (JSON.stringify(next.sortBy) !== JSON.stringify(options.sortBy)) {
        options.sortBy = next.sortBy.map((sort) => ({ ...sort }));
      }
    }

    function refreshJobList() {
      refresh.value += 1;
    }

    watch([jobFilter, options, refresh], () => {
      loadJobs().catch(() => undefined);
    }, { deep: true });

    watch(() => girderRest.user, () => {
      loadJobs().catch(() => undefined);
      loadTypeAndStatus().catch(() => undefined);
    });

    // sync: back to page 1 before the fetch watcher runs, so a filter change
    // fetches once, with the right offset.
    watch(jobFilter, () => {
      options.page = 1;
    }, { deep: true, flush: 'sync' });

    onMounted(() => {
      loadJobs().catch(() => undefined);
      loadTypeAndStatus().catch(() => undefined);
      notificationBus.on('message:job_status', refreshJobList);
      notificationBus.on('message:job_created', refreshJobList);
    });

    onBeforeUnmount(() => {
      notificationBus.off('message:job_status', refreshJobList);
      notificationBus.off('message:job_created', refreshJobList);
    });

    return {
      jobFilter,
      options,
      updateOptions,
      morePages,
      jobs,
      typeAndStatusList,
    };
  },
});
</script>

<template>
  <v-card
    class="girder-job-list"
    color="primary"
  >
    <filter-form
      v-model:job-type="jobFilter.jobType"
      v-model:status="jobFilter.status"
      :status-list="typeAndStatusList.statuses"
      :job-type-list="typeAndStatusList.types"
    />
    <job-table
      :jobs="jobs"
      :options="options"
      :more-pages="morePages"
      @update:options="updateOptions"
      @job-click="(e, job) => $emit('job-click', e, job)"
    >
      <template
        v-if="$slots.jobwidget"
        #jobwidget="props"
      >
        <slot
          v-bind="props"
          name="jobwidget"
        />
      </template>
    </job-table>
  </v-card>
</template>
