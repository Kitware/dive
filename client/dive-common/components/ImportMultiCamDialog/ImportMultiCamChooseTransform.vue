<!--
  Optional per-camera transform/registration file picker with clear and open
  actions. Shown for cameras after the first; the desktop backend or the web
  upload flow parses the file at import time and seeds the dataset's saved
  camera registration (the same registration the in-app panel edits and the
  Align button applies). Accepts a DIVE registration .json.
-->
<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  props: {
    transformFile: String,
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
      label="Transform file (.json)"
      :placeholder="`Transform mapping the first camera to ${cameraName}`"
      hint="Optional: DIVE registration .json"
      persistent-hint
      variant="outlined"
      density="compact"
      clearable
      :model-value="transformFile"
      class="mr-3"
      @click:clear="$emit('clear')"
    />
    <v-btn
      color="primary"
      @click="$emit('open')"
    >
      Open
      <v-icon class="ml-2">
        mdi-matrix
      </v-icon>
    </v-btn>
  </v-row>
</template>
