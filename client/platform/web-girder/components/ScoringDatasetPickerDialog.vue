<script lang="ts">
import {
  computed, defineComponent, ref, watch,
} from 'vue';
import { GirderFileManager, GirderModelType } from '@girder/components';
import type { ScoringDatasetSummary } from 'dive-common/scoring/types';
import { useGirderRest } from 'platform/web-girder/plugins/girder';
import {
  finishScoringDatasetPicker,
  scoringDatasetPickerState,
} from 'platform/web-girder/api/scoringDatasetPicker';
import { useLocation } from 'platform/web-girder/store/useLocation';
import type { LocationType } from 'platform/web-girder/store/types';
import { isGirderModel } from 'platform/web-girder/store/types';

type BrowserLocation = {
  _id: string;
  _modelType: GirderModelType;
  name?: string;
  login?: string;
  meta?: { annotate?: boolean | string; type?: string };
};

function isSelectableDataset(loc: BrowserLocation): boolean {
  return loc._modelType === 'folder'
    && !!loc.meta?.annotate
    && (scoringDatasetPickerState.purpose === 'review' || loc.meta?.type !== 'multi');
}

function toSummary(loc: BrowserLocation): ScoringDatasetSummary {
  return {
    id: loc._id,
    name: loc.name || loc._id,
    type: typeof loc.meta?.type === 'string' ? loc.meta.type : undefined,
  };
}

export default defineComponent({
  name: 'ScoringDatasetPickerDialog',
  components: { GirderFileManager },
  setup() {
    const girderRest = useGirderRest();
    const { getLocation } = useLocation();
    const location = ref<LocationType | null>(null);
    const selected = ref<BrowserLocation | null>(null);

    function defaultUserLocation(): LocationType | null {
      return girderRest.user?._id
        ? {
          _id: girderRest.user._id,
          _modelType: 'user',
          login: girderRest.user.login,
        }
        : null;
    }

    function reset() {
      selected.value = null;
      const browseLocation = getLocation();
      location.value = browseLocation ?? defaultUserLocation();
      if (browseLocation && isGirderModel(browseLocation) && isSelectableDataset(browseLocation)) {
        selected.value = browseLocation;
      }
    }

    watch(() => scoringDatasetPickerState.open, (open) => {
      if (open) {
        reset();
      }
    });

    function setLocation(newLoc: BrowserLocation) {
      if (isSelectableDataset(newLoc)) {
        selected.value = newLoc;
        return;
      }
      location.value = newLoc;
      selected.value = null;
    }

    const excluded = computed(
      () => !!selected.value
        && scoringDatasetPickerState.excludeIds.includes(selected.value._id),
    );

    const invalidSelection = computed(() => {
      if (!selected.value) return null;
      if (excluded.value) return 'This dataset is already in the list.';
      if (scoringDatasetPickerState.purpose !== 'review' && selected.value.meta?.type === 'multi') {
        return 'Choose an individual camera dataset instead of its multicamera parent.';
      }
      if (!selected.value.meta?.annotate) {
        return 'Choose a DIVE dataset folder.';
      }
      return null;
    });

    const canAdd = computed(
      () => !!selected.value && isSelectableDataset(selected.value) && !excluded.value,
    );

    function cancel() {
      finishScoringDatasetPicker(null);
    }

    function onDialogInput(open: boolean) {
      if (!open) {
        cancel();
      }
    }

    function confirm() {
      if (!canAdd.value || !selected.value) return;
      finishScoringDatasetPicker(toSummary(selected.value));
    }

    return {
      scoringDatasetPickerState,
      location,
      selected,
      setLocation,
      invalidSelection,
      canAdd,
      cancel,
      onDialogInput,
      confirm,
    };
  },
});
</script>

<template>
  <v-dialog
    :model-value="scoringDatasetPickerState.open"
    max-width="800"
    :opacity="0.95"
    @update:model-value="onDialogInput"
  >
    <v-card v-if="location">
      <v-card-title>
        Choose a dataset
      </v-card-title>
      <v-card-text>
        <template v-if="scoringDatasetPickerState.purpose === 'review'">
          Select a dataset to review. Stereo and multicamera sequences include every camera.
        </template>
        <template v-else-if="scoringDatasetPickerState.purpose === 'query'">
          Choose a video or image sequence to index. For multicamera sequences, choose one camera.
        </template>
        <template v-else>
          Browse to a DIVE dataset and select it to score. Multicamera parent folders
          are not listed as scorable sequences.
        </template>
        <v-card
          border
          flat
          class="girder-data-browser-snippet mt-3"
        >
          <GirderFileManager
            root-location-disabled
            no-access-control
            :location="location"
            @update:location="setLocation"
          >
            <template #row="{ item }">
              <span>{{ item.name }}</span>
              <v-chip
                v-if="(item.meta && item.meta.annotate)"
                color="white"
                size="x-small"
                variant="outlined"
                class="mx-3"
              >
                dataset
              </v-chip>
            </template>
          </GirderFileManager>
        </v-card>
        <div
          v-if="selected"
          class="text-body-medium mt-3"
        >
          Selected:
          <strong>{{ selected.name || selected._id }}</strong>
        </div>
        <div
          v-if="invalidSelection"
          class="text-body-small text-warning mt-1"
        >
          {{ invalidSelection }}
        </div>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          @click="cancel"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          :disabled="!canAdd"
          @click="confirm"
        >
          Add sequence
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style lang="scss" src="dive-common/girderDataBrowser.scss"></style>
