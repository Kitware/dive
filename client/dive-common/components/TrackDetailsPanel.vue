<script lang="ts">
import {
  computed,
  defineComponent,
  Ref,
  ref,
} from 'vue';
import { flatten } from 'lodash';
import {
  useSelectedTrackId,
  useEditingMode,
  useHandler,
  useTrackFilters,
  useAttributes,
  useMultiSelectList,
  useTime,
  useReadOnlyMode,
  useTrackStyleManager,
  useEditingGroupId,
  useEditingMultiTrack,
  useGroupFilterControls,
  useCameraStore,
  useSelectedCamera,
} from 'vue-media-annotator/provides';
import { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import type Track from 'src/track';
import TrackItem from 'vue-media-annotator/components/Tracks/TrackItem.vue';
import TooltipBtn from 'vue-media-annotator/components/TooltipButton.vue';
import TypePicker from 'vue-media-annotator/components/Types/TypePicker.vue';
import RangeEditor from 'vue-media-annotator/components/RangeEditor.vue';

import AttributeInput from 'dive-common/components/Attributes/AttributeInput.vue';
import AttributeEditor from 'dive-common/components/Attributes/AttributeEditor.vue';
import AttributeSubsection from 'dive-common/components/Attributes/AttributesSubsection.vue';
import ConfidenceSubsection from 'dive-common/components/ConfidenceSubsection.vue';
import SightingViews from 'dive-common/components/SightingViews.vue';
import { clientSettings } from 'dive-common/store/settings';

export default defineComponent({
  components: {
    AttributeInput,
    TrackItem,
    AttributeEditor,
    AttributeSubsection,
    ConfidenceSubsection,
    SightingViews,
    RangeEditor,
    TooltipBtn,
    TypePicker,
  },
  props: {
    lockTypes: {
      type: Boolean,
      default: false,
    },
    width: {
      type: Number,
      default: 300,
    },
    hotkeysDisabled: {
      type: Boolean,
      required: true,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['back', 'track-seek', 'toggle-merge', 'create-group', 'commit-merge', 'delete-selected-tracks'],
  setup(props) {
    const readOnlyMode = useReadOnlyMode();
    const attributes = useAttributes();
    const editingAttribute: Ref<Attribute | null> = ref(null);
    const editingError: Ref<string | null> = ref(null);
    const editingModeRef = useEditingMode();
    const typeStylingRef = useTrackStyleManager().typeStyling;
    const trackFilters = useTrackFilters();
    const allTypesRef = trackFilters.allTypes;
    const cameraStore = useCameraStore();
    const multiCam = ref(cameraStore.camMap.value.size > 1);
    const selectedCamera = useSelectedCamera();
    const { allTypes: allGroupTypesRef } = useGroupFilterControls();
    const multiSelectList = useMultiSelectList();
    const editingMultiTrack = useEditingMultiTrack();
    const multiTrackType: Ref<string> = ref('unknown');
    const updateMultiTrackType = (newValue: string) => {
      multiTrackType.value = newValue;
    };
    const multiSelectInProgress = computed(() => multiSelectList.value.length > 0);
    const {
      trackSelectNext, trackSplit, removeTrack, unstageFromMerge,
      setAttribute, deleteAttribute, removeGroup, toggleMerge,
    } = useHandler();

    //Edit/Set single value by clicking
    const editIndividual: Ref<Attribute | null> = ref(null);

    const { frame: frameRef } = useTime();
    const selectedTrackIdRef = useSelectedTrackId();
    const editingGroupIdRef = useEditingGroupId();
    const groupStoreRef = computed(
      () => cameraStore.camMap.value.get(selectedCamera.value)?.groupStore,
    );
    const editingGroup = computed(() => {
      const editingGroupId = editingGroupIdRef.value;
      if (editingGroupId !== null) {
        if (groupStoreRef.value) {
          return groupStoreRef.value.get(editingGroupId);
        }
      }
      return null;
    });

    const selectedTrackList = computed(() => {
      if (multiSelectList.value.length > 0) {
        return multiSelectList.value.map(
          (trackId) => cameraStore.getAnyPossibleTrack(trackId),
        ).filter((t): t is Track => t !== undefined);
      }
      if (selectedTrackIdRef.value !== null) {
        const track = cameraStore.getAnyTrack(selectedTrackIdRef.value);
        return track ? [track] : [];
      }
      return [];
    });

    const isUserModified = computed(() => {
      if (selectedTrackList.value.length === 1) {
        const track = selectedTrackList.value[0];
        const [feature] = track.getFeature(frameRef.value);
        return feature?.attributes?.userModified === true;
      }
      return false;
    });

    function setEditIndividual(attribute: Attribute | null) {
      editIndividual.value = attribute;
    }
    function resetEditIndividual(event: MouseEvent) {
      // Only reset if not clicking on a v-input object
      if (editIndividual.value) {
        const path = event.composedPath() as HTMLElement[];
        const inputs = ['INPUT', 'SELECT'];
        if (
          path.find(
            (item: HTMLElement) => (item.classList && item.classList.contains('v-input'))
              || inputs.includes(item.nodeName),
          )
        ) {
          return;
        }
        editIndividual.value = null;
      }
    }

    async function closeEditor() {
      editingAttribute.value = null;
      editingError.value = null;
    }

    function addAttribute(type: 'Track' | 'Detection') {
      //TS doesn't understand
      const belongs = type.toLowerCase() as 'track' | 'detection';
      editingAttribute.value = {
        belongs,
        datatype: 'text',
        name: `New${type}Attribute`,
        key: '',
      };
    }
    function editAttribute(attribute: Attribute) {
      editingAttribute.value = attribute;
    }
    async function saveAttributeHandler({ data, oldAttribute, close }: {
      oldAttribute?: Attribute;
      data: Attribute;
      close: boolean;
    }) {
      editingError.value = null;
      if (!oldAttribute && attributes.value.some((attribute) => (
        attribute.name === data.name
        && attribute.belongs === data.belongs))) {
        editingError.value = 'Attribute with that name exists';
        return;
      }

      try {
        await setAttribute({ data, oldAttribute });
      } catch (err) {
        editingError.value = err instanceof Error ? err.message : String(err);
      }
      if (!editingError.value && close) {
        closeEditor();
      }
    }
    async function deleteAttributeHandler(data: Attribute) {
      editingError.value = null;
      try {
        await deleteAttribute({ data });
      } catch (err) {
        editingError.value = err instanceof Error ? err.message : String(err);
      }
      if (!editingError.value) {
        closeEditor();
      }
    }

    const mouseTrap = computed(() => {
      const disabled = props.hotkeysDisabled;
      return [
        {
          bind: 'up',
          handler: () => {
            trackSelectNext(-1);
          },
          disabled,
        },
        {
          bind: 'down',
          handler: () => {
            trackSelectNext(1);
          },
          disabled,
        },
        {
          bind: 'del',
          handler: () => {
            if (!readOnlyMode.value && selectedTrackIdRef.value !== null) {
              removeTrack([selectedTrackIdRef.value]);
            }
          },
          disabled,
        },
        {
          bind: 'x',
          handler: () => !readOnlyMode.value
          && trackSplit(selectedTrackIdRef.value, frameRef.value),
          disabled,
        },
      ];
    });

    function updateSelectedTracksType() {
      if (!editingMultiTrack.value) return;
      selectedTrackList.value.forEach((track) => {
        const pairIndex = Math.max(trackFilters.displayPairIndex(track, 0), 0);
        cameraStore.assignTrackType(track.id, multiTrackType.value, {
          hierarchyIndex: trackFilters.hierarchyIndex.value,
          replaceType: track.confidencePairs[pairIndex]?.[0],
        });
      });
    }

    // Re-run when track confidence pairs change (see AttributesSubsection revision pattern)
    const displayConfidencePairs = computed((): [string, number][] => {
      const pairs: [string, number][] = [];
      selectedTrackList.value.forEach((t) => {
        if (t.revision.value) {
          pairs.push(...t.confidencePairs);
        }
      });
      return pairs.sort((a, b) => b[1] - a[1]);
    });

    function acceptTrackType(type: string) {
      const track = selectedTrackList.value[0];
      if (!track) return;
      cameraStore.acceptTrackType(track.id, type, trackFilters.hierarchyIndex.value);
    }

    const displayRows = computed(() => selectedTrackList.value.map((track) => {
      // trackFilters returns -1 when no confidence pair passes the filters, but this panel
      // always shows the selected track, so clamp to pair 0.
      const pairIndex = Math.max(trackFilters.displayPairIndex(track, 0), 0);
      return {
        track,
        // Re-run when track confidence pairs change (see AttributesSubsection revision pattern)
        revision: track.revision.value,
        // TrackItem reads a TrackProjection, whose identity changes on every recompute; a live
        // Track keeps one identity, so the child's computeds would never see the mutation.
        projection: cameraStore.getTrackProjection(track.id),
        pairIndex,
        pair: track.confidencePairs.length ? track.confidencePairs[pairIndex] : null,
      };
    }));

    return {
      selectedTrackIdRef,
      editingGroupIdRef,
      editingGroup,
      readOnlyMode,
      multiCam,
      clientSettings,
      /* Attributes */
      attributes,
      /* Editing */
      editingAttribute,
      saveAttributeHandler,
      deleteAttributeHandler,
      editingError,
      editIndividual,
      frameRef,
      /* Selected */
      selectedTrackList,
      isUserModified,
      multiSelectList,
      multiSelectInProgress,
      editingMultiTrack,
      multiTrackType,
      updateMultiTrackType,
      /* Update functions */
      closeEditor,
      editAttribute,
      addAttribute,
      editingModeRef,
      typeStylingRef,
      allTypesRef,
      allGroupTypesRef,
      setEditIndividual,
      resetEditIndividual,
      mouseTrap,
      flatten,
      removeGroup,
      toggleMerge,
      unstageFromMerge,
      updateSelectedTracksType,
      acceptTrackType,
      displayConfidencePairs,
      displayRows,
      trackFilters,
    };
  },
});
</script>

<template>
  <div
    v-mousetrap="mouseTrap"
    data-testid="trackdetails"
    :style="{ width: `${width}px` }"
    class="d-flex flex-column fill-height overflow-hidden"
    @click="resetEditIndividual"
  >
    <!-- Plain div: v-list-subheader wraps children in a block __text node, which
         stacks the title and trailing swap button onto separate lines. -->
    <div data-testid="trackdetails-header" class="trackdetails-header pl-2 d-flex align-center">
      <span>{{
        multiSelectInProgress
          ? (editingGroupIdRef !== null ? 'Editing Group' : 'Merge Candidates')
          : 'Track Editor'
      }}</span>
      <v-spacer />
      <slot name="header-trailing" />
    </div>
    <div
      v-if="!selectedTrackList.length"
      data-testid="trackdetails-empty"
      class="ml-4 text-body-small "
    >
      <p>No track or group selected.</p>
      <p>This panel is used for:</p>
      <ul>
        <li>Setting attributes on tracks and keyframes</li>
        <li>Merging several tracks together</li>
        <li>Viewing and managing class types and conficence values</li>
        <li v-if="!multiCam">
          Creating and editing track groups
        </li>
      </ul>
      <p>Select a track or group to populate this editor.</p>
      <span
        style="text-decoration: underline; cursor: pointer;"
        @click="$emit('back')"
      >
        ← back to track list (press `a` to toggle)
      </span>
    </div>
    <template v-else>
      <div
        v-if="editingGroup && !multiCam"
        data-testid="trackdetails-group"
        class="px-2"
      >
        <div class="d-flex">
          <span class="trackNumber">{{ editingGroup.id }}</span>
          <v-spacer />
          <TypePicker
            data-testid="trackdetails-group-type"
            :model-value="editingGroup.getType()[0]"
            :all-types="allGroupTypesRef"
            :read-only-mode="readOnlyMode"
            data-list-source="allGroupTypesOptions"
            @update:model-value="editingGroup.setType($event)"
          />
        </div>
        <RangeEditor
          v-model:begin="editingGroup.begin"
          v-model:end="editingGroup.end"
          :frame="frameRef"
          disabled
          class="my-2 input-box px-0"
        />
        <v-btn
          data-testid="trackdetails-group-delete-btn"
          color="error"
          :disabled="readOnlyMode"
          variant="flat"
          block
          size="x-small"
          @click="removeGroup([editingGroup.id])"
        >
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-delete
          </v-icon>
          <v-spacer />
          Delete Group
        </v-btn>
        <v-btn
          data-testid="trackdetails-group-cancel-btn"
          color="secondary"
          class="mt-2"
          :disabled="readOnlyMode"
          variant="flat"
          block
          size="x-small"
          @click="toggleMerge"
        >
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-close
          </v-icon>
          <v-spacer />
          Cancel (esc)
        </v-btn>
        <v-list-subheader class="pl-0">
          Group Members:
        </v-list-subheader>
      </div>
      <datalist id="allTypesOptions">
        <option
          v-for="type in allTypesRef"
          :key="type"
          :value="type"
        >
          {{ type }}
        </option>
      </datalist>
      <div
        data-testid="trackdetails-tracks"
        :class="{ 'multi-select-list': true, unlimited: editingGroup !== null }"
        class="track-details"
      >
        <v-card
          v-for="({
            track, projection, pair, pairIndex,
          }, index) in displayRows"
          :key="track.trackId"
          :data-testid="'trackdetails-track-' + index"
          class="mx-2 mb-2"
          border
          flat
        >
          <div class="d-flex align-center">
            <TrackItem
              v-if="pair"
              :solo="true"
              :merging="multiSelectInProgress"
              :track="projection"
              :track-type="pair[0]"
              :display-pair-index="pairIndex"
              :selected="selectedTrackIdRef === track.id"
              :secondary-selected="true"
              :editing="!!editingModeRef"
              :input-value="true"
              :color="typeStylingRef.color(pair[0])"
              :lock-types="lockTypes"
              :disabled="disabled"
              class="flex-grow-1 flex-shrink-0"
              @seek="$emit('track-seek', $event)"
            />
            <tooltip-btn
              v-if="multiSelectInProgress && !multiCam"
              icon="mdi-close"
              :tooltip-text="editingGroup ? 'Remove from group' : 'Remove from merge candidates'"
              :disabled="(editingGroup && selectedTrackList.length === 1) || readOnlyMode"
              @click="unstageFromMerge([track.trackId])"
            />
          </div>
          <template v-if="editingGroup && !multiCam">
            <RangeEditor
              v-for="(range, idx) in editingGroup.members[track.id].ranges"
              :key="`rangeEditor-${editingGroup.id}-${track.revision}-${idx}`"
              :frame="frameRef"
              :begin="range[0]"
              :end="range[1]"
              :disabled="readOnlyMode"
              :last="idx === (editingGroup.members[track.id].ranges.length - 1)"
              :min="track.begin"
              :max="track.end"
              @update:begin="editingGroup.setMemberRange(
                track.id, idx, [$event, range[1]])"
              @update:end="editingGroup.setMemberRange(
                track.id, idx, [range[0], $event])"
              @click:begin="editingGroup.setMemberRange(
                track.id, idx, [frameRef, range[1]])"
              @click:end="editingGroup.setMemberRange(
                track.id, idx, [range[0], frameRef])"
              @click:add-range="editingGroup.addMemberRange(
                track.id, idx + 1, [frameRef, range[1]])"
              @click:remove-range="editingGroup.removeMemberRange(
                track.id, idx)"
            />
          </template>
        </v-card>
      </div>
      <SightingViews
        v-if="!multiSelectInProgress && selectedTrackList.length === 1"
        :track="selectedTrackList[0]"
        class="mx-2 mb-2"
      />
      <div data-testid="trackdetails-actions" class="d-flex flex-column">
        <v-btn
          v-if="!multiSelectInProgress && !multiCam"
          data-testid="trackdetails-merge-btn"
          color="primary-lighten-1"
          class="mx-2 mb-2 flex-grow-1 flex-shrink-0"
          :disabled="readOnlyMode || disabled"
          variant="flat"
          size="x-small"
          @click="$emit('toggle-merge')"
        >
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-call-merge
          </v-icon>
          <v-spacer />
          Begin Track Merge (m)
        </v-btn>
        <v-btn
          v-if="!multiSelectInProgress && !multiCam"
          data-testid="trackdetails-create-group-btn"
          color="primary-darken-1"
          class="mx-2 mb-2 flex-grow-1 flex-shrink-0"
          :disabled="readOnlyMode || disabled"
          variant="flat"
          size="x-small"
          @click="$emit('create-group')"
        >
          <v-icon
            size="small"
            class="pr-1"
          >
            mdi-group
          </v-icon>
          <v-spacer />
          Create New Group from Track (g)
        </v-btn>
        <v-btn
          v-if="multiSelectInProgress && (editingGroupIdRef === null)"
          data-testid="trackdetails-commit-merge-btn"
          color="primary-lighten-1"
          size="x-small"
          variant="flat"
          :disabled="multiSelectList.length < 2 || readOnlyMode || disabled"
          class="mx-2 mb-2 flex-grow-1 flex-shrink-0"
          @click="$emit('commit-merge')"
        >
          <v-icon
            class="pr-1"
            size="small"
          >
            mdi-call-merge
          </v-icon>
          <v-icon
            class="pr-1"
            size="small"
          >
            mdi-check
          </v-icon>
          <v-spacer />
          Commit Merge (shift+m)
        </v-btn>
        <v-btn
          v-if="multiSelectInProgress && (editingGroupIdRef === null)"
          data-testid="trackdetails-abort-merge-btn"
          color="error"
          class="mx-2 mb-2 flex-grow-1 flex-shrink-0"
          :disabled="readOnlyMode || disabled"
          variant="flat"
          size="x-small"
          @click="$emit('toggle-merge')"
        >
          <v-spacer />
          Abort (esc)
        </v-btn>
        <v-btn
          v-if="editingMultiTrack"
          data-testid="trackdetails-delete-selected-btn"
          color="error"
          class="mx-2 mb-2 flex-grow-1 flex-shrink-0"
          :disabled="readOnlyMode || disabled"
          variant="flat"
          size="x-small"
          @click="$emit('delete-selected-tracks')"
        >
          <v-icon
            class="pr-1"
            size="small"
          >
            mdi-delete
          </v-icon>
          <v-spacer />
          Delete selected tracks
        </v-btn>
        <div
          v-if="editingMultiTrack"
          data-testid="trackdetails-multi-type"
          class="d-flex justify-center align-center mb-2 mx-2"
          width="100%"
        >
          <v-spacer />
          <v-label class="mx-2">
            Type:
          </v-label>
          <TypePicker
            :model-value="multiTrackType"
            :all-types="allTypesRef"
            :read-only-mode="readOnlyMode"
            :lock-types="clientSettings.typeSettings.lockTypes"
            selected
            update-on-input
            @update:model-value="updateMultiTrackType"
          />
        </div>
        <v-btn
          v-if="editingMultiTrack"
          data-testid="trackdetails-update-type-btn"
          class="mx-2 mb-2"
          :disabled="readOnlyMode || disabled"
          color="primary"
          variant="flat"
          size="x-small"
          @click="updateSelectedTracksType"
        >
          <v-spacer />
          Update type for selected tracks
        </v-btn>
      </div>
      <confidence-subsection
        v-if="editingGroupIdRef === null"
        style="max-height:33vh;"
        :confidence-pairs="displayConfidencePairs"
        :disabled="selectedTrackList.length > 1"
        :user-modified="isUserModified"
        @set-type="acceptTrackType($event)"
      />
      <attribute-subsection
        v-if="!multiSelectInProgress"
        mode="Track"
        :attributes="attributes"
        :edit-individual="editIndividual"
        @edit-attribute="editAttribute($event)"
        @set-edit-individual="setEditIndividual($event)"
        @add-attribute="addAttribute"
      />
      <attribute-subsection
        v-if="!multiSelectInProgress"
        mode="Detection"
        :attributes="attributes"
        :edit-individual="editIndividual"
        @edit-attribute="editAttribute($event)"
        @set-edit-individual="setEditIndividual($event)"
        @add-attribute="addAttribute"
      />
    </template>
    <v-spacer />
    <v-dialog
      :model-value="editingAttribute != null"
      max-width="550"
      @click:outside="closeEditor"
      @keydown.esc.stop="closeEditor"
    >
      <attribute-editor
        v-if="editingAttribute != null"
        :selected-attribute="editingAttribute"
        :error="editingError ?? undefined"
        @close="closeEditor"
        @save="saveAttributeHandler"
        @delete="deleteAttributeHandler"
      />
    </v-dialog>
  </div>
</template>

<style lang="scss" scoped>
@import 'vue-media-annotator/components/styles/common.scss';
/* Vuetify 2's v-subheader look; v-list-subheader wraps children and breaks trailing actions. */
.trackdetails-header {
  flex: 0 0 auto;
  min-height: 40px;
  font-size: 0.875rem;
  font-weight: 400;
  color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) calc(var(--v-medium-emphasis-opacity) * 100%), transparent);
}
.track-details {
  min-height: 85px;
}
.multi-select-list {
  overflow-y: auto;
  max-height: 50vh;

  &.unlimited {
    max-height: initial;
  }
}
</style>
