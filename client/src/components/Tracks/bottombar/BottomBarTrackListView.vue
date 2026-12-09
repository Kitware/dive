<script lang="ts">
import {
  defineComponent, computed, mergeProps, type ComponentPublicInstance, type PropType,
} from 'vue';
import { clientSettings } from 'dive-common/store/settings';
import TrackItem from '../TrackItem.vue';
import DeleteAllScopeDialog from '../../DeleteAllScopeDialog.vue';
import TrackSettingsDialog from '../TrackSettingsDialog.vue';
import { useReadOnlyMode, useTrackFilters, useTrackStyleManager } from '../../../provides';

export default defineComponent({
  name: 'BottomBarTrackListView',
  components: { TrackItem, DeleteAllScopeDialog, TrackSettingsDialog },
  props: {
    data: { type: Object, required: true },
    filteredTracks: { type: Array, required: true },
    newTrackMode: { type: String, required: true },
    newTrackType: { type: String, required: true },
    trackAdd: { type: Function, required: true },
    multiDelete: { type: Function, required: true },
    confirmDeleteAll: { type: Function, required: true },
    virtualListItems: { type: Array, required: true },
    getItemProps: { type: Function, required: true },
    lockTypes: { type: Boolean, required: true },
    disabled: { type: Boolean, required: true },
    fps: { type: Number, default: null },
    setVirtualListRef: {
      type: Function as PropType<(instance: Element | ComponentPublicInstance | null) => void>,
      required: true,
    },
    mouseTrap: { type: Array, required: true },
    virtualHeight: { type: Number, required: true },
    sortKey: { type: String, required: true },
    handleSort: { type: Function, required: true },
    sortIcon: { type: Function, required: true },
  },
  emits: ['track-seek'],
  setup(props) {
    const readOnlyMode = useReadOnlyMode();
    const { allTypes } = useTrackFilters();
    const { typeStyling } = useTrackStyleManager();
    const columnVisibility = computed(
      () => clientSettings.trackSettings.trackListSettings.columnVisibility,
    );
    const newTrackColor = computed(() => {
      if (props.newTrackType !== 'unknown') {
        return typeStyling.value.color(props.newTrackType);
      }
      return '';
    });
    const trackAttributeColumns = computed(
      () => (columnVisibility.value?.attributeColumns || []).filter((key: string) => key.startsWith('track_')),
    );
    return {
      mergeProps,
      readOnlyMode,
      allTypes,
      columnVisibility,
      newTrackColor,
      trackAttributeColumns,
    };
  },
});
</script>

