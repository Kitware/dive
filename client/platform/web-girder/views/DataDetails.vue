<template>
  <v-card
    class="data-details"
    data-testid="girder-data-details"
  >
    <v-toolbar
      flat
      density="compact"
      color="primary"
      data-testid="girder-data-details-toolbar"
    >
      <v-toolbar-title class="text-title-medium">
        <v-icon class="pr-2 mdi-18px">
          {{ icon }}
        </v-icon>{{ title }}
      </v-toolbar-title>
    </v-toolbar>
    <girder-detail-list
      :rows="info"
      title="Info"
      data-testid="girder-data-details-info"
    />
    <slot name="actions" />
  </v-card>
</template>

<script>
import { defineComponent } from 'vue';
import {
  GirderDetailList,
  formatDate,
  formatSize,
  formatUsername,
} from '@girder/components';
import dataDetailsIcon from './dataDetailsIcon';

/**
 * @type {Array<{
 *  value: String,
 *  name: String,
 *  transform: Function
 * }>}
 */
export const DefaultInfoKeys = [
  {
    value: 'size',
    name: 'Contents: ',
    transform: formatSize,
  },
  {
    value: 'created',
    name: 'Created on ',
    transform: formatDate,
  },
  {
    value: 'public',
    name: 'Public: ',
  },
  {
    meta: true,
    value: 'fps',
    name: 'FPS: ',
  },
  {
    meta: true,
    value: 'type',
    name: 'Type: ',
  },
  {
    meta: true,
    value: 'published',
    name: 'Published: ',
  },
  {
    meta: true,
    value: 'trainingSplit',
    name: 'Training split: ',
  },
];

export default defineComponent({
  components: {
    GirderDetailList,
  },
  inject: ['girderRest'],
  props: {
    value: {
      required: true,
      type: Array,
    },
    infoKeys: {
      type: Array,
      default: () => DefaultInfoKeys,
    },
  },
  data() {
    return {
      showUpsert: false,
      details: null,
    };
  },
  computed: {
    title() {
      if (this.details) {
        return this.details.name || formatUsername(this.details);
      }
      if (this.datum) {
        if (this.datum._modelType) {
          return this.datum._modelType;
        }
        if (this.datum.type) {
          return this.datum.type;
        }
      }
      return `${this.value.length} Selection(s)`;
    },
    datum() {
      return this.value.length === 1 ? this.value[0] : undefined;
    },
    icon() {
      return dataDetailsIcon(this.datum);
    },
    info() {
      if (this.details) {
        /* If this is a single datum */
        return this.infoKeys
          .map((k) => {
            let val = k.meta
              ? this.details.meta?.[k.value]
              : this.details[k.value];
            if (!val) {
              return null;
            }
            if (k.transform) {
              val = k.transform(val);
            }
            return `${k.name}${val}`;
          })
          .filter((v) => v);
      } if (this.value.length > 1) {
        /* If this is a multi-selection */
        const reducer = (acc, curr) => {
          acc[curr._modelType] += 1;
          acc.size += curr.size;
          return acc;
        };
        const typeCounts = this.value.reduce(reducer, {
          item: 0,
          folder: 0,
          size: 0,
        });
        const countMessages = ['item', 'folder']
          .filter((k) => typeCounts[k] > 0)
          .map((k) => `${typeCounts[k]} ${k}(s) selected`);
        const sizeMessage = `Total size: ${formatSize(typeCounts.size)}`;
        return [...countMessages, sizeMessage];
      }
      return [];
    },
  },
  watch: {
    // Was a vue-async-computed property (Vue 2 GWC installed the plugin).
    datum: {
      async handler(datum) {
        const details = await this.fetchDetails(datum);
        // Drop a response for a selection that has since changed.
        if (datum === this.datum) {
          this.details = details;
        }
      },
      immediate: true,
    },
  },
  methods: {
    async fetchDetails(datum) {
      if (datum && datum.created) {
        return datum;
      } if (datum && datum._id && datum._modelType) {
        const { data } = await this.girderRest.get(`${datum._modelType}/${datum._id}`);
        return data;
      }
      return null;
    },
  },
});
</script>

<style lang="scss" scoped>
/*
 * GirderDetailList in Vuetify 2's dense look (GWC's Vue 3 build passes the
 * v2-only `dense` prop): a 40px dimmed "Info" heading and 40px rows of 14px text.
 */
.data-details :deep(.v-list) {
  > div:first-child {
    display: flex;
    align-items: center;
    height: 40px;
    color: rgba(var(--v-theme-on-surface), 0.7);
  }

  .v-list-item {
    min-height: 40px;
    padding-inline: 0;
  }

  .v-list-item-title {
    font-size: 0.875rem;
  }
}
</style>
