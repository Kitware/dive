<script lang="ts">
import {
  computed, defineComponent, onBeforeMount, ref,
} from 'vue';
import { isAxiosError } from 'axios';
import { putMaxTrainingHours } from 'platform/web-girder/api/configuration.service';
import { useConfig } from 'platform/web-girder/store/useConfig';

/** Hours as a number, null for no maximum (empty), or undefined when invalid. */
export function parseMaxTrainingHours(value: string | number | null): number | null | undefined {
  if (value === null || value === '') return null;
  const hours = Number(value);
  return hours > 0 && Number.isFinite(hours) ? hours : undefined;
}

export default defineComponent({
  name: 'AdminTrainingLimit',
  setup() {
    const { maxTrainingHours, loadConfig, setMaxTrainingHours } = useConfig();
    const hours = ref<string | number | null>('');
    const loaded = ref(false);
    const saving = ref(false);
    const saved = ref(false);
    const error = ref('');

    const parsed = computed(() => parseMaxTrainingHours(hours.value));
    const rules = [
      (value: string | number | null) => parseMaxTrainingHours(value) !== undefined
        || 'Enter a number of hours, or leave empty for no maximum',
    ];

    function message(err: unknown) {
      return isAxiosError(err) ? (err.response?.data?.message || err.message) : String(err);
    }

    onBeforeMount(async () => {
      try {
        await loadConfig();
        hours.value = maxTrainingHours.value ?? '';
        loaded.value = true;
      } catch (err) {
        // Saving stays off: an unloaded field looks like "no maximum"
        error.value = message(err);
      }
    });

    async function save() {
      if (!loaded.value || parsed.value === undefined) return;
      saving.value = true;
      saved.value = false;
      error.value = '';
      try {
        const { data } = await putMaxTrainingHours(parsed.value);
        setMaxTrainingHours(data.maxTrainingHours);
        hours.value = data.maxTrainingHours ?? '';
        saved.value = true;
      } catch (err) {
        error.value = message(err);
      } finally {
        saving.value = false;
      }
    }

    return {
      hours, rules, parsed, loaded, saving, saved, error, save,
    };
  },
});
</script>

<template>
  <v-card
    class="mb-4"
    data-testid="admin-training-limit"
  >
    <v-card-title> Maximum Training Time </v-card-title>
    <v-card-text>
      <p class="mb-4">
        A training job that reaches this limit stops and keeps the best model so
        far. Users can enter a shorter limit when they start training. Changes
        apply to newly submitted jobs.
      </p>
      <v-text-field
        v-model="hours"
        :rules="rules"
        :disabled="!loaded"
        type="number"
        min="0"
        step="any"
        label="Maximum hours"
        hint="120 hours is 5 days. Leave empty for no maximum."
        persistent-hint
        variant="outlined"
        density="compact"
        clearable
        style="max-width: 400px"
        @update:model-value="saved = false"
      />
      <v-alert
        v-if="saved"
        type="success"
        density="compact"
        class="mt-4"
      >
        Maximum training time saved.
      </v-alert>
      <v-alert
        v-if="error"
        type="error"
        density="compact"
        class="mt-4"
      >
        {{ error }}
      </v-alert>
    </v-card-text>
    <v-card-actions>
      <v-spacer />
      <v-btn
        color="primary"
        :loading="saving"
        :disabled="!loaded || parsed === undefined"
        @click="save"
      >
        Save Maximum
      </v-btn>
    </v-card-actions>
  </v-card>
</template>
