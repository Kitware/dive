<script lang="ts">
import {
  defineComponent,
  computed,
  PropType,
} from 'vue';
import { clientSettings } from 'dive-common/store/settings';
import { Attribute } from 'vue-media-annotator/use/AttributeTypes';

export default defineComponent({
  name: 'TrackListColumnSettings',

  props: {
    attributes: {
      type: Array as PropType<Attribute[]>,
      default: () => [],
    },
    fps: {
      type: Number,
      default: null,
    },
  },

  setup(props) {
    const columnVisibility = computed(
      () => clientSettings.trackSettings.trackListSettings.columnVisibility,
    );

    const trackAttributes = computed(() => props.attributes.filter((a) => a.belongs === 'track'));
    const detectionAttributes = computed(() => props.attributes.filter((a) => a.belongs === 'detection'));

    // Find orphaned columns (enabled but no longer in dataset)
    const orphanedColumns = computed(() => {
      if (!columnVisibility.value) return [];
      const enabledKeys = columnVisibility.value.attributeColumns;
      const existingKeys = props.attributes.map((a) => a.key);
      return enabledKeys.filter((key) => !existingKeys.includes(key));
    });

    const isAttributeEnabled = (key: string) => columnVisibility.value?.attributeColumns.includes(key) ?? false;

    const toggleAttribute = (key: string) => {
      if (!columnVisibility.value) return;
      const index = columnVisibility.value.attributeColumns.indexOf(key);
      if (index === -1) {
        columnVisibility.value.attributeColumns.push(key);
      } else {
        columnVisibility.value.attributeColumns.splice(index, 1);
      }
    };

    return {
      clientSettings,
      columnVisibility,
      trackAttributes,
      detectionAttributes,
      orphanedColumns,
      isAttributeEnabled,
      toggleAttribute,
    };
  },
});
</script>

<template>
  <v-card
    data-testid="tracklist-column-settings"
    border
    class="pa-2"
    width="280"
    color="blue-grey-darken-3"
  >
    <div class="subheading mb-2">
      Column Visibility
    </div>

    <template v-if="columnVisibility">
      <!-- Core columns -->
      <div class="text-body-small text-grey mb-1">
        Core Columns
      </div>
      <v-checkbox-btn
        v-model="columnVisibility.type"
        density="compact"
        color="primary"
        label="Type"
        class="column-checkbox"
      />
      <v-checkbox-btn
        v-model="columnVisibility.confidence"
        density="compact"
        color="primary"
        label="Confidence"
        class="column-checkbox"
      />

      <!-- Frame columns -->
      <div class="text-body-small text-grey mt-2 mb-1">
        Frame Columns
      </div>
      <v-checkbox-btn
        v-model="columnVisibility.startFrame"
        density="compact"
        color="primary"
        label="Start Frame"
        class="column-checkbox"
      />
      <v-checkbox-btn
        v-model="columnVisibility.endFrame"
        density="compact"
        color="primary"
        label="End Frame"
        class="column-checkbox"
      />

      <div class="text-body-small text-grey mt-2 mb-1">
        Timestamp Columns
      </div>
      <v-checkbox-btn
        v-model="columnVisibility.startTimestamp"
        density="compact"
        color="primary"
        label="Start Timestamp"
        class="column-checkbox"
        :disabled="!fps"
      />
      <v-checkbox-btn
        v-model="columnVisibility.endTimestamp"
        density="compact"
        color="primary"
        label="End Timestamp"
        class="column-checkbox"
        :disabled="!fps"
      />
      <div
        v-if="!fps"
        class="text-body-small text-orange ml-6"
      >
        Timestamps require FPS metadata
      </div>
    </template>

    <!-- Attribute columns -->
    <template v-if="trackAttributes.length > 0">
      <v-divider class="my-2" />
      <div class="text-body-small text-grey mb-1">
        Track Attributes
      </div>
      <v-checkbox-btn
        v-for="attr in trackAttributes"
        :key="attr.key"
        :model-value="isAttributeEnabled(attr.key)"
        density="compact"
        color="primary"
        :label="attr.name"
        class="column-checkbox"
        @update:model-value="toggleAttribute(attr.key)"
      />
    </template>

    <template v-if="detectionAttributes.length > 0">
      <v-divider class="my-2" />
      <div class="text-body-small text-grey mb-1">
        Detection Attributes
      </div>
      <v-checkbox-btn
        v-for="attr in detectionAttributes"
        :key="attr.key"
        :model-value="isAttributeEnabled(attr.key)"
        density="compact"
        color="primary"
        :label="attr.name"
        class="column-checkbox"
        @update:model-value="toggleAttribute(attr.key)"
      />
    </template>

    <template v-if="trackAttributes.length === 0 && detectionAttributes.length === 0">
      <v-divider class="my-2" />
      <div class="text-body-small text-grey">
        No attributes defined in this dataset
      </div>
    </template>

    <!-- Orphaned columns (enabled but no longer in dataset) -->
    <template v-if="orphanedColumns.length > 0">
      <v-divider class="my-2" />
      <div class="text-body-small text-orange mb-1">
        Orphaned Columns
      </div>
      <div class="text-body-small text-grey mb-1" style="font-size: 10px;">
        Previously enabled but not in current dataset
      </div>
      <v-checkbox-btn
        v-for="key in orphanedColumns"
        :key="key"
        :model-value="true"
        density="compact"
        color="primary"
        :label="key.split('_').pop()"
        class="column-checkbox"
        @update:model-value="toggleAttribute(key)"
      />
    </template>

    <div class="text-body-small text-grey mt-2 mb-1">
      Other Columns
    </div>
    <v-checkbox-btn
      v-if="columnVisibility"
      v-model="columnVisibility.notes"
      density="compact"
      color="primary"
      label="Notes"
      class="column-checkbox"
    />
  </v-card>
</template>

<style lang="scss" scoped>
/* v2's dense checkbox rows: a 24px box, 8px before the label */
.column-checkbox {
  --v-selection-control-size: 24px;

  :deep(.v-label) {
    padding-inline-start: 8px;
  }
}
.subheading {
  font-weight: 600;
  font-size: 14px;
}
</style>
