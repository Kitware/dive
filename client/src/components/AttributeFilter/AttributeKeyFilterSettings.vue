<script lang="ts">
import {
  defineComponent, PropType,
} from 'vue';

import type { AttributeKeyFilter } from 'vue-media-annotator/use/AttributeTypes';
import TooltipBtn from '../TooltipButton.vue';

export default defineComponent({
  name: 'AttributeKeyFilterSettings',

  components: { TooltipBtn },

  props: {
    modelValue: {
      type: Object as PropType<AttributeKeyFilter>,
      required: true,
    },
    filterNames: {
      type: Array as PropType<string[]>,
      required: true,
    },
  },

  emits: ['update:modelValue'],
  setup(props, { emit }) {
    const updateField = (key: string, val: number | string) => {
      emit('update:modelValue', { ...props.modelValue, [key]: val });
    };
    return {
      /* methods */
      updateField,
    };
  },
});
</script>

<template>
  <v-card>
    <v-card-title> Key Filter Settings </v-card-title>
    <v-card-text>
      <v-row>
        <v-combobox
          v-model="modelValue.appliedTo"
          :items="filterNames"
          chips
          labels="Apply To"
          multiple
          solor
          clearable
          hint="Select Attributes this filter displays"
          persistent-hint
          closable-chips
        />
      </v-row>
    </v-card-text>
    <slot />
  </v-card>
</template>

<style scoped lang='scss'>
  .type-color-box {
    margin: 7px;
    margin-top: 4px;
    min-width: 15px;
    max-width: 15px;
    min-height: 15px;
    max-height: 15px;
  }
</style>
