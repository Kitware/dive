<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  props: {
    value: {
      type: Boolean,
      default: false,
    },
    loading: {
      type: Boolean,
      default: false,
    },
    message: {
      type: String,
      default: '',
    },
    error: {
      type: String,
      default: '',
    },
  },
  emits: ['close'],
});
</script>

<template>
  <v-dialog
    :model-value="value"
    max-width="400"
    @update:model-value="!$event && $emit('close')"
  >
    <v-card data-testid="dialog-job-launch" border>
      <v-card-title>
        Job Launch
      </v-card-title>
      <v-card-text
        class="d-flex justify-center"
      >
        <v-progress-circular
          v-if="loading"
          indeterminate
          size="60"
          width="9"
          color="primary"
        />
        <v-alert
          v-else-if="error"
          density="compact"
          type="error"
        >
          {{ error }}
        </v-alert>
        <v-alert
          v-else-if="message"
          density="compact"
          type="success"
        >
          {{ message }}
        </v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          :to="{ name: 'jobs' }"
          variant="flat"
        >
          View All Jobs
          <v-icon class="pl-1">
            mdi-format-list-checks
          </v-icon>
        </v-btn>
        <v-btn
          :color="error ? 'error' : 'primary'"
          :disabled="loading"
          @click="$emit('close')"
        >
          {{ error ? 'OK' : 'Done' }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
