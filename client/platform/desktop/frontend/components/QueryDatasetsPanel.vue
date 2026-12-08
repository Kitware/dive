<script lang="ts">
import {
  computed, defineComponent, PropType, ref,
} from 'vue';
import type { VideoSearchIndexMethod } from 'dive-common/apispec';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import type { QueryPageState } from 'platform/desktop/frontend/useQueryPage';
import DatasetPicker from 'dive-common/components/DatasetPicker.vue';

const IndexMethodItems: { title: string; value: VideoSearchIndexMethod }[] = [
  { title: 'Around generic detections', value: 'detections' },
  { title: 'Detection and tracking', value: 'tracking' },
  { title: 'Around existing annotations', value: 'existing' },
  { title: 'Whole frames', value: 'frames' },
];

const IndexMethodLabels: Record<VideoSearchIndexMethod, string> = {
  detections: 'Detections',
  tracking: 'Tracking',
  existing: 'Annotations',
  frames: 'Frames',
};

/**
 * Which datasets queries search: pick them from the library with the
 * shared picker, see whether each one is in the search index, and build
 * or drop indexes for several at once.
 */
export default defineComponent({
  name: 'QueryDatasetsPanel',
  components: { DatasetPicker },
  props: {
    page: {
      type: Object as PropType<QueryPageState>,
      required: true,
    },
  },
  emits: ['open-dataset'],
  setup(props, { emit }) {
    const { prompt } = usePrompt();
    const method = ref<VideoSearchIndexMethod>('detections');

    const pendingDatasets = computed(() => props.page.datasets.value.filter((dataset) => dataset.index !== 'indexed'));
    const listedIds = computed(() => props.page.datasets.value.map((d) => d.id));
    // Indexed datasets are listed above; a multicamera dataset is indexed through its first camera.
    const addableDatasets = computed(() => {
      const indexed = props.page.indexMembers.value.map((member) => member.datasetId);
      return props.page.available.value.filter((dataset) => !indexed
        .some((id) => id === dataset.id || id.startsWith(`${dataset.id}/`)));
    });

    function removeMany(ids: string[]) {
      ids.forEach((id) => props.page.removeDataset(id));
    }

    const unindexedIds = computed(() => props.page.datasets.value
      .filter((d) => d.index === 'not-indexed' || d.index === 'error')
      .map((d) => d.id));

    function buildUnindexed() {
      props.page.buildIndex(unindexedIds.value, method.value);
    }

    function buildOne(id: string) {
      props.page.buildIndex([id], method.value);
    }

    async function removeIndex(id: string) {
      const ok = await prompt({
        title: 'Remove From Search Index',
        text: [`Remove ${props.page.indexMembers.value.find((member) => member.datasetId === id)?.name || props.page.datasetName(id)} from the search index?`,
          'The video and annotations will be kept. It can be indexed again later.'],
        confirm: true,
        positiveButton: 'Remove',
        negativeButton: 'Cancel',
      });
      if (ok) await props.page.removeFromIndex(id);
    }

    async function deleteIndex() {
      const ok = await prompt({
        title: 'Delete Entire Search Index',
        text: ['Delete the search index for all listed sequences?', 'Videos and annotations will be kept. Searching will require building the index again.'],
        confirm: true,
        positiveButton: 'Delete index',
        negativeButton: 'Cancel',
      });
      if (ok) await props.page.deleteEntireIndex();
    }

    function indexBadge(state: string) {
      switch (state) {
        case 'indexed': return { icon: 'mdi-check-circle', color: 'success', text: 'Indexed' };
        case 'building': return { icon: 'mdi-progress-wrench', color: 'primary', text: 'Building index…' };
        case 'not-indexed': return { icon: 'mdi-circle-outline', color: 'grey', text: 'Not indexed' };
        case 'error': return { icon: 'mdi-alert-circle', color: 'error', text: 'Error' };
        default: return { icon: 'mdi-progress-clock', color: 'grey', text: 'Checking…' };
      }
    }

    return {
      listedIds,
      addableDatasets,
      pendingDatasets,
      methodLabel: (method?: VideoSearchIndexMethod) => (method ? IndexMethodLabels[method] : ''),
      deleteIndex,
      removeMany,
      method,
      methodItems: IndexMethodItems,
      unindexedIds,
      buildUnindexed,
      buildOne,
      removeIndex,
      indexBadge,
      open: (id: string) => emit('open-dataset', id),
    };
  },
});
</script>

