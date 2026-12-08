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
    :overlay-opacity="0.95"
  >
    <v-card data-testid="dialog-autosave-prompt" border>
      <v-card-text class="py-4">
        <p class="text-headline-small">
          Do you want to save changes first?
        </p>
        <v-alert
          density="compact"
          variant="outlined"
          type="warning"
        >
          There are unsaved changes to this dataset.
        </v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          @click="$emit('update:modelValue', false)"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          @click="$emit('save')"
        >
          Save and Export
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
