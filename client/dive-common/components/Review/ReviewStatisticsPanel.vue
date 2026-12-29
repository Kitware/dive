<script lang="ts">
import { computed, defineComponent, ref } from 'vue';
import { useReview } from 'dive-common/use/useReview';
import ReviewDatasetStatistics from './ReviewDatasetStatistics.vue';

export default defineComponent({
  name: 'ReviewStatisticsPanel',
  components: { ReviewDatasetStatistics },
  emits: ['open-dataset'],
  setup() {
    const review = useReview();
    const view = review.statisticsView;
    const search = ref('');
    const { statistics } = review;
    const incomplete = computed(() => review.datasets.value.filter((dataset) => dataset.status !== 'ready').length);
    const headers = computed(() => (view.table === 'categories'
      ? [{ title: 'Category', key: 'name' }, { title: 'Tracks', key: 'count' }]
      : [{ title: 'Attribute', key: 'name' }, { title: 'Value', key: 'value' },
        { title: 'Scope', key: 'scope' }, { title: 'Occurrences', key: 'count' }]));

    /** Jump from a category to the datasets that have it. */
    function showDatasetsWith(type: string) {
      view.types = [type];
      view.table = 'datasets';
    }
    return {
      review,
      view,
      statistics,
      incomplete,
      search,
      headers,
      showDatasetsWith,
    };
  },
});
</script>

<template>
  <div class="review-statistics">
    <v-progress-linear v-if="review.loading.value" indeterminate aria-label="Loading statistics" />
    <v-alert v-if="incomplete" density="compact" variant="tonal" type="info">
      Statistics include loaded sequences only. {{ incomplete }} selected sequences are loading,
      queued, or failed. See Datasets for details and retry failed loads there.
    </v-alert>
    <p v-if="!review.datasets.value.length">
      Select sequences on the Datasets page to see their statistics.
    </p>
    <template v-else>
      <h3>{{ statistics.trackCount }} camera tracks across {{ statistics.sequences.length }} sequences</h3>
      <div class="d-flex align-center flex-wrap my-2">
        <v-btn-toggle v-model="view.table" mandatory density="compact" data-testid="statistics-table-toggle">
          <v-btn size="small" value="categories">
            Categories
          </v-btn>
          <v-btn size="small" value="attributes">
            Attributes
          </v-btn>
          <v-btn size="small" value="datasets">
            By dataset
          </v-btn>
        </v-btn-toggle>
        <v-text-field
          v-if="view.table !== 'datasets'"
          v-model="search"
          label="Filter counts"
          clearable
          density="compact"
          hide-details
          class="ml-4"
        />
      </div>
      <p class="text-body-small">
        <template v-if="view.table === 'datasets'">
          Max N is the most tracks visible in one frame. Click a type to open the dataset at the
          frame where it is first reached. A track ID shared by several cameras counts once.
        </template>
        <template v-else>
          Uses each sequence's saved category thresholds, independently of the Results filters.
          A track counts once for each qualifying category. Attributes count occurrences on qualifying
          tracks or detections; false and zero are included. Stereo cameras are counted separately.
        </template>
      </p>
      <ReviewDatasetStatistics
        v-if="view.table === 'datasets'"
        @open-dataset="(id, frame) => $emit('open-dataset', id, frame)"
      />
      <v-data-table
        v-else
        :key="view.table"
        class="statistics-counts"
        :headers="headers"
        :items="view.table === 'categories' ? statistics.categories : statistics.attributes"
        :search="search || ''"
        item-value="key"
        :items-per-page="10"
        :items-per-page-options="[10, 25, 50]"
        :sort-by="[{ key: 'count', order: 'desc' }]"
        density="compact"
        no-data-text="No annotations meet the saved thresholds."
      >
        <template v-if="view.table === 'categories'" #[`item.name`]="{ item }">
          <a
            href="#"
            class="category-name"
            title="Show the datasets with this type"
            data-testid="statistics-category"
            @click.prevent="showDatasetsWith(item.name)"
          >{{ item.name }}</a>
        </template>
      </v-data-table>
    </template>
  </div>
</template>

<style scoped>
.review-statistics { height: 100%; min-height: 0; overflow: auto; padding: 8px; }
.statistics-counts :deep(table) { color: inherit; }
.category-name { color: inherit; }
</style>
