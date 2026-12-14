<script lang="ts">
import {
  computed, defineComponent, onBeforeUnmount, PropType, reactive, toRef, unref, watch,
} from 'vue';

import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { TypeHierarchyError } from 'dive-common/typeHierarchy';

import TrackFilterControls from '../../TrackFilterControls';
import BaseFilterControls from '../../BaseFilterControls';
import type Group from '../../Group';
import type StyleManager from '../../StyleManager';
import type Track from '../../track';
import { useReadOnlyMode } from '../../provides';
import ParentTypePicker from './ParentTypePicker.vue';

export default defineComponent({
  name: 'TypeEditor',

  components: { ParentTypePicker },

  props: {
    selectedType: {
      type: String,
      required: true,
    },
    /**
     * When omitted, the editor only updates StyleManager (rename/delete style
     * keys) and does not touch annotation type lists. Used by SavedStylesEditor.
     */
    filterControls: {
      type: Object as PropType<BaseFilterControls<Track | Group>>,
      default: undefined,
    },
    styleManager: {
      type: Object as PropType<StyleManager>,
      required: true,
    },
    group: {
      type: Boolean,
      default: false,
    },
    /** When true, Delete removes the style override rather than an empty type. */
    styleOnly: {
      type: Boolean,
      default: false,
    },
  },

  emits: ['close'],

  setup(props, { emit }) {
    const trackFilters = computed(() => (
      props.filterControls instanceof TrackFilterControls ? props.filterControls : undefined
    ));
    const isStyleOnly = computed(() => props.styleOnly || !props.filterControls);
    const showParentType = computed(() => (
      !props.group && !isStyleOnly.value && trackFilters.value !== undefined
    ));
    const usedTypesRef = computed(() => props.filterControls?.usedTypes.value ?? []);
    const readOnlyMode = useReadOnlyMode();
    const { prompt } = usePrompt();
    let active = true;
    onBeforeUnmount(() => {
      active = false;
    });

    const data = reactive({
      selectedColor: '',
      selectedType: '',
      editingType: '',
      editingParent: null as string | null,
      parentSearchValid: true,
      editingColor: '',
      editingThickness: 5,
      editingFill: false,
      editingOpacity: 1.0,
      editingShowLabel: true,
      editingShowConfidence: true,
      valid: true,
      definitionError: '',
    });

    const definitionValidation = computed(() => {
      const controls = trackFilters.value;
      if (!controls || !data.editingType.trim() || !data.parentSearchValid) {
        return undefined;
      }
      return controls.validateTypeDefinition({
        currentType: data.selectedType,
        newType: data.editingType,
        parent: data.editingParent ?? undefined,
      });
    });
    const nameDefinitionError = computed(() => (
      definitionValidation.value?.field === 'name'
        ? `Type hierarchy is invalid: ${definitionValidation.value.reason}.`
        : ''
    ));
    const parentDefinitionError = computed(() => (
      definitionValidation.value?.field === 'parent'
        ? `Type hierarchy is invalid: ${definitionValidation.value.reason}.`
        : ''
    ));
    const saveDisabled = computed(() => (
      !data.valid || !data.parentSearchValid
      || nameDefinitionError.value !== '' || parentDefinitionError.value !== ''
    ));

    const currentStyleValue = () => ({
      color: data.editingColor,
      strokeWidth: data.editingThickness,
      fill: data.editingFill,
      opacity: data.editingOpacity,
      showLabel: data.editingShowLabel,
      showConfidence: data.editingShowConfidence,
    });
    let styleSnapshot = currentStyleValue();

    function acceptChanges() {
      if (saveDisabled.value) {
        return;
      }
      data.definitionError = '';
      if (isStyleOnly.value) {
        if (data.editingType !== data.selectedType) {
          props.styleManager.renameTypeStyle(data.selectedType, data.editingType);
        }
      } else if (trackFilters.value) {
        try {
          trackFilters.value.updateTypeDefinition({
            currentType: data.selectedType,
            newType: data.editingType,
            parent: data.editingParent ?? undefined,
          });
        } catch (error) {
          if (error instanceof TypeHierarchyError) {
            data.definitionError = `Type hierarchy is invalid: ${error.reason}. No type changes were applied.`;
            return;
          }
          throw error;
        }
      } else if (props.filterControls && data.editingType !== data.selectedType) {
        props.filterControls.updateTypeName({
          currentType: data.selectedType,
          newType: data.editingType,
        });
      }
      const styleValue = currentStyleValue();
      const styleChanged = Object.entries(styleValue).some(
        ([key, value]) => styleSnapshot[key as keyof typeof styleSnapshot] !== value,
      );
      if (styleChanged && trackFilters.value) {
        trackFilters.value.importTypes([data.editingType], false);
      }
      props.styleManager.updateTypeStyle({ type: data.editingType, value: styleValue });
      emit('close');
    }

    async function clickDeleteType(type: string) {
      if (isStyleOnly.value) {
        const result = await prompt({
          title: 'Confirm',
          text: `Do you want to delete the saved style for "${type}"?`,
          confirm: true,
        });
        if (result && active) {
          props.styleManager.deleteTypeStyle(type);
          emit('close');
        }
        return;
      }
      const hierarchy = trackFilters.value?.typeHierarchy.value;
      const hasChildren = hierarchy
        ? Object.values(hierarchy).some((parent) => parent === type)
        : false;
      let text = `Delete the unused type "${type}"?`;
      if (hasChildren) {
        const parent = hierarchy?.[type];
        text = parent
          ? `Remove "${type}" from the hierarchy? Its children will move under "${parent}". Stored annotations will not be changed.`
          : `Remove "${type}" from the hierarchy? Its children will become top-level types. Stored annotations will not be changed.`;
      }
      const result = await prompt({
        title: 'Confirm',
        text,
        confirm: true,
      });
      if (result && active && props.filterControls) {
        if (props.filterControls.deleteType(type)) {
          emit('close');
        }
      }
    }

    function init() {
      data.selectedType = props.selectedType;
      data.editingType = props.selectedType;
      data.editingParent = trackFilters.value?.typeHierarchy.value?.[props.selectedType] ?? null;
      data.parentSearchValid = true;
      const typeStyling = props.styleManager.typeStyling.value;
      data.editingColor = typeStyling.color(props.selectedType);
      data.editingThickness = typeStyling.strokeWidth(props.selectedType);
      data.editingFill = typeStyling.fill(props.selectedType);
      data.editingOpacity = typeStyling.opacity(props.selectedType);
      const labelSettings = typeStyling.labelSettings(props.selectedType);
      data.editingShowConfidence = labelSettings.showConfidence;
      data.editingShowLabel = labelSettings.showLabel;
      data.definitionError = '';
      styleSnapshot = currentStyleValue();
    }
    watch(toRef(props, 'selectedType'), init);
    init();

    const nameRules = [(val: string) => !!val?.trim() || 'Name is required'];
    const thicknessRules = [(val: number) => val >= 0 || 'Must be >= 0'];

    return {
      data,
      isStyleOnly,
      showParentType,
      readOnlyMode,
      parentTypes: computed(() => trackFilters.value?.allTypes.value ?? []),
      nameDefinitionError,
      parentDefinitionError,
      saveDisabled,
      acceptChanges,
      clickDeleteType,
      nameRules,
      thicknessRules,
      deleteBlocked: computed(() => (
        unref(usedTypesRef).includes(data.selectedType)
        || (trackFilters.value?.typeInUseOnAnyCamera(data.selectedType) ?? false)
      )),
    };
  },
});
</script>

