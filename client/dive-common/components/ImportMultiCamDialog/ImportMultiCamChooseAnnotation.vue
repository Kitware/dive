<!-- Optional per-camera annotation (track) file picker with clear and open actions. -->
<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  props: {
    trackFile: String,
    cameraName: String,
  },
  emits: ['clear', 'open'],
});
</script>

<template>
  <v-row
    class="align-center"
    no-gutters
  >
    <v-text-field
      label="Annotation File"
      :placeholder="`Annotation File (${cameraName})`"
      variant="outlined"
      density="compact"
      hide-details
      clearable
      :model-value="trackFile"
      class="mr-3"
      @click:clear="$emit('clear')"
    />
    <v-btn
      color="primary"
      @click="$emit('open')"
    >
      Open
      <v-icon class="ml-2">
        mdi-file-table
      </v-icon>
    </v-btn>
  </v-row>
</template>
