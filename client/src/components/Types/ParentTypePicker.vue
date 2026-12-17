<script lang="ts">
import {
  computed, defineComponent, PropType, ref, toRef, watch,
} from 'vue';
import { compareTypeNames } from 'dive-common/typeHierarchy';

const MAX_PARENT_OPTIONS = 50;

export default defineComponent({
  name: 'ParentTypePicker',

  props: {
    modelValue: {
      type: String as PropType<string | null>,
      default: null,
    },
    allTypes: {
      type: Array as PropType<string[]>,
      required: true,
    },
    excludedTypes: {
      type: Array as PropType<string[]>,
      required: true,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    errorMessage: {
      type: String,
      default: '',
    },
  },

  emits: ['search-valid', 'update:modelValue'],
  setup(props, { emit }) {
    const search = ref<string | undefined>(props.modelValue ?? undefined);
    watch(toRef(props, 'modelValue'), (value) => { search.value = value ?? undefined; });

    const query = computed(() => {
      const text = search.value ?? '';
      return text === props.modelValue ? '' : text;
    });
    const searchValid = computed(() => query.value === '');
    watch(searchValid, (valid) => emit('search-valid', valid), {
      immediate: true,
      flush: 'sync',
    });

    const options = computed(() => {
      const excluded = new Set(props.excludedTypes);
      const lowerQuery = query.value.toLowerCase();
      const prefixMatches: string[] = [];
      const substringMatches: string[] = [];
      props.allTypes.forEach((type) => {
        if (excluded.has(type)) {
          return;
        }
        const candidate = type.toLowerCase();
        if (candidate.startsWith(lowerQuery)) {
          prefixMatches.push(type);
        } else if (candidate.includes(lowerQuery)) {
          substringMatches.push(type);
        }
      });
      prefixMatches.sort(compareTypeNames);
      substringMatches.sort(compareTypeNames);

      const currentParent = props.modelValue;
      const matches = [...prefixMatches, ...substringMatches]
        .filter((type) => type !== currentParent);
      if (currentParent !== null && !excluded.has(currentParent)) {
        matches.unshift(currentParent);
      }
      return matches.slice(0, MAX_PARENT_OPTIONS);
    });

    return { search, searchValid, options };
  },
});
</script>

<template>
  <v-autocomplete
    v-model:search="search"
    :model-value="modelValue"
    :items="options"
    no-filter
    :disabled="disabled"
    label="Parent Type"
    placeholder="Top level"
    hint="Select the immediate parent. Clear to make this type top-level."
    no-data-text="No matching type. Add it from Type Settings first."
    :error-messages="searchValid
      ? errorMessage
      : 'Select an existing type from the list, or clear the field.'"
    clearable
    auto-select-first
    persistent-hint
    @update:model-value="$emit('update:modelValue', $event)"
  />
</template>