<template>
  <div
    data-testid="typelist-editor"
    class="type-edit"
  >
    <v-card>
      <v-card-title data-testid="typelist-editor-title" class="d-flex align-center">
        {{ isStyleOnly ? 'Editing Style' : 'Editing Type' }}
        <v-spacer />
        <v-btn
          icon
          size="small"
          color="white"
          variant="text"
          @click="$emit('close')"
        >
          <v-icon
            size="small"
          >
            mdi-close
          </v-icon>
        </v-btn>
      </v-card-title>
      <v-card-subtitle class="my-0 py-0">
        {{ data.selectedType }}
      </v-card-subtitle>
      <v-card-text>
        <v-alert
          v-if="data.definitionError"
          type="error"
          density="compact"
        >
          {{ data.definitionError }}
        </v-alert>
        <v-form v-model="data.valid">
          <v-row>
            <v-col clas="py-0" data-testid="typelist-editor-name">
              <v-text-field
                v-model="data.editingType"
                :disabled="readOnlyMode"
                :rules="nameRules"
                :error-messages="nameDefinitionError"
                :label="readOnlyMode
                  ? 'Type Name (disabled in ReadOnly Mode)'
                  : (isStyleOnly ? 'Style Name' : 'Type Name')"
                hide-details="auto"
              />
            </v-col>
          </v-row>
          <v-row v-if="showParentType">
            <v-col>
              <ParentTypePicker
                :key="data.selectedType"
                v-model="data.editingParent"
                data-testid="typelist-editor-parent"
                :all-types="parentTypes"
                :excluded-types="[data.selectedType, data.editingType]"
                :disabled="readOnlyMode"
                :error-message="parentDefinitionError"
                @search-valid="data.parentSearchValid = $event"
              />
            </v-col>
          </v-row>
          <v-row v-if="!group">
            <v-col>
              <v-checkbox
                v-model="data.editingShowLabel"
                class="type-editor-checkbox"
                label="Show Label"
                density="compact"
                hide-details
              />
              <v-checkbox
                v-model="data.editingShowConfidence"
                class="type-editor-checkbox"
                label="Show Confidence"
                density="compact"
                hide-details
              />
            </v-col>
          </v-row>

          <v-row class="align-center">
            <v-col data-testid="typelist-editor-thickness">
              <v-text-field
                v-model="data.editingThickness"
                type="number"
                :rules="thicknessRules"
                required
                hide-details
                label="Box Border Thickness"
              />
            </v-col>
            <v-col>
              <v-checkbox
                v-model="data.editingFill"
                label="Fill"
                density="compact"
                hint="Toggle Box Shading"
                persistent-hint
              />
            </v-col>
          </v-row>
          <v-row>
            <v-col data-testid="typelist-editor-opacity">
              <v-slider
                v-model="data.editingOpacity"
                :label="`${data.editingOpacity.toFixed(2)}`"
                min="0.0"
                max="1.0"
                step="0.01"
                hint="Border & Fill Opacity"
                class="pr-3"
                persistent-hint
              />
            </v-col>
          </v-row>
          <v-row
            density="compact"
            class="align-center"
          >
            <v-col class="mx-2">
              <v-color-picker
                v-model="data.editingColor"
                data-testid="typelist-editor-color"
                mode="hex"
                :modes="['hex']"
                hide-inputs
                hide-eye-dropper
              />
            </v-col>
          </v-row>
        </v-form>
      </v-card-text>
      <v-card-actions data-testid="typelist-editor-actions" class="">
        <v-tooltip
          v-if="!group || isStyleOnly"
          open-delay="100"
          location="bottom"
          :color="(!isStyleOnly && deleteBlocked) ? 'error' : ''"
        >
          <template #activator="{ props }">
            <div v-bind="props">
              <v-btn
                class="hover-show-child"
                :disabled="!isStyleOnly && deleteBlocked"
                size="small"
                color="error"
                @click="clickDeleteType(data.selectedType)"
              >
                {{ isStyleOnly ? 'Delete Style' : 'Delete Type' }}
              </v-btn>
            </div>
          </template>
          <span
            class="ma-0 pa-1"
          >
            {{ isStyleOnly
              ? 'Remove this saved style override.'
              : 'Only types without annotations can be deleted.' }}
          </span>
        </v-tooltip>
        <v-spacer />
        <v-btn
          variant="text"
          @click="$emit('close')"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          :disabled="saveDisabled"
          @click="acceptChanges"
        >
          Save
        </v-btn>
      </v-card-actions>
    </v-card>
  </div>
</template>

<style scoped>
/* v2 dense checkboxes stacked at 32px; v3 compact checkboxes are 40px. */
.type-editor-checkbox {
  --v-input-control-height: 32px;
}
</style>