<template>
  <div data-testid="tracklist" class="d-flex flex-column">
    <div data-testid="tracklist-header" class="compact-header d-flex flex-column px-2 py-1">
      <div data-testid="tracklist-toolbar" class="d-flex align-center">
        <span class="compact-header-text">Tracks ({{ filteredTracks.length }})</span>
        <v-spacer />
        <v-menu
          v-model="data.columnSettingsActive"
          :close-on-content-click="false"
        >
          <template #activator="{ props: menuProps }">
            <v-tooltip
              open-delay="100"
              location="bottom"
            >
              <template #activator="{ props: tooltipProps }">
                <v-btn
                  data-testid="tracklist-column-settings-btn"
                  icon
                  size="small"
                  class="mr-2"
                  v-bind="mergeProps(menuProps, tooltipProps)"
                >
                  <v-icon
                    size="small"
                    :color="data.columnSettingsActive ? 'accent' : 'default'"
                  >
                    mdi-view-column
                  </v-icon>
                </v-btn>
              </template>
              <span>Column visibility</span>
            </v-tooltip>
          </template>
          <slot
            v-if="data.columnSettingsActive"
            name="column-settings"
          />
        </v-menu>
        <TrackSettingsDialog v-model="data.settingsActive">
          <slot name="settings" />
        </TrackSettingsDialog>
        <v-tooltip open-delay="100" location="bottom">
          <template #activator="{ props }">
            <v-btn
              data-testid="tracklist-delete-btn"
              :disabled="filteredTracks.length === 0 || readOnlyMode"
              icon
              variant="text"
              size="small"
              class="mr-2"
              v-bind="props"
              @click="multiDelete()"
            >
              <v-icon size="small" color="error">
                mdi-delete
              </v-icon>
            </v-btn>
          </template>
          <span>Delete visible items</span>
        </v-tooltip>
        <slot name="header-trailing" />
        <v-tooltip
          open-delay="200"
          location="bottom"
          max-width="200"
        >
          <template #activator="{ props }">
            <v-btn
              data-testid="tracklist-add-btn"
              :disabled="readOnlyMode"
              variant="outlined"
              size="x-small"
              :color="newTrackColor"
              v-bind="props"
              @click="trackAdd()"
            >
              <v-icon size="x-small">
                mdi-plus
              </v-icon>
            </v-btn>
          </template>
          <span>Add {{ newTrackMode }} ({{ newTrackType }})</span>
        </v-tooltip>
      </div>
      <div data-testid="tracklist-column-headers" class="compact-column-headers d-flex align-center px-1 mt-1">
        <span class="col-spacer" />
        <span
          class="col-header col-id sortable"
          :class="{ active: sortKey === 'id' }"
          data-testid="tracklist-column-header-id"
          @click="handleSort('id')"
        >
          ID
          <v-icon
            v-if="sortIcon('id')"
            size="x-small"
          >{{ sortIcon('id') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.type !== false"
          class="col-header col-type sortable"
          :class="{ active: sortKey === 'type' }"
          data-testid="tracklist-column-header-type"
          @click="handleSort('type')"
        >
          Type
          <v-icon
            v-if="sortIcon('type')"
            size="x-small"
          >{{ sortIcon('type') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.confidence !== false"
          class="col-header col-conf sortable"
          :class="{ active: sortKey === 'confidence' }"
          data-testid="tracklist-column-header-conf"
          @click="handleSort('confidence')"
        >
          Conf
          <v-icon
            v-if="sortIcon('confidence')"
            size="x-small"
          >{{ sortIcon('confidence') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.startFrame"
          class="col-header col-start sortable"
          :class="{ active: sortKey === 'start' }"
          data-testid="tracklist-column-header-start"
          @click="handleSort('start')"
        >
          Start
          <v-icon
            v-if="sortIcon('start')"
            size="x-small"
          >{{ sortIcon('start') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.endFrame"
          class="col-header col-end sortable"
          :class="{ active: sortKey === 'end' }"
          data-testid="tracklist-column-header-end"
          @click="handleSort('end')"
        >
          End
          <v-icon
            v-if="sortIcon('end')"
            size="x-small"
          >{{ sortIcon('end') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.startTimestamp"
          class="col-header col-timestamp sortable"
          :class="{ active: sortKey === 'startTime' }"
          data-testid="tracklist-column-header-start-time"
          @click="handleSort('startTime')"
        >
          Start Time
          <v-icon
            v-if="sortIcon('startTime')"
            size="x-small"
          >{{ sortIcon('startTime') }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.endTimestamp"
          class="col-header col-timestamp sortable"
          :class="{ active: sortKey === 'endTime' }"
          data-testid="tracklist-column-header-end-time"
          @click="handleSort('endTime')"
        >
          End Time
          <v-icon
            v-if="sortIcon('endTime')"
            size="x-small"
          >{{ sortIcon('endTime') }}</v-icon>
        </span>
        <span
          v-for="attrKey in trackAttributeColumns"
          :key="String(attrKey)"
          class="col-header col-attribute sortable"
          :data-testid="'tracklist-column-header-attr-' + attrKey"
          :class="{ active: sortKey === attrKey, 'col-length': attrKey.split('_').pop()?.toLowerCase() === 'length' }"
          @click="handleSort(attrKey)"
        >
          {{ attrKey.split('_').pop() }}
          <v-icon
            v-if="sortIcon(attrKey)"
            size="x-small"
          >{{ sortIcon(attrKey) }}</v-icon>
        </span>
        <span
          v-if="columnVisibility?.notes"
          class="col-header col-notes sortable"
          :class="{ active: sortKey === 'notes' }"
          data-testid="tracklist-column-header-notes"
          @click="handleSort('notes')"
        >
          Notes
          <v-icon
            v-if="sortIcon('notes')"
            size="x-small"
          >{{ sortIcon('notes') }}</v-icon>
        </span>
        <v-spacer />
        <span data-testid="tracklist-column-header-actions" class="col-header col-actions">Actions</span>
      </div>
    </div>
    <datalist id="allTypesOptions">
      <option
        v-for="type in allTypes"
        :key="String(type)"
        :value="type"
      >
        {{ type }}
      </option>
    </datalist>
    <v-virtual-scroll
      :ref="setVirtualListRef"
      v-mousetrap="mouseTrap"
      data-testid="tracklist-rows"
      class="tracks-compact"
      :items="virtualListItems"
      :item-height="data.itemHeight"
      :height="virtualHeight"
    >
      <template #default="{ item, index }">
        <track-item
          :data-testid="'tracklist-row-' + index"
          v-bind="getItemProps(item)"
          :lock-types="lockTypes"
          :disabled="disabled"
          :compact="true"
          :column-visibility="columnVisibility"
          :fps="fps"
          @seek="$emit('track-seek', $event)"
        />
      </template>
    </v-virtual-scroll>
    <DeleteAllScopeDialog
      v-model="data.showDeleteAll"
      v-model:scope="data.deleteAllScope"
      lead="Every listed track is selected. Delete tracks that are:"
      @confirm="confirmDeleteAll()"
    />
  </div>
</template>
