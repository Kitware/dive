<script lang="ts">
import {
  defineComponent, PropType,
} from 'vue';

import {
  useTrackStyleManager,
} from 'vue-media-annotator/provides';

import PanelSubsection from 'dive-common/components/PanelSubsection.vue';

export default defineComponent({
  name: 'ConfidenceSubsection',
  components: {
    PanelSubsection,
  },
  props: {
    confidencePairs: {
      type: Array as PropType<[string, number][]>,
      required: true,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    userModified: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['set-type'],
  setup() {
    const typeStylingRef = useTrackStyleManager().typeStyling;
    // TODO:  Adding, Deleting, Editing Confidence Levels in this interface
    return {
      typeStylingRef,
    };
  },
});
</script>

<template>
  <panel-subsection>
    <template #header>
      <v-row
        class="align-center"
        no-gutters
      >
        <b>Confidence Pairs:</b>
        <v-spacer />
        <v-tooltip
          open-delay="200"
          location="bottom"
          max-width="200"
        >
          <template #activator="{ props }">
            <v-btn
              disabled
              variant="outlined"
              size="x-small"
              class="my-1"
              v-bind="props"
            >
              <v-icon size="small">
                mdi-plus
              </v-icon>
              Pair
            </v-btn>
          </template>
          <span>Add a new Confidence Pair</span>
        </v-tooltip>
      </v-row>
    </template>
    <template #scroll-section>
      <v-col class="pa-0">
        <span
          v-for="(pair, index) in confidencePairs"
          :key="index"
          style="font-size: 0.8em"
        >
          <v-row
            class="ma-0 align-center"
            density="compact"
          >
            <v-col cols="1">
              <div
                class="type-color-box"
                :style="{
                  backgroundColor: typeStylingRef.color(pair[0]),
                }"
              />
            </v-col>
            <v-col :cols="pair[1] !== 1 && !disabled ? '6' : '7'">
              {{ pair[0] }}
            </v-col>
            <v-spacer />
            <v-col
              cols="2"
              class="type-score flex-grow-0 mr-1"
            >
              {{ pair[1].toFixed(4) }}
            </v-col>
            <v-col v-if="userModified && index === 0" cols="1">
              <v-tooltip
                open-delay="200"
                location="bottom"
              >
                <template #activator="{ props }">
                  <v-icon
                    size="small"
                    color="orange"
                    class="ml-1"
                    v-bind="props"
                  >
                    mdi-pencil
                  </v-icon>
                </template>
                <span>This annotation has been modified by a user</span>
              </v-tooltip>
            </v-col>
            <v-col
              v-if="pair[1] !== 1 && !disabled"
              class="flex-grow-0"
              cols="1"
            >
              <v-tooltip
                open-delay="200"
                location="bottom"
              >
                <template #activator="{ props }">
                  <v-btn
                    size="x-small"
                    icon
                    v-bind="props"
                    @click="$emit('set-type', pair[0])"
                  >
                    <v-icon>mdi-check</v-icon>
                  </v-btn>
                </template>
                <span>Accept {{ pair[0] }} as correct type</span>
              </v-tooltip>
            </v-col>
          </v-row>
        </span>
      </v-col>
    </template>
  </panel-subsection>
</template>

<style lang="scss">
.type-color-box {
  min-width: 10px;
  max-width: 10px;
  min-height: 10px;
  max-height: 10px;
}
</style>
