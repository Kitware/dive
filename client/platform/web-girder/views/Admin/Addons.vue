<script lang="ts">
import {
  computed,
  defineComponent, ref, Ref,
} from 'vue';
import type { DataTableHeader } from 'vuetify';
import { AddOns, getAddons, postAddons } from 'platform/web-girder/api/configuration.service';

export default defineComponent({
  name: 'AddOns',
  emits: ['addon-job-run'],
  setup(props, { emit }) {
    const table: Ref<AddOns> = ref([]);
    const forceDownload = ref(false);
    const selected: Ref<{Name: string; Description: string; Installed: boolean; UpdateAvailable: boolean}[]> = ref([]);
    const headers: Ref<DataTableHeader[]> = ref([
      { title: 'Name', key: 'Name' },
      { title: 'Description', key: 'Description' },
      { title: 'Installed', key: 'Installed' },
    ]);
    // First we get the Addons from the /dive_configuration/addons endpoint
    const getData = async () => {
      table.value = (await getAddons()).data;
    };
    const data = computed(() => table.value.map(
      (item) => ({
        Name: item[0], Description: item[2], Installed: item[3], UpdateAvailable: item[4],
      }),
    ));
    getData();

    const downloadAddons = async () => {
      // Lets create a list of URLS to download to add
      const downloadArray = selected.value.map((item) => {
        const found = table.value.find((tabItem) => tabItem[0] === item.Name);
        if (found !== undefined) {
          return found[1];
        }
        return null;
      });
      const list = downloadArray.filter((item) => item !== null) as string[];
      if (list.length) {
        postAddons(list, forceDownload.value);
        emit('addon-job-run');
      }
    };
    return {
      selected,
      table,
      headers,
      data,
      forceDownload,
      downloadAddons,
    };
  },

});
</script>

<template>
  <v-container>
    <v-card data-testid="girder-admin-addons-card">
      <v-card-title> AddOns </v-card-title>
      <v-card-text>
        <p>
          Below is a list of the available configuration addons for working with VIAME.
          Select the addons you want to download and install. Addons that are already up to date
          are not downloaded again unless you use the 'Force Download' switch.
        </p>
        <p>
          Only the selected addons are enabled after the job runs, so when updating one,
          also select the others you want to keep.
        </p>
        <v-data-table
          v-model="selected"
          :headers="headers"
          :items="data"
          item-value="Name"
          return-object
          :items-per-page="-1"
          hide-default-footer
          data-testid="girder-admin-addons-table"
          show-select
          class="elevation-1"
        >
          <template #[`item.Installed`]="{ item }">
            <v-chip
              v-if="item.UpdateAvailable"
              size="small"
              color="warning"
            >
              Update available
            </v-chip>
            <v-icon
              v-else
              size="large"
              :color="item.Installed ? 'success' : 'error'"
            >
              {{ item.Installed ? 'mdi-check' : 'mdi-cancel' }}
            </v-icon>
          </template>
        </v-data-table>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-switch
          v-model="forceDownload"
          label="Force Download"
        />
        <v-btn
          color="success"
          class="ml-2"
          :disabled="!selected.length"
          data-testid="girder-admin-addons-download-btn"
          @click="downloadAddons"
        >
          Add Selected
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-container>
</template>
