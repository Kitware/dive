<script lang="ts">
import { defineComponent, ref } from 'vue';
import { useTrackStyleManager } from 'vue-media-annotator/provides';
import { clientSettings } from 'dive-common/store/settings';

export default defineComponent({
  name: 'FrameLabelPanel',

  props: {
    modelValue: {
      type: Boolean,
      default: false,
    },
    labels: {
      type: Array as () => string[],
      default: () => [],
    },
    /**
     * True when the label set comes from the dataset itself; the list is
     * fixed and the global-list editing controls are hidden.
     */
    datasetDefined: {
      type: Boolean,
      default: false,
    },
    activeLabel: {
      type: [String, null],
      default: null,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue'],

  setup() {
    const { typeStyling } = useTrackStyleManager();
    const newLabel = ref('');

    function addLabel() {
      const label = newLabel.value.trim();
      const stored = clientSettings.frameLabelSettings.labels;
      if (label && !stored.includes(label) && stored.length < 9) {
        stored.push(label);
      }
      newLabel.value = '';
    }

    function removeLabel(label: string) {
      const index = clientSettings.frameLabelSettings.labels.indexOf(label);
      if (index >= 0) {
        clientSettings.frameLabelSettings.labels.splice(index, 1);
      }
    }

    return {
      newLabel,
      addLabel,
      removeLabel,
      typeStyling,
    };
  },
});
</script>

<template>
  <div class="px-2 py-1">
    <v-divider />
    <div class="d-flex align-center">
      <v-switch
        :model-value="modelValue"
        :disabled="disabled || labels.length === 0"
        label="Frame label mode"
        density="compact"
        hide-details
        class="my-1 py-0"
        @update:model-value="$emit('update:modelValue', !!$event)"
      />
      <v-spacer />
      <v-tooltip
        open-delay="200"
        location="bottom"
        max-width="300"
      >
        <template #activator="{ props }">
          <v-icon
            size="small"
            class="mr-1"
            v-bind="props"
          >
            mdi-help-circle
          </v-icon>
        </template>
        <span>
          While enabled, keys 1-9 label all frames from the current frame
          forward with the corresponding label, until the next labeled event
          or the end of the video. Press 0 to end the current label without
          starting a new one. Labels are saved as full-frame tracks.
        </span>
      </v-tooltip>
    </div>
    <div
      v-if="modelValue && activeLabel !== null"
      class="text-body-small mb-1"
    >
      Current frame:
      <v-chip
        size="x-small"
        :color="typeStyling.color(activeLabel)"
        class="ml-1"
      >
        {{ activeLabel }}
      </v-chip>
    </div>
    <div
      v-for="(label, index) in labels"
      :key="label"
      class="d-flex align-center my-1"
    >
      <v-chip
        size="x-small"
        variant="outlined"
        class="mr-2 px-1 hotkey-chip"
      >
        {{ index + 1 }}
      </v-chip>
      <span
        class="text-body-medium text-truncate"
        :style="{ color: typeStyling.color(label) }"
      >
        {{ label }}
      </span>
      <v-spacer />
      <v-btn
        v-if="!datasetDefined"
        icon
        size="x-small"
        :disabled="disabled"
        @click="removeLabel(label)"
      >
        <v-icon size="x-small">
          mdi-close
        </v-icon>
      </v-btn>
    </div>
    <div
      v-if="datasetDefined"
      class="text-body-small text-medium-emphasis mb-1"
    >
      Labels defined by this dataset
    </div>
    <v-text-field
      v-else
      v-model="newLabel"
      :disabled="disabled || labels.length >= 9"
      label="Add label"
      density="compact"
      hide-details
      class="my-1"
      @keydown.enter="addLabel"
    >
      <template #append-inner>
        <v-btn
          icon
          size="x-small"
          :disabled="!newLabel.trim()"
          @click="addLabel"
        >
          <v-icon size="small">
            mdi-plus
          </v-icon>
        </v-btn>
      </template>
    </v-text-field>
  </div>
</template>

<style scoped>
.hotkey-chip {
  font-family: monospace;
}
</style>
