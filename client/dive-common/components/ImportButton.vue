<script lang="ts">
import type { DatasetType } from 'dive-common/apispec';
import {
  computed, defineComponent, PropType, mergeProps,
} from 'vue';

export const DefaultButtonAttrs = {
  block: true,
  color: 'primary',
  class: ['grow'],
};

export default defineComponent({
  name: 'ImportMultiCamAddType',
  props: {
    name: {
      type: String,
      required: true,
    },
    icon: {
      type: String,
      required: true,
    },
    openType: {
      type: String as PropType<DatasetType | 'zip' | 'bulk'>,
      required: true,
    },
    multiCamImport: { //TODO: Temporarily used to hide the stereo settings from users
      type: Boolean,
      default: false,
    },
    batchMultiCamImport: { // Batch import of collect folders (collect/camera/images)
      type: Boolean,
      default: false,
    },
    largeImageImport: { // Offer tiled GeoTIFF / TIFF alongside the other sources
      type: Boolean,
      default: false,
    },
    bulkImport: { // Single/multi camera choice for bulk folder scans
      type: Boolean,
      default: false,
    },
    stereoBatchImport: { // Batch import of stereo (left/right) datasets
      type: Boolean,
      default: false,
    },
    buttonAttrs: {
      type: Object,
      default: () => DefaultButtonAttrs,
    },
    small: { // Smaller setting for "Add Another ..."
      type: Boolean,
      default: false,
    },
    tooltip: {
      type: String,
      default: '',
    },
  },
  // 'open' carries the type, then true when a whole directory was asked for by name. Desktop
  // ignores the second argument: its image pickers always choose a directory.
  emits: ['open', 'multi-cam', 'multi-cam-batch', 'stereo-batch'],
  setup(props) {
    const menuWidth = computed(() => (props.batchMultiCamImport || props.largeImageImport ? 240 : 180));
    const hasDropdown = computed(() => props.multiCamImport || props.bulkImport);

    return {
      mergeProps,
      hasDropdown,
      menuWidth,
    };
  },
});
</script>