<template>
  <div class="query-datasets">
    <div class="d-flex align-center mb-2">
      <h3 class="text-title-medium">
        Sequences in the search index ({{ page.indexMembers.value.length }})
      </h3>
      <v-spacer />
      <v-btn size="small" variant="outlined" color="error" :disabled="!page.indexMembers.value.length || page.indexActionsDisabled.value" @click="deleteIndex">
        Delete entire index
      </v-btn>
    </div>
    <p class="text-body-small">
      One shared index stores one entry per video or sequence. Rebuilding a sequence replaces its entry.
    </p>
    <v-table v-if="page.indexMembers.value.length" density="compact" class="datasets-table mb-4">
      <thead>
        <tr>
          <th>Video / sequence</th>
          <th>Index type</th>
          <th class="text-right">
            Actions
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="member in page.indexMembers.value" :key="member.streamName">
          <td><a @click="open(member.datasetId)">{{ member.name }}</a></td>
          <td class="text-body-small">
            {{ methodLabel(member.method) }}
          </td>
          <td class="text-right">
            <v-btn size="small" variant="text" color="error" :disabled="page.indexActionsDisabled.value" @click="removeIndex(member.datasetId)">
              Remove from index
            </v-btn>
          </td>
        </tr>
      </tbody>
    </v-table>
    <p v-else class="text-body-small text-grey">
      No successfully generated index entries yet.
    </p>
    <v-divider class="mb-4" />
    <h3 class="text-title-medium mb-2">
      Build index
    </h3>
    <DatasetPicker
      :items="addableDatasets"
      :selected-ids="listedIds"
      hint="Queries search the indexed datasets listed here. Build an index for a dataset before searching it."
      no-data-text="No datasets in the library."
      compact
      class="mb-3"
      @add="page.addDataset"
      @add-many="page.addDatasets"
      @remove="page.removeDataset"
      @remove-many="removeMany"
    />
    <div class="text-title-small mb-1">
      Pending sequences ({{ pendingDatasets.length }})
    </div>
    <div
      v-if="pendingDatasets.length === 0"
      class="text-body-small text-grey py-2"
    >
      None yet. Add datasets from the list above, or select them in the library and choose Index.
    </div>
    <template v-else>
      <div class="d-flex align-center flex-wrap mb-2 build-row">
        <v-select
          v-model="method"
          :items="methodItems"
          label="Index type"
          density="compact"
          variant="outlined"
          hide-details
          class="method-select mr-2"
        />
        <v-btn
          size="small"
          variant="flat"
          color="primary"
          :disabled="unindexedIds.length === 0 || page.installed.value === false || page.changingIndex.value"
          @click="buildUnindexed"
        >
          <v-icon
            size="small"
            start
          >
            mdi-database-plus
          </v-icon>
          Build index for {{ unindexedIds.length }} not indexed
        </v-btn>
        <span
          v-if="page.installed.value === false"
          class="text-body-small text-error ml-3"
        >
          Video search tools were not found in the VIAME install.
        </span>
      </div>
      <v-table
        density="compact"
        class="datasets-table"
      >
        <thead>
          <tr>
            <th>Dataset</th>
            <th>Type</th>
            <th>Search index</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="dataset in pendingDatasets"
            :key="dataset.id"
          >
            <td class="name-cell">
              <a @click="open(dataset.id)">{{ dataset.name }}</a>
            </td>
            <td class="text-body-small">
              {{ dataset.type || '' }}
            </td>
            <td>
              <span class="d-inline-flex align-center">
                <v-icon
                  size="small"
                  :color="indexBadge(dataset.index).color"
                  class="mr-1"
                >
                  {{ indexBadge(dataset.index).icon }}
                </v-icon>
                <span
                  class="text-body-small"
                  :class="dataset.index === 'error' ? 'text-error' : 'text-grey'"
                  :title="dataset.index === 'not-indexed' ? dataset.error : undefined"
                >{{ dataset.index === 'error' && dataset.error ? dataset.error : indexBadge(dataset.index).text }}</span>
              </span>
            </td>
            <td class="text-right actions-cell">
              <v-btn
                v-if="dataset.index === 'not-indexed' || dataset.index === 'error'"
                icon
                size="x-small"
                title="Build the search index for this dataset"
                :disabled="page.installed.value === false || page.changingIndex.value"
                @click="buildOne(dataset.id)"
              >
                <v-icon size="small">
                  mdi-database-plus
                </v-icon>
              </v-btn>
              <v-btn
                icon
                size="x-small"
                title="Re-check index status"
                :disabled="dataset.index === 'building'"
                @click="page.refreshIndexStatus(dataset.id)"
              >
                <v-icon size="small">
                  mdi-refresh
                </v-icon>
              </v-btn>
              <v-btn
                icon
                size="x-small"
                title="Remove from this list"
                @click="page.removeDataset(dataset.id)"
              >
                <v-icon size="small">
                  mdi-close
                </v-icon>
              </v-btn>
            </td>
          </tr>
        </tbody>
      </v-table>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.query-datasets {
  padding-top: 12px;
}

.build-row {
  gap: 4px;
}

.method-select {
  max-width: 260px;
}

.name-cell {
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.actions-cell {
  white-space: nowrap;
}

.datasets-table :deep(td) {
  padding: 4px 8px !important;
}

// Line the table text up with the section titles and captions.
.datasets-table :deep(th:first-child),
.datasets-table :deep(td:first-child),
.query-datasets :deep(.picker-table th:first-child),
.query-datasets :deep(.picker-table td:first-child) {
  padding-left: 0 !important;
}
</style>
