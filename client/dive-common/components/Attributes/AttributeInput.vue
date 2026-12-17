<script lang="ts">
import {
  computed,
  defineComponent,
  ref,
  PropType,
  onMounted,
  watch,
} from 'vue';
import { NumericAttributeEditorOptions, StringAttributeEditorOptions } from 'vue-media-annotator/use/AttributeTypes';

let attributeInputUidCounter = 0;

export default defineComponent({
  props: {
    name: {
      type: String,
      required: true,
    },
    value: {
      type: [String, Boolean, Number] as PropType<string|boolean|number|null>,
      default: null,
    },
    datatype: {
      type: String as PropType<'boolean'|'number'|'text'>,
      required: true,
    },
    values: {
      type: Array as PropType<string[]>,
      default: () => [],
    },
    focus: {
      type: Boolean,
      default: false,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    typeSettings: {
      type: Object as PropType<null | NumericAttributeEditorOptions | StringAttributeEditorOptions>,
      default: null,
    },
  },
  emits: ['change'],
  setup(props, { emit }) {
    attributeInputUidCounter += 1;
    const uid = attributeInputUidCounter;
    const tempVal = ref(props.value as null | boolean | number | string);
    const inputBoxRef = ref(undefined as undefined | HTMLInputElement);
    const numberValue = computed(() => (
      typeof props.value === 'number' ? props.value : undefined));
    const sliderConfig = computed(() => {
      const { typeSettings } = props;
      const range = (
        typeSettings && 'range' in typeSettings && typeSettings.range
      ) ? typeSettings.range : [0, 1];
      const steps = (
        typeSettings && 'steps' in typeSettings && typeSettings.steps
      ) ? typeSettings.steps : (range[1] - range[0]) / 2.0;
      return { range, steps };
    });
    const boolOpts = [
      { text: '', value: undefined },
      { text: 'true', value: true },
      { text: 'false', value: false },
    ];
    if (props.datatype === 'text') {
      watch(() => props.value, (newVal) => {
        tempVal.value = newVal;
      });
    }
    onMounted(() => {
      if (props.focus && inputBoxRef.value) {
        inputBoxRef.value.focus();
      }
    });

    function blurType(e: KeyboardEvent) {
      const target = (e.target as HTMLInputElement);
      // Datalist needs to reset if we blur on no input
      if (props.values && props.values.length && target.value === '') {
        tempVal.value = props.value;
      }
      target.blur();
    }
    function onFocus() {
      if (props.values && props.values.length) {
        tempVal.value = null;
      } else if (props.values && !props.values.length && inputBoxRef.value) {
        inputBoxRef.value.select();
      }
    }
    function onInputKeyEvent(e: KeyboardEvent) {
      switch (e.code) {
        case 'Escape':
        case 'Enter':
          blurType(e);
          break;
        default:
          break;
      }
    }

    function change(event: Event): void {
      const target = event.target as HTMLInputElement | HTMLSelectElement;
      const { name } = props;
      const value = target.value.trim();
      if (value) {
        emit('change', { name, value });
      } else {
        emit('change', { name, value: undefined });
      }
      target.blur();
    }
    function sliderChange(num: number) {
      const { name } = props;
      emit('change', { name, value: num });
    }

    return {
      uid,
      inputBoxRef,
      tempVal,
      numberValue,
      sliderConfig,
      boolOpts,
      blurType,
      onFocus,
      onInputKeyEvent,
      change,
      sliderChange,
    };
  },
});
</script>

<template>
  <div>
    <datalist
      v-if="datatype === 'text' && values && values.length"
      :id="`optionsList_${uid}`"
      :disabled="disabled"
    >
      <option
        v-for="type in [' ', ...values]"
        :key="type"
        :value="type"
      >
        {{ type }}
      </option>
    </datalist>

    <input
      v-if="datatype === 'text'"
      ref="inputBoxRef"
      v-model="tempVal"
      type="text"
      :disabled="disabled"
      :list="`optionsList_${uid}`"
      class="input-box"
      @change="change"
      @focus="onFocus"
      @keydown="onInputKeyEvent"
    >
    <input
      v-else-if="datatype === 'number' && (!typeSettings || typeSettings.type === 'combo')"
      ref="inputBoxRef"
      :label="datatype"
      :value="numberValue"
      :disabled="disabled"
      :step="(numberValue ?? 0) <= 1 ? .01 : 1"
      class="input-box"
      type="number"
      @change="change"
      @keydown="onInputKeyEvent"
    >
    <div
      v-else-if="datatype === 'number' && (typeSettings && typeSettings.type === 'slider')"
    >
      <div class="slider-label">
        {{ value }}
      </div>
      <v-slider
        :model-value="numberValue"
        :step="sliderConfig.steps"
        :min="sliderConfig.range[0]"
        :max="sliderConfig.range[1]"
        density="compact"
        class="attribute-slider"
        @update:model-value="sliderChange"
      />
    </div>
    <select
      v-else-if="datatype === 'boolean'"
      ref="inputBoxRef"
      :label="datatype"
      :disabled="disabled"
      :value="value"
      class="input-box select-input"
      @change="change"
      @keydown="onInputKeyEvent"
    >
      <option
        v-for="(item, index) in boolOpts"
        :key="index"
        :value="item.value"
      >
        {{ item.text }}
      </option>
    </select>
  </div>
</template>

<style scoped lang="scss">
  .input-box {
    border: 1px solid rgba(255, 255, 255, 0.15);
    border-radius: 4px;
    padding: 0 6px;
    width: 110px;
    color: white;
  }
  .select-input {
    width: 110px;
    background-color: #1e1e1e;
    appearance: menulist;
  }
    .attribute-slider {
    font-size: 12px !important;
    padding: 0;
    margin: 0;
    max-height:35px;
    overflow:hidden;
  }
  .slider-label {
    margin: auto;
    text-align: center;
    width: 100%;
  }
</style>
