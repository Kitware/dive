<script lang="ts">
import { defineComponent, onBeforeMount, ref } from 'vue';
import { isAxiosError } from 'axios';
import {
  getGroups, getUploadedPipelinesGroup, putUploadedPipelinesGroup,
} from 'platform/web-girder/api/configuration.service';

export default defineComponent({
  name: 'AdminUploadedPipelines',
  setup() {
    const groups = ref<{ _id: string; name: string }[]>([]);
    const groupId = ref<string | null>(null);
    const loaded = ref(false);
    const saving = ref(false);
    const saved = ref(false);
    const error = ref('');

    function message(err: unknown) {
      return isAxiosError(err) ? (err.response?.data?.message || err.message) : String(err);
    }

    onBeforeMount(async () => {
      try {
        const [available, current] = await Promise.all([getGroups(), getUploadedPipelinesGroup()]);
        groups.value = available.data;
        groupId.value = current.data.groupId;
        loaded.value = true;
      } catch (err) {
        // Saving stays off: an unloaded field looks like "nobody"
        error.value = message(err);
      }
    });

    async function save() {
      if (!loaded.value) return;
      saving.value = true;
      saved.value = false;
      error.value = '';
      try {
        // A cleared field is undefined or null
        const { data } = await putUploadedPipelinesGroup(groupId.value || null);
        groupId.value = data.groupId;
        saved.value = true;
      } catch (err) {
        error.value = message(err);
      } finally {
        saving.value = false;
      }
    }

    return {
      groups, groupId, loaded, saving, saved, error, save,
    };
  },
});
</script>

<template>
  <v-card
    class="mb-4"
    data-testid="admin-uploaded-pipelines"
  >
    <v-card-title> Uploaded Pipelines </v-card-title>
    <v-card-text>
      <p class="mb-4">
        A pipeline can run any code on the workers. Everyone can run installed
        pipelines and models trained on this server, but only members of this
        group can import models and run, train from or convert uploaded ones.
        Administrators need to be members too. Anyone who manages the group can
        add members.
      </p>
      <v-autocomplete
        v-model="groupId"
        :items="groups"
        :disabled="!loaded"
        item-title="name"
        item-value="_id"
        label="Group"
        hint="Leave empty to let nobody run uploaded pipelines."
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
        Uploaded pipelines group saved.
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
        :disabled="!loaded"
        @click="save"
      >
        Save Group
      </v-btn>
    </v-card-actions>
  </v-card>
</template>
