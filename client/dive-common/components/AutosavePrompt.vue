<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'AutosavePrompt',
  props: {
    modelValue: {
      type: Boolean,
      required: true,
    },
  },
  emits: ['save', 'update:modelValue'],
});
</script>
<template>
  <v-dialog
    max-width="500"
    persistent
    :model-value="modelValue"
    :opacity="0.95"
    scrim="#212121"
  >
    <v-card data-testid="dialog-autosave-prompt" border>
      <v-card-text class="py-4 text-medium-emphasis">
        <p class="text-headline-small mb-4">
          Do you want to save changes first?
        </p>
        <v-alert
          class="mb-4"
          density="compact"
          variant="outlined"
          type="warning"
        >
          There are unsaved changes to this dataset.
        </v-alert>
      </v-card-text>
      <v-card-actions class="px-4">
        <v-spacer />
        <v-btn
          variant="text"
          @click="$emit('update:modelValue', false)"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          variant="elevated"
          @click="$emit('save')"
        >
          Save and Export
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
