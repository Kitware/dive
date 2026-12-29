<script lang="ts">
import { computed, defineComponent, ref } from 'vue';
import { useReview } from 'dive-common/use/useReview';
import { SequenceTracks, summarizeSequence, TypeSummary } from 'dive-common/review/statistics';
import ReviewDatasetTimeline from './ReviewDatasetTimeline.vue';

/** Type chips shown per dataset before "more" is pressed. */
const CHIP_LIMIT = 12;

/** Statistics by dataset: each type's track count and MaxN, with a timeline per dataset on request. */
export default defineComponent({
  name: 'ReviewDatasetStatistics',
  components: { ReviewDatasetTimeline },
  emits: ['open-dataset'],
  setup() {
    const review = useReview();
    const view = review.statisticsView;
    const allChips = ref(new Set<string>());
    const typeOptions = computed(() => review.statistics.value.categories.map((row) => row.name));
    const byMaxN = computed(() => view.sortBy[0]?.key === 'maxN');
    const rows = computed(() => review.statistics.value.sequences.map((sequence) => ({
      sequence,
      id: sequence.id,
      name: sequence.name,
      // Undated datasets sort as the oldest.
      captured: sequence.timestamp ?? -Infinity,
      ...summarizeSequence(sequence, view.types),
    })));
    const shown = computed(() => (view.showEmpty ? rows.value : rows.value.filter((row) => row.count > 0)));
    const emptyCount = computed(() => rows.value.filter((row) => row.count === 0).length);

    /** The largest first, by whichever number the table is sorted on. */
    function chips(id: string, types: TypeSummary[]) {
      const ordered = byMaxN.value
        ? [...types].sort((a, b) => b.maxN - a.maxN || b.count - a.count || a.name.localeCompare(b.name))
        : types;
      return allChips.value.has(id) ? ordered : ordered.slice(0, CHIP_LIMIT);
    }
    function showAllChips(id: string) {
      allChips.value = new Set([...allChips.value, id]);
    }
    return {
      review,
      view,
      typeOptions,
      shown,
      emptyCount,
      chips,
      showAllChips,
      CHIP_LIMIT,
      headers: [
        { title: 'Dataset', key: 'name' },
        { title: 'Captured', key: 'captured' },
        { title: 'Tracks', key: 'count' },
        { title: 'Max N', key: 'maxN' },
        { title: 'Types (tracks : Max N)', key: 'types', sortable: false },
        { title: 'Timeline', key: 'data-table-expand', sortable: false },
      ],
      // Shown in UTC because names are read as UTC: a dataset named ..._080000 says 8:00 everywhere.
      dateLabel: ({ timestamp }: SequenceTracks) => (timestamp === undefined
        ? 'Unknown' : new Date(timestamp * 1000).toLocaleString(undefined, { timeZone: 'UTC' })),
    };
  },
});
</script>

<template>
  <div>
    <div class="d-flex align-center flex-wrap my-2">
      <v-autocomplete
        v-model="view.types"
        :items="typeOptions"
        label="Filter by type"
        multiple
        chips
        closable-chips
        clearable
        density="compact"
        hide-details
        class="type-filter"
        data-testid="statistics-type-filter"
      />
      <v-switch
        v-model="view.showEmpty"
        :label="`Show empty datasets (${emptyCount})`"
        density="compact"
        color="primary"
        hide-details
        class="ml-4"
        data-testid="statistics-show-empty"
      />
    </div>
    <v-data-table
      v-model:sort-by="view.sortBy"
      v-model:expanded="view.expanded"
      class="dataset-statistics"
      :headers="headers"
      :items="shown"
      item-value="id"
      :items-per-page="25"
      :items-per-page-options="[10, 25, 50, 100]"
      density="compact"
      no-data-text="No dataset has matching annotations."
    >
      <template #[`item.name`]="{ item }">
        <a
          href="#"
          class="dataset-name"
          title="Open this dataset"
          @click.prevent="$emit('open-dataset', item.id)"
        >{{ item.name }}</a>
        <span v-if="item.sequence.cameraCount > 1" class="text-body-small text-grey ml-1">
          ({{ item.sequence.cameraCount }} cameras)
        </span>
      </template>
      <template #[`item.captured`]="{ item }">
        {{ dateLabel(item.sequence) }}
      </template>
      <template #[`item.types`]="{ item }">
        <v-chip
          v-for="type in chips(item.id, item.types)"
          :key="type.name"
          size="small"
          variant="outlined"
          class="ma-1"
          data-testid="statistics-type-chip"
          :style="{ borderColor: review.colorFor(type.name) }"
          :title="`${type.name}: ${type.count} tracks, at most ${type.maxN} at once. Open at frame ${type.frame}, where Max N is first reached.`"
          @click="$emit('open-dataset', item.id, type.frame)"
        >
          <span class="type-dot" :style="{ background: review.colorFor(type.name) }" />
          {{ type.name }}&nbsp;<b>{{ type.count }} : {{ type.maxN }}</b>
        </v-chip>
        <v-btn
          v-if="chips(item.id, item.types).length < item.types.length"
          size="x-small"
          variant="text"
          @click="showAllChips(item.id)"
        >
          {{ item.types.length - CHIP_LIMIT }} more
        </v-btn>
      </template>
      <template #[`item.data-table-expand`]="{ internalItem, isExpanded, toggleExpand }">
        <v-btn
          size="small"
          variant="text"
          data-testid="statistics-timeline-toggle"
          :append-icon="isExpanded(internalItem) ? 'mdi-chevron-up' : 'mdi-chevron-down'"
          @click="toggleExpand(internalItem)"
        >
          {{ isExpanded(internalItem) ? 'Hide' : 'Show' }}
        </v-btn>
      </template>
      <template #expanded-row="{ columns, item }">
        <tr>
          <td :colspan="columns.length">
            <ReviewDatasetTimeline
              :sequence="item.sequence"
              :types="view.types"
              @open-frame="$emit('open-dataset', item.id, $event)"
            />
          </td>
        </tr>
      </template>
    </v-data-table>
  </div>
</template>

<style scoped>
.type-filter { min-width: 280px; max-width: 640px; }
.dataset-statistics :deep(table) { color: inherit; }
.dataset-statistics :deep(th) { white-space: nowrap; }
.type-dot { width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; }
.dataset-name { color: inherit; overflow-wrap: anywhere; }
</style>
