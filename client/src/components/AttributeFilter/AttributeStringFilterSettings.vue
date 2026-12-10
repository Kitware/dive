<script lang="ts">
import {
  defineComponent, PropType,
} from 'vue';

import type { AttributeStringFilter } from 'vue-media-annotator/use/AttributeTypes';
import TooltipBtn from '../TooltipButton.vue';

export default defineComponent({
  name: 'AttributeStringFilterSettings',

  components: { TooltipBtn },

  props: {
    modelValue: {
      type: Object as PropType<AttributeStringFilter>,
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
    <v-card-title> Number Filter Settings </v-card-title>
    <v-card-text>
      <v-row>
        <v-combobox
          v-model="modelValue.appliedTo"
          :items="filterNames"
          chips
          labels="Apply To"
          multiple
          variant="outlined"
          hint="Select Attributes this filter applies to"
          persistent-hint
          closable-chips
          clearable
        />
      </v-row>
      <div>
        <v-row>
          <v-select
            v-model="modelValue.comp"
            :items="['=', '≠', 'contains', 'starts']"
            label="Comparison"
            variant="outlined"
          />
        </v-row>
        <v-row>
          <v-combobox
            v-model="modelValue.value"
            chips
            labels="Values"
            multiple
            solor
            closable-chips
            hint="List of  the filter will match"
            persistent-hint
            clearable
          />
        </v-row>
      </div>
    </v-card-text>
    <slot />
  </v-card>
</template>

<style scoped lang='scss'>
</style>
