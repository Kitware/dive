<script lang="ts">
import { defineComponent, ref } from 'vue';
import * as d3 from 'd3';
import type { DataTableHeader } from 'vuetify';
import { generateColors } from 'vue-media-annotator/StyleManager';
import { itemsPerPageOptions } from 'dive-common/constants';
import { clientSettings } from 'dive-common/store/settings';
import { getLabels } from '../api';
import { Label } from '../api/annotation.service';

export default defineComponent({
  setup() {
    const summaryList = ref<Array<Label>>();
    /** Expanded rows, by `_id`. */
    const expanded = ref<string[]>([]);
    const tableHeaders: DataTableHeader[] = [
      { title: 'Type', key: '_id' },
      { title: 'Number of Datasets', key: 'datasets.length' },
      { title: 'Number of Tracks', key: 'count' },
      { title: '', key: 'data-table-expand' },
    ];

    const labelColors = generateColors(10);
    const ordinalColorMapper = d3.scaleOrdinal<string>().range(labelColors);

    const color = (label: string) => ordinalColorMapper(label);

    const updateList = async () => {
      const response = await getLabels();

      summaryList.value = response.data;

      summaryList.value.forEach((item: Label) => {
        Object.keys(item.datasets).forEach((key) => {
          // eslint-disable-next-line no-param-reassign
          item.datasets[key].color = color((item.datasets[key].name));
        });
      });
    };
    updateList();

    return {
      expanded,
      summaryList,
      tableHeaders,
      clientSettings,
      itemsPerPageOptions,
    };
  },
});
</script>

<template>
  <v-data-table
    v-model:expanded="expanded"
    v-model:items-per-page="clientSettings.rowsPerPage"
    :headers="tableHeaders"
    :items="summaryList"
    :items-per-page-options="itemsPerPageOptions"
    item-value="_id"
    show-expand
    data-testid="girder-summary-table"
  >
    <template
      #expanded-row="{ columns, item }"
    >
      <tr>
        <td :colspan="columns.length">
          <v-chip
            v-for="dataset in item.datasets"
            :key="`${dataset.id}-${item._id}`"
            class="ma-1 float-left"
            size="small"
            :color="dataset.color"
            variant="flat"
            :style="{ color: '#000000' }"
            :to="{ name: 'viewer', params: { id: dataset.id } }"
          >
            {{
              dataset.name
            }}
          </v-chip>
        </td>
      </tr>
    </template>
  </v-data-table>
</template>
