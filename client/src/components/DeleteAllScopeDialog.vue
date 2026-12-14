<script lang="ts">
import { defineComponent, PropType } from 'vue';
import type { ThresholdScope } from '../BaseFilterControls';

/* Deleting everything a list shows: the list only holds what passes the
   confidence thresholds, so ask which side of them the delete should reach. */
export default defineComponent({
  name: 'DeleteAllScopeDialog',
  props: {
    modelValue: { type: Boolean, required: true },
    scope: { type: String as PropType<ThresholdScope>, required: true },
    lead: { type: String, required: true },
  },
  emits: ['confirm', 'update:modelValue', 'update:scope'],
});
</script>

<template>
  <v-dialog
    :model-value="modelValue"
    width="480"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card data-testid="dialog-delete-all-scope">
      <v-card-title>Delete all tracks?</v-card-title>
      <v-card-text>
        <p class="mb-2">
          {{ lead }}
        </p>
        <v-radio-group
          :model-value="scope"
          class="mt-0"
          hide-details
          @update:model-value="$emit('update:scope', $event)"
        >
          <v-radio
            label="All tracks, regardless of threshold"
            value="all"
          />
          <v-radio
            label="Above the current threshold (what the list shows)"
            value="above"
          />
          <v-radio
            label="Below the current threshold (hidden from the list)"
            value="below"
          />
        </v-radio-group>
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
          color="error"
          variant="text"
          @click="$emit('confirm')"
        >
          Delete
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
