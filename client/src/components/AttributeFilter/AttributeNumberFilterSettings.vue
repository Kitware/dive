<script lang="ts">
import {
  defineComponent, PropType,
} from 'vue';

import type { AttributeNumberFilter } from 'vue-media-annotator/use/AttributeTypes';
import TooltipBtn from '../TooltipButton.vue';

export default defineComponent({
  name: 'AttributeNumberFilterSettings',

  components: { TooltipBtn },

  props: {
    modelValue: {
      type: Object as PropType<AttributeNumberFilter>,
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
    const typeChange = () => {
      if (props.modelValue) {
        if (props.modelValue.type === 'top') {
          emit('update:modelValue', { ...props.modelValue, value: 10, range: [1, 50] });
        }
      }
    };
    return {
      /* methods */
      updateField,
      typeChange,
    };
  },
});
</script>

<template>
  <v-card>
    <v-card-title> Number Filter Settings </v-card-title>
    <v-card-text>
      <v-row no-gutters>
        <ul>
          <li>
            "range" - to set a slider range that can be
            filtered based on the comparison value
          </li>
          <li> "top" - filter to show the top X numerical values </li>
        </ul>

        <v-select
          v-model="modelValue.type"
          :items="['range', 'top']"
          label="Type"
          variant="outlined"
          @update:model-value="typeChange"
        />
      </v-row>
      <v-row>
        <v-combobox
          v-model="modelValue.appliedTo"
          :items="filterNames"
          chips
          labels="Apply To"
          multiple
          hint="Select Attributes this filter applies to"
          persistent-hint
          variant="outlined"
          closable-chips
          class="mb-2"
        />
      </v-row>
      <div v-if="modelValue.type === 'range'">
        <v-row class="pb-3">
          <v-select
            v-model="modelValue.comp"
            :items="['>', '<', '>=', '<=']"
            label="Comparison"
            :hint="`Show values that are ${modelValue.comp} the filter value`"
            persistent-hint
            variant="outlined"
          />
        </v-row>
        <v-row class="pt-2">
          <v-text-field
            v-model.number="modelValue.range[0]"
            hide-details
            density="compact"
            variant="outlined"
            :step="modelValue.range[0] > 1 ? 1 : 0.01"
            type="number"
            label="Lower"
            :max="modelValue.range[1]"
            hint="Lower limit for slider"
            persistent-hint
          />
          <v-text-field
            v-model.number="modelValue.range[1]"
            density="compact"
            variant="outlined"
            :step="modelValue.range[1] > 1 ? 1 : 0.01"
            type="number"
            label="Upper"
            :min="modelValue.range[0]"
            hint="Upper limit for slider"
            persistent-hint
          />
        </v-row>
      </div>
      <div v-else-if="modelValue.type === 'top'">
        <v-text-field
          v-model.number="modelValue.value"
          variant="outlined"
          density="compact"
          :step="1"
          type="number"
          label="Top X items"
          :min="1"
          persistent-hint
        />
      </div>
    </v-card-text>
    <slot />
  </v-card>
</template>

<style scoped lang='scss'>
</style>
