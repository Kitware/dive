<script lang="ts">
import {
  defineComponent, mergeProps, PropType, ref,
} from 'vue';
import { useApi } from 'dive-common/apispec';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { TrainingSplit, TrainingSplitOptions } from 'dive-common/trainingSplit';

/**
 * Sets or clears the training split of the given datasets or folder trees, then emits
 * `saved` so the host can refresh its listing.
 */
export default defineComponent({
  name: 'TrainingSplitMenu',
  props: {
    /** DIVE dataset folder ids (desktop / per-row edits). */
    datasetIds: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    /** Container or dataset roots to tag recursively (web). */
    rootFolderIds: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    buttonOptions: {
      type: Object,
      default: () => ({}),
    },
    menuOptions: {
      type: Object,
      default: () => ({}),
    },
  },
  emits: ['saved'],
  setup(props, { emit }) {
    const { saveConfig, bulkSetTrainingSplitUnderFolders } = useApi();
    const { prompt } = usePrompt();
    const saving = ref(false);

    async function apply(split: TrainingSplit | null) {
      const useBulk = bulkSetTrainingSplitUnderFolders && props.rootFolderIds.length > 0;
      const datasetTargets = props.datasetIds;
      if (saving.value || (!useBulk && datasetTargets.length === 0)) return;
      saving.value = true;
      try {
        if (useBulk) {
          await bulkSetTrainingSplitUnderFolders(props.rootFolderIds, split);
        } else {
          await Promise.all(datasetTargets.map((id) => saveConfig(id, { trainingSplit: split })));
        }
        emit('saved', split);
      } catch (err) {
        const status = (err as { response?: { status?: number } }).response?.status;
        await prompt({
          title: 'Unable to Set Split',
          text: status === 403
            ? 'You do not have permission to edit one of the selected folders or datasets.'
            : 'The training split could not be saved.',
          positiveButton: 'OK',
        });
      } finally {
        saving.value = false;
      }
    }

    return {
      apply, saving, options: TrainingSplitOptions, mergeProps,
    };
  },
});
</script>

<template>
  <v-menu
    v-bind="menuOptions"
  >
    <template #activator="{ props }">
      <slot
        name="activator"
        :props="props"
        :saving="saving"
      >
        <v-btn
          v-bind="mergeProps(buttonOptions, props)"
          :loading="saving"
        >
          <v-icon>
            mdi-label-multiple-outline
          </v-icon>
          <span class="pl-1">
            Split
          </span>
          <v-spacer />
          <v-icon
            v-if="buttonOptions.block"
            class="ml-2"
          >
            mdi-chevron-right
          </v-icon>
        </v-btn>
      </slot>
    </template>
    <v-list density="compact">
      <v-list-item
        v-for="option in options"
        :key="option.value"
        @click="apply(option.value)"
      >
        <template #prepend>
          <v-icon
            class="mr-2"
            :color="option.color"
          >
            mdi-circle
          </v-icon>
        </template>
        <v-list-item-title>{{ option.text }}</v-list-item-title>
        <v-list-item-subtitle>{{ option.hint }}</v-list-item-subtitle>
      </v-list-item>
      <v-divider />
      <v-list-item @click="apply(null)">
        <template #prepend>
          <v-icon class="mr-2">
            mdi-close-circle-outline
          </v-icon>
        </template>
        <v-list-item-title>Clear split</v-list-item-title>
      </v-list-item>
    </v-list>
  </v-menu>
</template>
