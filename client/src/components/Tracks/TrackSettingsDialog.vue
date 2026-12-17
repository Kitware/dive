<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'TrackSettingsDialog',
  props: {
    modelValue: { type: Boolean, required: true },
  },
  emits: ['update:modelValue'],
});
</script>

<template>
  <div data-testid="tracklist-settings" class="d-inline-block">
    <v-tooltip
      open-delay="100"
      location="bottom"
    >
      <template #activator="{ props }">
        <v-btn
          data-testid="tracklist-settings-btn"
          icon
          size="small"
          class="mr-2"
          v-bind="props"
          @click="$emit('update:modelValue', true)"
        >
          <v-icon
            size="small"
            :color="modelValue ? 'accent' : 'default'"
          >
            mdi-cog
          </v-icon>
        </v-btn>
      </template>
      <span>Track settings</span>
    </v-tooltip>
    <v-dialog
      :model-value="modelValue"
      max-width="680"
      scrollable
      @update:model-value="$emit('update:modelValue', $event)"
    >
      <v-card data-testid="tracklist-settings-dialog">
        <v-card-title data-testid="tracklist-settings-title" class="text-title-large d-flex align-center">
          Track Settings
          <v-spacer />
          <v-btn
            icon
            @click="$emit('update:modelValue', false)"
          >
            <v-icon>mdi-close</v-icon>
          </v-btn>
        </v-card-title>
        <v-divider />
        <v-card-text
          data-testid="tracklist-settings-content"
          class="pt-4"
          style="max-height: 75vh;"
        >
          <slot v-if="modelValue" />
        </v-card-text>
        <v-divider />
        <v-card-actions data-testid="tracklist-settings-actions">
          <v-spacer />
          <v-btn
            variant="text"
            @click="$emit('update:modelValue', false)"
          >
            Close
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>
