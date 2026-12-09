<script lang="ts">
import {
  defineComponent, computed, type ComponentPublicInstance, type PropType,
} from 'vue';
import { clientSettings } from 'dive-common/store/settings';
import TrackItem from '../TrackItem.vue';
import DeleteAllScopeDialog from '../../DeleteAllScopeDialog.vue';
import TrackSettingsDialog from '../TrackSettingsDialog.vue';
import { useReadOnlyMode, useTrackFilters, useTrackStyleManager } from '../../../provides';

export default defineComponent({
  name: 'SideBarTrackListView',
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
    return {
      readOnlyMode,
      allTypes,
      columnVisibility,
      newTrackColor,
    };
  },
});
</script>

<template>
  <div data-testid="tracklist" class="d-flex flex-column">
    <div data-testid="tracklist-header" class="flex-grow-1 trackHeader px-2">
      <v-container class="py-2 px-3">
        <v-row data-testid="tracklist-toolbar" class="align-center">
          Tracks ({{ filteredTracks.length }})
          <v-spacer />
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
                class="mr-2"
                :color="newTrackColor"
                v-bind="props"
                @click="trackAdd()"
              >
                <v-icon size="small">
                  mdi-plus
                </v-icon>
                {{ newTrackMode }}
              </v-btn>
            </template>
            <span>Default Type: {{ newTrackType }}</span>
          </v-tooltip>
        </v-row>
      </v-container>
    </div>
    <datalist id="allTypesOptions">
      <option
        v-for="type in allTypes"
        :key="type"
        :value="type"
      >
        {{ type }}
      </option>
    </datalist>
    <v-virtual-scroll
      :ref="setVirtualListRef"
      v-mousetrap="mouseTrap"
      data-testid="tracklist-rows"
      class="tracks"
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
          :compact="false"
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
