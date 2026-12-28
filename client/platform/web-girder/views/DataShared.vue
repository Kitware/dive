<script lang="ts">
import {
  defineComponent, ref, reactive, watch, toRefs,
} from 'vue';
import type { DataTableHeader } from 'vuetify';
import { type GirderModel, formatSize } from '@girder/components';
import { clientSettings } from 'dive-common/store/settings';
import { itemsPerPageOptions } from 'dive-common/constants';
import {
  getMultiCamIcon,
  getMultiCamSubType,
  getMultiCamTooltip,
} from 'dive-common/multicamDisplay';
import TrainingSplitChip from 'dive-common/components/TrainingSplitChip.vue';
import { getSharedWithMeFolders } from '../api';
import { clampPage } from '../browserPages';
import { useLocation } from '../store/useLocation';

// Outside the component, so returning to the list shows the same page in the same order.
const tableOptions = reactive({
  page: 1,
  sortBy: [{ key: 'created', order: 'desc' as 'asc' | 'desc' }],
});

export default defineComponent({
  name: 'DataShared',
  components: { TrainingSplitChip },
  setup() {
    const total = ref();
    const dataList = ref([] as GirderModel[]);
    const {
      location, selected, locationIsViameFolder,
    } = useLocation();

    const headers: DataTableHeader[] = [
      { title: 'File Name', key: 'name' },
      { title: 'Type', key: 'type' },
      { title: 'File Size', key: 'formattedSize' },
      { title: 'Shared By', key: 'ownerLogin' },
    ];

    const updateOptions = async () => {
      const { sortBy, page } = tableOptions;
      const limit = clientSettings.rowsPerPage;
      const offset = (page - 1) * clientSettings.rowsPerPage;
      const sort = sortBy[0]?.key || 'created';
      const sortDir = sortBy[0]?.order === 'asc' ? 1 : -1;
      const response = await getSharedWithMeFolders(limit, offset, sort, sortDir);
      dataList.value = response.data;
      total.value = Number.parseInt(response.headers['girder-total-count'], 10);
      const lastPage = clampPage(page, limit, total.value || 0);
      if (lastPage !== page) {
        // The list has shrunk since; changing the page loads it again.
        tableOptions.page = lastPage;
        return;
      }
      dataList.value.forEach((element) => {
        // eslint-disable-next-line no-param-reassign
        element.formattedSize = formatSize(element.size);
        // eslint-disable-next-line no-param-reassign
        element.type = isAnnotationFolder(element) ? 'Dataset' : 'Folder';
      });
    };

    function isAnnotationFolder(item: GirderModel) {
      return item._modelType === 'folder' && item.meta.annotate;
    }

    function multiCamSubType(item: GirderModel) {
      return getMultiCamSubType(item.meta);
    }

    function multiCamIcon(item: GirderModel) {
      const subType = multiCamSubType(item);
      return subType ? getMultiCamIcon(subType) : '';
    }

    function multiCamTooltip(item: GirderModel) {
      const subType = multiCamSubType(item);
      return subType ? getMultiCamTooltip(subType) : '';
    }

    watch(tableOptions, updateOptions, {
      deep: true,
    });
    watch(() => clientSettings.rowsPerPage, updateOptions);

    updateOptions();
    return {
      isAnnotationFolder,
      multiCamSubType,
      multiCamIcon,
      multiCamTooltip,
      dataList,
      updateOptions,
      total,
      location,
      selected,
      locationIsViameFolder,
      clientSettings,
      itemsPerPageOptions,
      ...toRefs(tableOptions),
      headers,
    };
  },
});

</script>

<template>
  <v-data-table-server
    v-model="selected"
    v-model:page="page"
    v-model:items-per-page="clientSettings.rowsPerPage"
    v-model:sort-by="sortBy"
    :headers="headers"
    :items-length="total || 0"
    :items="dataList"
    :items-per-page-options="itemsPerPageOptions"
    item-value="_id"
    return-object
    show-select
    data-testid="girder-shared-table"
  >
    <template #[`item.name`]="{ item, index }">
      <div
        class="filename"
        :data-testid="'girder-shared-row-' + index"
        @click="$router.push({ name: 'home', params: { routeType: 'folder', routeId: item._id } })"
      >
        <v-tooltip
          v-if="multiCamSubType(item)"
          location="bottom"
        >
          <template #activator="{ props }">
            <v-icon
              size="small"
              class="mr-1"
              v-bind="props"
            >
              {{ multiCamIcon(item) }}
            </v-icon>
          </template>
          <span>{{ multiCamTooltip(item) }}</span>
        </v-tooltip>
        <v-icon class="mr-1">
          mdi-folder{{ item.public ? '' : '-key' }}
        </v-icon>
        {{ item.name }}
      </div>
      <TrainingSplitChip
        v-if="item.meta && item.meta.trainingSplit"
        :split="item.meta.trainingSplit"
        x-small
        class="ml-2"
      />
    </template>
    <template #[`item.type`]="{ item }">
      {{ item.type }}
      <v-btn
        v-if="isAnnotationFolder(item)"
        class="ml-2"
        size="x-small"
        color="primary"
        variant="flat"
        :to="{ name: 'viewer', params: { id: item._id } }"
        @click.stop
      >
        Launch Annotator
      </v-btn>
    </template>
    <template #no-data>
      <span class="pr-4">No datasets have been shared with you yet.</span>
      <a href="https://kitware.github.io/dive/Web-Version/#sharing-data-with-teams">Learn more about sharing</a>
    </template>
  </v-data-table-server>
</template>

<style lang="scss" scoped>
.filename {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
  opacity: 0.8;

  &:hover {
    opacity: 1;
  }
}
</style>
