<script lang="ts">
import { defineComponent } from 'vue';
import isDesktopRuntime from 'dive-common/isDesktopRuntime';

export default defineComponent({
  setup() {
    const desktopShortcuts = isDesktopRuntime() ? [{
      name: 'Text Query',
      icon: 'mdi-keyboard',
      actions: ['Q Key'],
      description: 'Open the SAM3 text query dialog to find objects by description in the current frame',
    }] : [];

    return {
      categories: [
        {
          name: 'General',
          data: [
            {
              name: 'Undo Annotation Change',
              icon: 'mdi-undo',
              actions: ['Ctrl + Z', 'Cmd + Z (Mac)'],
              description: 'Undo the last annotation edit, creation or deletion. Text fields keep normal text undo.',
            },
            {
              name: 'Select Track', icon: 'mdi-mouse', actions: ['Left Click Mouse'], description: 'Left click a rectangle to select a detection/track',
            },
            {
              name: 'Multi-select Track',
              icon: 'mdi-mouse',
              actions: ['Ctrl + Left Click Mouse'],
              description: 'Add or remove a track from multi-selection for bulk edit',
            },
            {
              name: 'Lasso Select',
              icon: 'mdi-mouse',
              actions: ['Alt + Mouse Drag'],
              description: 'Draw around tracks to multi-select; release the mouse to confirm',
            },
            {
              name: 'Lasso Add to Selection',
              icon: 'mdi-mouse',
              actions: ['Ctrl + Alt + Mouse Drag'],
              description: 'Lasso-select tracks and add them to the current multi-selection',
            },
            {
              name: 'Lasso Polygon Points',
              icon: 'mdi-mouse',
              actions: ['Alt + Mouse Drag'],
              description: 'While editing a polygon, select the points inside the lasso to delete them together (add Ctrl to extend the selection)',
            },
            {
              name: 'Zoom In/Out', icon: 'mdi-mouse', actions: ['Scrollwheel Up/Down'], description: 'use scrollwheel to zoom in and out',
            },
            {
              name: 'Zoom Area', icon: 'mdi-mouse', actions: ['Shift + Mouse Movement'], description: 'Zoom into a specific area',
            },
            {
              name: 'Pan', icon: 'mdi-mouse', actions: ['Middle Click Mouse'], description: 'Pan the camera',
            },
            {
              name: 'Reset zoom', icon: 'mdi-keyboard', actions: ['R Key'], description: 'Reset pan and zoom',
            },
            {
              name: 'Select Track', icon: 'mdi-keyboard', actions: ['Up/Down Arrows'], description: 'Select Track',
            },
          ],
        },
        {
          name: 'Selected Mode',
          data: [
            {
              name: 'First/Last Frame', icon: 'mdi-keyboard', actions: ['Home or End'], description: 'Go to first or last frame of selected track',
            },
            {
              name: 'Delete', icon: 'mdi-keyboard', actions: ['Delete'], description: 'Delete selected track',
            },
            {
              name: 'Edit Type', icon: 'mdi-keyboard', actions: ['Shift + Enter'], description: 'Choose/Edit track type',
            },
            {
              name: 'Toggle Keyframe', icon: 'mdi-keyboard', actions: ['K'], description: 'Toggle Current Frame Keyframe',
            },
            {
              name: 'Toggle Interpolation', icon: 'mdi-keyboard', actions: ['I'], description: 'Toggle Interpolation On/Off',
            },
            {
              name: 'Toggle Interpolation All', icon: 'mdi-keyboard', actions: ['CTRL+I'], description: 'Toggle Interpolation On/Off for all Frames',
            },
            {
              name: 'Split Track', icon: 'mdi-keyboard', actions: ['X'], description: 'Split Track',
            },
            {
              name: 'Merge Mode', icon: 'mdi-keyboard', actions: ['M'], description: 'Enter Merge Mode, commit with Shift+M',
            },
            {
              name: 'Create Group', icon: 'mdi-keyboard', actions: ['G'], description: 'Create group from selected track.',
            },
          ],
        },
        {
          name: 'Playback',
          data: [
            {
              name: 'Play', icon: 'mdi-keyboard', actions: ['Spacebar'], description: 'Spacebar will pause and start playback',
            },
            {
              name: 'Prev Frame', icon: 'mdi-keyboard', actions: ['D Key', 'Left Arrow'], description: 'skip back 1 frame',
            },
            {
              name: 'Next Frame', icon: 'mdi-keyboard', actions: ['F Key', 'Right Arrow'], description: 'skip ahead 1 frame',
            },
          ],
        },
        {
          name: 'Editing Mode',
          data: [
            {
              name: 'New Track', icon: 'mdi-keyboard', actions: ['N Key'], description: 'Create a new Track/Detection',
            },
            {
              name: 'Edit Track', icon: 'mdi-mouse', actions: ['Right Click Mouse'], description: 'Right click a track to enter Edit Mode',
            },
            {
              name: 'Add Head/Tail', icon: 'mdi-keyboard', actions: ['H Key - Head', 'T Key - Tail'], description: 'While a track is selected add head/tail annotations',
            },
            ...desktopShortcuts,
          ],
        },
      ],
    };
  },
});
</script>

<template>
  <div class="d-flex justify-space-around flex-wrap pa-4">
    <v-card
      v-for="category in categories"
      id="helpdialog"
      :key="category.name"
      border
      flat
      width="360"
      class="my-3"
    >
      <v-card-title>{{ category.name }}</v-card-title>
      <v-tooltip
        v-for="(item, index) in category.data"
        :key="`${item.name}_${index}`"
        color="red"
        location="top"
      >
        <template #activator="{ props }">
          <v-row
            class="helpContextRow ma-0 align-center"
            v-bind="props"
          >
            <v-col cols="4">
              {{ item.name }}
            </v-col>
            <v-col cols="2">
              <v-icon>{{ item.icon }}</v-icon>
            </v-col>
            <v-col col="6">
              <div
                v-for="action in item.actions"
                :key="action"
              >
                {{ action }}
              </div>
            </v-col>
          </v-row>
        </template>
        <span> {{ item.description }}</span>
      </v-tooltip>
    </v-card>
  </div>
</template>

<style lang="scss" scoped>
#helpdialog{
  font-family: monospace;
  font-size: 12px;
  .helpContextRow{
    &:hover{
      background-color: rgb(var(--v-theme-dropzone));
    }
  }
}
</style>
