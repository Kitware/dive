<script lang="ts">
import {
  computed,
  defineComponent, ref, Ref,
} from 'vue';
import { getRecentUsers } from 'platform/web-girder/api/admin.service';
import type { GirderModel } from '@girder/components/src';
import moment from 'moment';

export default defineComponent({
  name: 'UserRecents',
  setup() {
    const limit = ref(50);
    const offset = ref(0);
    const table: Ref<GirderModel[]> = ref([]);
    const selected: Ref<{Name: string; Description: string}[]> = ref([]);
    const headers: Ref<{text: string; value: string}[]> = ref([
      { text: 'Login', value: 'login' },
      { text: 'First', value: 'first' },
      { text: 'Last', value: 'last' },
      { text: 'Email', value: 'email' },
      { text: 'Created', value: 'created' },
      { text: 'Dir', value: 'dir' },
    ]);
    const getData = async () => {
      table.value = (await getRecentUsers(limit.value, offset.value)).data;
    };
    const data = computed(() => table.value.map(
      (item) => ({
        login: item.login,
        first: item.firstName,
        last: item.lastName,
        email: item.email,
        created: moment(item.created).format('dddd, MMMM D, YYYY @ h:mm a'),
        dir: item._id,
      }),
    ));
    getData();

    return {
      selected,
      table,
      headers,
      data,
    };
  },

});
</script>

<template>
  <v-container>
    <v-card data-testid="girder-admin-users-card">
      <v-card-title> Recent Users </v-card-title>
      <v-card-text>
        <v-data-table
          v-model="selected"
          :headers="headers"
          :items="data"
          item-key="Name"
          :items-per-page="-1"
          hide-default-footer
          data-testid="girder-admin-users-table"
          class="elevation-1"
        >
          <template #item.dir="{ item }">
            <v-tooltip
              location="bottom"
            >
              <template #activator="{ on, attrs }">
                <v-btn
                  v-bind="attrs"
                  size="small"
                  variant="flat"
                  :to="`/user/${item.dir }`"
                  color="info"
                  class="ma-1"
                  v-on="on"
                >
                  <v-icon size="small">
                    mdi-account
                  </v-icon>
                </v-btn>
              </template>
              <span>Launch User Directory</span>
            </v-tooltip>
          </template>
          <template #item.created="{ item }">
            <span> {{ item.created }}</span>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
  </v-container>
</template>
