<script lang="ts">
import { computed, defineComponent, ref } from 'vue';
import { useApi } from 'dive-common/apispec';
import { useReview } from 'dive-common/use/useReview';
import DatasetPicker from 'dive-common/components/DatasetPicker.vue';

/**
 * Which datasets the review grid draws from: pick them from the library
 * listing (or the platform's dataset browser on the web), see each one's
 * load state, reload or drop it.
 */
export default defineComponent({
  name: 'ReviewDatasetsPanel',
  components: { DatasetPicker },
  emits: ['open-dataset'],
  setup() {
    const api = useApi();
    const review = useReview();
    const picking = ref(false);
    const pickDataset = api.pickReviewDataset ?? api.pickScoringDataset;
    const usePicker = computed(() => typeof pickDataset === 'function');

    const selectedIds = computed(() => review.datasets.value.map((d) => d.id));

    /** Picked datasets queue up; they load when the Results view opens. */
    async function add(id: string) {
      const summary = review.available.value.find((d) => d.id === id);
      await review.addDataset(id, summary, { defer: true });
    }

    async function addMany(ids: string[]) {
      await Promise.all(ids.map((id) => add(id)));
    }

    function removeMany(ids: string[]) {
      ids.forEach((id) => review.removeDataset(id));
    }

    async function openPicker() {
      if (!pickDataset || picking.value) return;
      picking.value = true;
      try {
        const picked = await pickDataset(selectedIds.value);
        if (picked) await review.addDataset(picked.id, picked, { defer: true });
      } finally {
        picking.value = false;
      }
    }

    function statusIcon(status: string) {
      if (status === 'ready') return { icon: 'mdi-check-circle', color: 'success' };
      if (status === 'error') return { icon: 'mdi-alert-circle', color: 'error' };
      if (status === 'queued') return { icon: 'mdi-clock-outline', color: 'grey' };
      return { icon: 'mdi-progress-clock', color: 'grey' };
    }

    function statusText(status: string) {
      if (status === 'ready') return 'Ready';
      if (status === 'queued') return 'Loads when Results or Statistics opens';
      return 'Loading…';
    }

    return {
      review,
      statusText,
      selectedIds,
      add,
      addMany,
      removeMany,
      usePicker,
      picking,
      openPicker,
      statusIcon,
    };
  },
});
</script>

<template>
  <div data-testid="review-datasets-panel" class="review-datasets">
    <DatasetPicker
      :items="review.available.value"
      :selected-ids="selectedIds"
      :picker-label="usePicker ? 'Browse…' : ''"
      :picking="picking"
      hint="Every dataset here contributes its annotations to the grid. Multicamera sequences appear once and include all cameras in shared review cells."
      no-data-text="No datasets in the library."
      compact
      class="mb-3"
      @add="add"
      @add-many="addMany"
      @remove="review.removeDataset"
      @remove-many="removeMany"
      @pick="openPicker"
    />
    <div class="text-title-small mb-1">
      Selected datasets ({{ review.datasets.value.length }})
    </div>
    <div
      v-if="review.datasets.value.length === 0"
      class="text-body-small text-grey py-2"
    >
      None yet. Add datasets from the list above, or select them in the library and choose Review.
    </div>
    <v-table
      v-else
      density="compact"
      class="datasets-table"
    >
      <thead>
        <tr>
          <th>Dataset</th>
          <th>Type</th>
          <th class="text-right">
            Tracks
          </th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="dataset in review.datasets.value"
          :key="dataset.id"
        >
          <td class="name-cell">
            <a @click="$emit('open-dataset', dataset.id)">{{ dataset.name }}</a>
          </td>
          <td class="text-body-small">
            {{ dataset.type || '' }}
          </td>
          <td class="text-right">
            {{ dataset.status === 'ready' ? dataset.trackCount : '' }}
          </td>
          <td>
            <span class="d-inline-flex align-center">
              <v-icon
                size="small"
                :color="statusIcon(dataset.status).color"
                class="mr-1"
              >
                {{ statusIcon(dataset.status).icon }}
              </v-icon>
              <span
                v-if="dataset.status === 'error'"
                class="text-body-small text-error"
              >{{ dataset.error }}</span>
              <span
                v-else-if="dataset.status === 'ready' && !dataset.croppable"
                class="text-body-small text-warning"
              >Loaded; media cannot be cropped into chips</span>
              <span
                v-else
                class="text-body-small text-grey"
              >{{ statusText(dataset.status) }}</span>
            </span>
          </td>
          <td class="text-right actions-cell">
            <v-btn
              icon
              size="x-small"
              title="Reload annotations"
              :disabled="dataset.status === 'loading'"
              @click="review.reloadDataset(dataset.id)"
            >
              <v-icon size="small">
                mdi-refresh
              </v-icon>
            </v-btn>
            <v-btn
              icon
              size="x-small"
              title="Remove from review"
              @click="review.removeDataset(dataset.id)"
            >
              <v-icon size="small">
                mdi-close
              </v-icon>
            </v-btn>
          </td>
        </tr>
      </tbody>
    </v-table>
  </div>
</template>

<style lang="scss" scoped>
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
</style>