<template>
  <div class="import-button-root">
    <v-menu
      location="bottom end"
      :max-width="menuWidth"
    >
      <template #activator="{ props }">
        <v-tooltip
          v-if="tooltip"
          location="bottom"
          max-width="360"
          open-delay="50"
        >
          <template #activator="{ props: tooltipProps }">
            <v-btn
              :data-testid="'import-btn-' + openType"
              v-bind="mergeProps(buttonAttrs, tooltipProps)"
              :size="small ? 'small' : 'large'"
              class="px-0 import-button"
              @click="$emit('open', openType)"
            >
              <div class="import-button-label">
                {{ name }}
                <v-icon class="ml-2">
                  {{ icon }}
                </v-icon>
              </div>
              <v-icon
                v-if="multiCamImport"
                class="button-dropdown"
                style="height: 44px"
                v-bind="props"
              >
                mdi-chevron-down
              </v-icon>
            </v-btn>
          </template>
          <span>{{ tooltip }}</span>
        </v-tooltip>
        <v-btn
          v-else
          :data-testid="'import-btn-' + openType"
          v-bind="buttonAttrs"
          :size="small ? 'small' : 'large'"
          class="px-0"
          @click="$emit('open', openType)"
        >
          <div class="import-button-label">
            {{ name }}
            <v-icon class="ml-2">
              {{ icon }}
            </v-icon>
          </div>
          <v-icon
            v-if="hasDropdown"
            class="button-dropdown"
            style="height: 44px"
            v-bind="props"
          >
            mdi-chevron-down
          </v-icon>
        </v-btn>
      </template>
      <v-card :data-testid="'import-menu-' + openType" border>
        <v-list
          v-if="bulkImport"
          density="compact"
        >
          <v-list-item
            style="align-items':'center"
            prepend-icon="mdi-folder-multiple"
            @click="$emit('open', openType)"
          >
            <v-list-item-title>Single Camera</v-list-item-title>
          </v-list-item>
          <v-list-item
            v-if="stereoBatchImport"
            style="align-items':'center"
            prepend-icon="mdi-binoculars"
            @click="$emit('stereo-batch')"
          >
            <v-list-item-title>Stereo</v-list-item-title>
          </v-list-item>
          <v-list-item
            style="align-items':'center"
            prepend-icon="mdi-folder-multiple-image"
            @click="$emit('multi-cam-batch')"
          >
            <v-list-item-title>Multi Camera</v-list-item-title>
          </v-list-item>
        </v-list>
        <v-list
          v-else
          density="compact"
        >
          <v-list-item
            v-if="['image-sequence', 'large-image'].includes(openType)"
            style="align-items':'center"
            prepend-icon="mdi-folder-open"
            @click="$emit('open', openType, true)"
          >
            <v-list-item-title>Directory</v-list-item-title>
          </v-list-item>
          <v-list-item
            v-else-if="openType === 'video'"
            style="align-items':'center"
            prepend-icon="mdi-file-video"
            @click="$emit('open', openType)"
          >
            <v-list-item-title>Single File</v-list-item-title>
          </v-list-item>
          <v-list-item
            v-if="['image-sequence', 'large-image'].includes(openType)"
            style="align-items':'center"
            prepend-icon="mdi-view-list-outline"
            @click="$emit('open', 'text')"
          >
            <v-list-item-title>Image List</v-list-item-title>
          </v-list-item>
          <v-tooltip
            v-if="largeImageImport"
            location="right"
            max-width="360"
            open-delay="50"
          >
            <template #activator="{ props: tooltipProps }">
              <v-list-item
                style="align-items':'center"
                v-bind="tooltipProps"
                prepend-icon="mdi-map"
                @click="$emit('open', 'large-image')"
              >
                <v-list-item-title>Tiled GeoTIFF / TIFF</v-list-item-title>
              </v-list-item>
            </template>
            <span>
              Open a high-resolution geospatial image for tiled viewing. Supported formats:
              .tif, .tiff, .geotiff. Files should include internal pyramid overviews
              (COG recommended) for best performance.
            </span>
          </v-tooltip>
          <v-list-item
            style="align-items':'center"
            prepend-icon="mdi-binoculars"
            @click="$emit('multi-cam', { stereo: true, openType })"
          >
            <v-list-item-title>Stereo</v-list-item-title>
          </v-list-item>
          <v-list-item
            style="align-items':'center"
            prepend-icon="mdi-camera-burst"
            @click="$emit('multi-cam', { stereo: false, openType })"
          >
            <v-list-item-title>Multi Camera</v-list-item-title>
          </v-list-item>
          <v-list-item
            v-if="batchMultiCamImport"
            style="align-items':'center"
            prepend-icon="mdi-folder-multiple-image"
            @click="$emit('multi-cam-batch')"
          >
            <v-list-item-title>Multi Camera Batch</v-list-item-title>
          </v-list-item>
        </v-list>
      </v-card>
    </v-menu>
  </div>
</template>

<style scoped lang="scss">
.import-button-root {
  width: 100%;
}

.import-button {
  width: 100%;
}

/* v2 laid the label and caret out with the grid's .col-11/.col-1 classes, which
   Vuetify 4 no longer has. The caret's height is inline: v-icon writes its own
   inline height from the numeric global size. */
.import-button-root :deep(.v-btn__content) {
  flex: 1 0 auto;
}

.import-button-label {
  flex: 0 0 91.6667%;
  max-width: 91.6667%;
  padding: 12px;
}

.button-dropdown {
  flex: 0 0 8.3333%;
  max-width: 8.3333%;
  border-left: 1px solid white;
}
.button-dropdown::after {
  border-radius: 5px !important;
}
</style>
