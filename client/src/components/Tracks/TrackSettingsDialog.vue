<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'TrackSettingsDialog',
  props: {
    value: { type: Boolean, required: true },
  },
  emits: ['input'],
});
</script>

<template>
  <div data-testid="tracklist-settings" class="d-inline-block">
    <v-tooltip
      open-delay="100"
      location="bottom"
    >
      <template #activator="{ on }">
        <v-btn
          data-testid="tracklist-settings-btn"
          icon
          size="small"
          class="mr-2"
          v-on="on"
          @click="$emit('input', true)"
        >
          <v-icon
            size="small"
            :color="value ? 'accent' : 'default'"
          >
            mdi-cog
          </v-icon>
        </v-btn>
      </template>
      <span>Track settings</span>
    </v-tooltip>
    <v-dialog
      :model-value="value"
      max-width="680"
      scrollable
      @update:model-value="$emit('input', $event)"
    >
      <v-card data-testid="tracklist-settings-dialog">
        <v-card-title data-testid="tracklist-settings-title" class="text-title-large">
          Track Settings
          <v-spacer />
          <v-btn
            icon
            @click="$emit('input', false)"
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
          <slot v-if="value" />
        </v-card-text>
        <v-divider />
        <v-card-actions data-testid="tracklist-settings-actions">
          <v-spacer />
          <v-btn
            variant="text"
            @click="$emit('input', false)"
          >
            Close
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>
