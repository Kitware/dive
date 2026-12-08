<script lang="ts">
import {
  defineComponent, ref, PropType,
  computed,
} from 'vue';
import type { DataTableHeader } from 'vuetify';
import { DesktopMediaImportResponse } from 'platform/desktop/constants';
import { clone, cloneDeep } from 'lodash';
import ImportDialog from './ImportDialog.vue';

const headers: DataTableHeader[] = [
  {
    title: 'Dataset Name',
    align: 'start',
    sortable: false,
    key: 'name',
  },
  {
    title: 'Path',
    align: 'start',
    sortable: false,
    key: 'path',
  },
  {
    title: 'Dataset Type',
    align: 'start',
    sortable: false,
    key: 'jsonConfig.type',
    width: '150',
  },
  {
    title: 'Config',
    align: 'end',
    sortable: false,
    key: 'config',
  },
];

export default defineComponent({
  name: 'BulkImportDialog',
  components: {
    ImportDialog,
  },
  props: {
    importData: {
      type: Array as PropType<DesktopMediaImportResponse[]>,
      required: true,
    },
  },
  emits: ['abort', 'finalize-import'],
  setup(props, ctx) {
    // Map imports to include generated "id" field, used in rendering.
    const imports = ref(props.importData.map((im) => {
      const cloned = cloneDeep(im);
      cloned.jsonConfig.id = (Math.random() + 1).toString(36).substring(2);

      return cloned;
    }));

    // The dataset import currently being configured
    const currentImport = ref<DesktopMediaImportResponse>();

    // Selected state and selected imports maintain the ordering of `imports`
    const selectedState = ref(imports.value.map(() => true));
    const selectedImports = computed(() => imports.value.filter((_, index) => selectedState.value[index]));
    /** The table's selection holds row keys (`jsonConfig.id`), not the rows. */
    const selectedIds = computed(() => selectedImports.value.map((im) => im.jsonConfig.id));
    function updateSelected(ids: string[]) {
      selectedState.value = imports.value.map((im) => ids.includes(im.jsonConfig.id));
    }

    function stripId(item: DesktopMediaImportResponse) {
      const cloned = cloneDeep(item);
      cloned.jsonConfig.id = '';
      return item;
    }

    function finalizeImport() {
      const finalImports = imports.value.filter((im) => selectedImports.value.includes(im)).map((im) => stripId(im));
      ctx.emit('finalize-import', finalImports);
    }

    function updateImportConfig(oldItem: DesktopMediaImportResponse, newItem: DesktopMediaImportResponse) {
      const itemIndex = imports.value.indexOf(oldItem);

      // Need to modify the imports array ref to contain the new item
      const newArray = clone(imports.value);
      newArray.splice(itemIndex, 1, newItem);
      imports.value = newArray;

      currentImport.value = undefined;
    }

    function formatPath(item: DesktopMediaImportResponse) {
      let path = item.jsonConfig.originalBasePath;

      if (item.jsonConfig.originalVideoFile !== '') {
        path = `${path}/${item.jsonConfig.originalVideoFile}`;
      }

      return path;
    }

    return {
      updateSelected,
      updateImportConfig,
      formatPath,
      imports,
      headers,
      selectedImports,
      selectedIds,
      currentImport,
      finalizeImport,
    };
  },
});
</script>

<template>
  <v-card border class="import-card" style="overflow-x: hidden;" data-testid="dialog-desktop-bulk-import">
    <v-card-title class="text-headline-small pt-4 px-6 pb-2">
      Bulk Import (Selecting {{ selectedImports.length }} of {{ imports.length }})
    </v-card-title>

    <v-dialog :model-value="currentImport !== undefined" width="800">
      <ImportDialog
        v-if="currentImport !== undefined"
        :import-data="currentImport"
        :embedded="true"
        @abort="currentImport = undefined"
        @finalize-import="updateImportConfig(currentImport, $event)"
      />
    </v-dialog>

    <v-data-table
      :model-value="selectedIds"
      :items="imports"
      item-value="jsonConfig.id"
      :headers="headers"
      show-select
      select-strategy="all"
      disable-sort
      data-testid="desktop-bulk-import-table"
      @update:model-value="updateSelected"
    >
      <template #[`item.name`]="{ item }">
        <div class="text-wrap" style="word-break: break-word;">
          {{ item.jsonConfig.name }}
        </div>
      </template>

      <template #[`item.path`]="{ item }">
        <div class="text-wrap" style="word-break: break-word;">
          {{ formatPath(item) }}
        </div>
      </template>

      <template #[`item.config`]="{ item }">
        <v-btn
          icon
          :disabled="!selectedImports.includes(item)"
          @click="currentImport = item"
        >
          <v-icon>
            mdi-cog
          </v-icon>
        </v-btn>
      </template>
    </v-data-table>

    <v-card-text>
      <div class="d-flex flex-row mt-4" data-testid="desktop-bulk-import-actions">
        <v-spacer />
        <v-btn
          variant="outlined"
          class="mr-5"
          @click="$emit('abort')"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          @click="finalizeImport"
        >
          Import Selected
        </v-btn>
      </div>
    </v-card-text>
  </v-card>
</template>

<style lang="scss">
@import 'dive-common/components/styles/KeyValueTable.scss';
</style>
