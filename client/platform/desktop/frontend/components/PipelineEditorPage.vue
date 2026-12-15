<script setup lang="ts">
import { computed, onBeforeMount, ref } from 'vue';
import { useRoute } from 'vue-router';
import { Pipe, Pipelines, useApi } from 'dive-common/apispec';
import pipelineTypeDisplay from 'dive-common/pipelineTypeDisplay';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import NavigationBar from './NavigationBar.vue';
import PipelineEditor from './PipelineEditor.vue';

const { getPipelineList } = useApi();
const { prompt } = usePrompt();
const route = useRoute();

const pipelines = ref({} as Pipelines);
const selected = ref<Pipe | null>(null);
const search = ref('');
const dirty = ref(false);
const error = ref('');

const pipeId = (pipe: Pipe) => `${pipe.type}:${pipe.pipe}`;

const groups = computed(() => {
  const needle = search.value.trim().toLowerCase();
  return Object.keys(pipelines.value)
    // The user's own pipelines first, then the shipped ones by category.
    .sort((a, b) => Number(b === 'trained') - Number(a === 'trained') || a.localeCompare(b))
    .map((type) => ({
      type,
      label: type === 'trained' ? 'Your pipelines' : pipelineTypeDisplay(type),
      pipes: pipelines.value[type].pipes
        .filter((pipe) => !needle || `${pipe.name} ${pipe.pipe}`.toLowerCase().includes(needle))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.pipes.length > 0);
});

async function refresh() {
  try {
    pipelines.value = await getPipelineList();
  } catch (err) {
    error.value = String(err);
  }
}

function find(type: string, pipe: string): Pipe | null {
  return pipelines.value[type]?.pipes.find((candidate) => candidate.pipe === pipe) ?? null;
}

async function select(pipe: Pipe) {
  if (selected.value && pipeId(selected.value) === pipeId(pipe)) return;
  if (dirty.value) {
    const leave = await prompt({
      title: 'Discard unsaved changes?',
      text: `Your edits to "${selected.value?.name}" have not been saved.`,
      positiveButton: 'Discard',
      negativeButton: 'Keep editing',
      confirm: true,
    });
    if (!leave) return;
  }
  dirty.value = false;
  selected.value = pipe;
}

async function onCreated(pipe: Pipe) {
  await refresh();
  dirty.value = false;
  selected.value = find(pipe.type, pipe.pipe) ?? pipe;
}

onBeforeMount(async () => {
  await refresh();
  const { type, pipe } = route.query;
  if (typeof type === 'string' && typeof pipe === 'string') {
    selected.value = find(type, pipe);
  }
});
</script>

<template>
  <v-main>
    <navigation-bar />
    <v-container fluid>
      <v-alert v-if="error" type="error" density="compact">
        {{ error }}
      </v-alert>
      <v-row>
        <v-col cols="12" sm="4" lg="3">
          <v-card border>
            <v-card-title class="pb-0">
              Edit pipelines
            </v-card-title>
            <v-card-text class="pb-0">
              <v-text-field
                v-model="search"
                label="Search pipelines"
                prepend-inner-icon="mdi-magnify"
                clearable
                variant="outlined"
                density="compact"
                hide-details
              />
            </v-card-text>
            <v-list density="compact" class="pipeline-list">
              <template
                v-for="group in groups"
                :key="`header-${group.type}`"
              >
                <v-list-subheader class="text-capitalize">
                  {{ group.label }}
                </v-list-subheader>
                <v-list-item
                  v-for="pipe in group.pipes"
                  :key="`${group.type}:${pipe.pipe}`"
                  :active="!!selected && selected.type === pipe.type && selected.pipe === pipe.pipe"
                  color="primary"
                  @click="select(pipe)"
                >
                  <v-list-item-title>{{ pipe.name }}</v-list-item-title>
                </v-list-item>
              </template>
              <v-list-item v-if="!groups.length">
                <v-list-item-title class="text-medium-emphasis">
                  No pipelines found
                </v-list-item-title>
              </v-list-item>
            </v-list>
          </v-card>
        </v-col>
        <v-col cols="12" sm="8" lg="9">
          <pipeline-editor
            v-if="selected"
            :pipe="selected"
            @created="onCreated"
            @dirty="dirty = $event"
          />
          <v-card v-else border class="pa-6 text-medium-emphasis">
            <p class="text-headline-small">
              Choose a pipeline to edit
            </p>
            <p>
              Adjust thresholds and other settings, add a tracker to a detector, or add a
              classifier that re-scores its detections.
            </p>
            <p class="mb-0">
              Edits can be saved over the pipeline (the original is kept and can be restored) or
              as a new pipeline of your own.
            </p>
          </v-card>
        </v-col>
      </v-row>
    </v-container>
  </v-main>
</template>

<style lang="scss" scoped>
.pipeline-list {
  max-height: calc(100vh - 220px);
  overflow-y: auto;
}
</style>
