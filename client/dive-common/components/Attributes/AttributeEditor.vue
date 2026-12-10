<script lang="ts">
import {
  computed, defineComponent, PropType, reactive, Ref, ref, watch,
} from 'vue';
import type { VForm } from 'vuetify/components';
import { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import { usePrompt } from 'dive-common/vue-utilities/prompt-service';
import { useTrackStyleManager } from 'vue-media-annotator/provides';
import {
  isReservedAttributeName,
  RESERVED_ATTRIBUTES,
} from 'vue-media-annotator/utils';
import AttributeRendering from './AttributeRendering.vue';
import AttributeValueColors from './AttributeValueColors.vue';
import AttributeNumberValueColors from './AttributeNumberValueColors.vue';

export default defineComponent({
  name: 'AttributeSettings',
  components: {
    AttributeRendering,
    AttributeValueColors,
    AttributeNumberValueColors,
  },
  props: {
    selectedAttribute: {
      type: Object as PropType<Attribute>,
      required: true,
    },
    error: {
      type: String,
      default: '',
    },
  },
  emits: ['save', 'delete', 'close'],
  setup(props, { emit }) {
    const { prompt } = usePrompt();
    const trackStyleManager = useTrackStyleManager();
    const currentTab = ref('Main');

    const baseSettings = reactive({
      name: props.selectedAttribute.name,
      belongs: props.selectedAttribute.belongs,
      datatype: props.selectedAttribute.datatype,
      // VForm reports null until every field has been validated.
      areSettingsValid: null as boolean | null,
      editor: props.selectedAttribute.editor,
      values: props.selectedAttribute.values ? props.selectedAttribute.values : [],
    });

    const colorSettings = reactive({
      attributeColors: props.selectedAttribute.valueColors,
      color: props.selectedAttribute.color,
      tempColor: trackStyleManager.typeStyling.value.color(baseSettings.name),
    });
    let values: string[] = props.selectedAttribute.values ? props.selectedAttribute.values : [];
    let addNew = !props.selectedAttribute.key.length;

    const form: Ref<VForm | null> = ref(null);
    const colorEditor = ref(false);
    const textValues = computed({
      get: () => {
        if (values) {
          return values.join('\n');
        }
        return '';
      },
      set: (newval) => {
        values = newval.split('\n');
      },

    });
    const attributeRendering = ref(!!props.selectedAttribute.render);
    const renderingVals = ref(props.selectedAttribute.render);

    function setDefaultValue() {
      baseSettings.name = '';
      baseSettings.belongs = 'track';
      baseSettings.datatype = 'number';
      values = [];
    }
    function add() {
      setDefaultValue();
      addNew = true;
      if (form.value) {
        form.value.resetValidation();
      }
    }

    async function submit(close = true) {
      if (form.value) {
        const { valid } = await form.value.validate();
        if (!valid) {
          return;
        }
      }

      const data = {
        name: baseSettings.name,
        belongs: baseSettings.belongs,
        datatype: baseSettings.datatype,
        values: baseSettings.datatype === 'text' && values ? values : [],
        valueColors: colorSettings.attributeColors,
        key: `${baseSettings.belongs}_${baseSettings.name}`,
        editor: baseSettings.editor,
        color: colorSettings.color,
        render: renderingVals.value,
      };

      if (addNew) {
        emit('save', { data, close });
        addNew = false;
      } else {
        emit('save', { data, oldAttribute: props.selectedAttribute, close });
      }
    }

    async function deleteAttribute() {
      const result = await prompt({
        title: 'Confirm',
        text: 'Do you want to delete this attribute?',
        confirm: true,
      });
      if (!result) {
        return;
      }
      emit('delete', props.selectedAttribute);
    }
    const typeChange = (type: 'number' | 'text' | 'boolean') => {
      if (type === 'number') {
        baseSettings.editor = {
          type: 'combo',
        };
      } else if (type === 'text') {
        baseSettings.editor = {
          type: 'freeform',
        };
      }
      baseSettings.datatype = type;
    };
    const nameRules = computed(() => [
      (v: string) => !!v || 'Name is required',
      (v: string) => !v.includes(' ') || 'No spaces',
      (v: string) => v !== 'userAttributes' || 'Reserved Name',
      (v: string) => !isReservedAttributeName(v, baseSettings.belongs)
        || `Reserved name. ${RESERVED_ATTRIBUTES[baseSettings.belongs].join(', ')} are not allowed.`,
    ]);
    const isValidNumberString = (v: string) => !Number.isNaN(parseFloat(v)) || 'Number is required';
    const rangeMinRules = computed(() => [
      isValidNumberString,
      (v: string) => (baseSettings.editor
        && baseSettings.editor.type === 'slider'
        && baseSettings.editor.range
        && parseFloat(v) < baseSettings.editor.range[1])
        || 'Min needs to be smaller than the Max',
    ]);
    const rangeMaxRules = computed(() => [
      isValidNumberString,
      (v: string) => (baseSettings.editor
        && baseSettings.editor.type === 'slider'
        && baseSettings.editor.range
        && parseFloat(v) > baseSettings.editor.range[0])
        || 'Max needs to be larger than the Min',
    ]);
    const stepsRules = computed(() => [
      isValidNumberString,
      (v: string) => (baseSettings.editor
        && baseSettings.editor.type === 'slider'
        && baseSettings.editor.range
        && parseFloat(v) < (baseSettings.editor.range[1] - baseSettings.editor.range[0]))
        || 'Steps should be smaller than the range',
    ]);
    const numericChange = (type: string | null) => {
      if (type === 'combo') {
        baseSettings.editor = {
          type: 'combo',
        };
      } else if (type === 'slider') {
        baseSettings.editor = {
          type: 'slider',
          range: [0, 1],
          steps: 0.1,
        };
      }
    };
    watch(() => baseSettings.name, () => {
      if (!colorSettings.color) {
        colorSettings.tempColor = trackStyleManager.typeStyling.value.color(baseSettings.name);
      }
    });

    const launchColorEditor = () => {
      if (!colorSettings.color) {
        colorSettings.color = colorSettings.tempColor;
      }
      colorEditor.value = true;
    };

    watch(renderingVals, () => {
      submit(false);
    });

    watch(attributeRendering, () => {
      if (renderingVals.value === undefined) {
        renderingVals.value = {
          typeFilter: ['all'],
          hideEmpty: true,
          displayName: props.selectedAttribute.name,
          displayColor: 'auto',
          displayTextSize: -1,
          valueColor: 'auto',
          valueTextSize: -1,
          order: 0,
          location: 'outside',
          corner: 'SE',
          layout: 'horizontal',
          box: false,
          boxColor: 'auto',
          boxThickness: 1,
          displayWidth: {
            type: '%',
            val: 10,
          },
          displayHeight: {
            type: 'auto',
            val: 10,
          },
        };
      }
      if (!attributeRendering.value) {
        renderingVals.value = undefined;
      }
    });
    return {
      baseSettings,
      colorEditor,
      values,
      addNew,
      colorSettings,
      attributeRendering,
      renderingVals,
      currentTab,
      //computed
      textValues,
      //functions
      add,
      submit,
      deleteAttribute,
      typeChange,
      numericChange,
      launchColorEditor,
      nameRules,
      rangeMinRules,
      rangeMaxRules,
      stepsRules,
      //utils
      isReservedAttributeName,
      RESERVED_ATTRIBUTES,
    };
  },
});
</script>

<template>
  <v-card data-testid="dialog-attribute-editor" class="attribute-settings">
    <v-card-title class="pb-0 pt-4 px-6 attribute-settings-title">
      Attributes
      <v-card-text class="w-100 pt-0 pb-5">
        <v-card-title class="text-title-large py-4">
          <v-tabs
            v-model="currentTab"
            color="primary"
          >
            <v-tab value="Main">
              Main
            </v-tab>
            <v-tab value="Rendering">
              Rendering
            </v-tab>
            <v-tab
              v-if="['text', 'number'].includes(baseSettings.datatype)"
              value="ValueColors"
            >
              Value Colors
            </v-tab>
          </v-tabs>
        </v-card-title>
        <v-tabs-window v-model="currentTab">
          <v-tabs-window-item value="Main">
            <v-alert
              v-if="error || !addNew"
              :type="error ? 'error' : 'info'"
              class="mb-4"
            >
              <div style="word-break: break-word;">
                {{
                  error ? error
                  : 'Changes to Attribute Datatypes or Names do not effect \
               currently set attributes on tracks.'
                }}
              </div>
            </v-alert>
            <v-form
              ref="form"
              v-model="baseSettings.areSettingsValid"
            >
              <v-text-field
                v-model="baseSettings.name"
                density="comfortable"
                label="Name"
                :rules="nameRules"
                required
              />
              <v-select
                :model-value="baseSettings.datatype"
                :items="[
                  { title: 'Boolean', value: 'boolean' },
                  { title: 'Number', value: 'number' },
                  { title: 'Text', value: 'text' },
                ]"
                density="comfortable"
                label="Datatype"
                @update:model-value="typeChange"
              />
              <div v-if="baseSettings.datatype === 'number'">
                <v-radio-group
                  :model-value="(baseSettings.editor && baseSettings.editor.type) || 'combo'"
                  inline
                  label="Display Type:"
                  @update:model-value="numericChange"
                >
                  <v-radio
                    label="Input Box"
                    value="combo"
                  />
                  <v-radio
                    label="Slider"
                    value="slider"
                  />
                </v-radio-group>
              </div>
              <div
                v-if="baseSettings.datatype === 'number'
                  && baseSettings.editor && baseSettings.editor.type === 'slider'"
              >
                <v-row
                  v-if="baseSettings.editor.range"
                  class="pt-2"
                >
                  <v-text-field
                    v-model.number="baseSettings.editor.range[0]"
                    density="compact"
                    variant="outlined"
                    :step="baseSettings.editor.range[0] > 1 ? 1 : 0.01"
                    type="number"
                    label="Min"
                    :rules="rangeMinRules"
                    :max="baseSettings.editor.range[1]"
                    hint="Min limit for slider"
                    persistent-hint
                  />
                  <v-text-field
                    v-model.number="baseSettings.editor.range[1]"
                    density="compact"
                    variant="outlined"
                    :step="baseSettings.editor.range[1] > 1 ? 1 : 0.01"
                    type="number"
                    label="Max"
                    :rules="rangeMaxRules"
                    :min="baseSettings.editor.range[0]"
                    hint="Max limit for slider"
                    persistent-hint
                  />
                </v-row>
                <v-row class="pt-2">
                  <v-text-field
                    v-model.number="baseSettings.editor.steps"
                    density="compact"
                    variant="outlined"
                    :step="baseSettings.editor
                      && baseSettings.editor.steps && baseSettings.editor.steps > 1 ? 1 : 0.01"
                    type="number"
                    :rules="stepsRules"
                    label="Slider Step Interval"
                    min="0"
                    hint="Each movement will move X amount"
                    persistent-hint
                  />
                </v-row>
              </div>
              <v-textarea
                v-if="baseSettings.datatype === 'text'"
                v-model="textValues"
                label="Predefined values"
                hint="Line separated values"
                variant="outlined"
                auto-grow
                row-height="30"
              />
            </v-form>
            <v-row
              v-if="!colorEditor"
              class="align-center justify-start"
            >
              <v-col
                class="align-self-center"
                cols="2"
              >
                <h2>
                  Color:
                </h2>
              </v-col>
              <v-col class="align-self-center">
                <div
                  v-if="!colorSettings.color"
                  class="edit-color-box"
                  :style="{
                    backgroundColor: colorSettings.tempColor,
                  }"
                  @click="launchColorEditor"
                /><div
                  v-else
                  class="edit-color-box"
                  :style="{
                    backgroundColor: colorSettings.color,
                  }"
                  @click="launchColorEditor"
                />
              </v-col>
              <v-spacer />
            </v-row>
            <v-row v-if="colorEditor">
              <v-spacer />
              <v-col>
                <v-color-picker
                  v-model="colorSettings.color"
                  hide-inputs
                />
              </v-col>
              <v-spacer />
            </v-row>
          </v-tabs-window-item>
          <v-tabs-window-item value="Rendering">
            <v-switch
              v-model="attributeRendering"
              label="Rendering"
            />
            <attribute-rendering
              v-if="attributeRendering && renderingVals !== undefined"
              v-model="renderingVals"
              :attribute="selectedAttribute"
            />
          </v-tabs-window-item>
          <v-tabs-window-item
            v-if="baseSettings.datatype === 'text'"
            value="ValueColors"
          >
            <attribute-value-colors
              :attribute="selectedAttribute"
              @save="colorSettings.attributeColors = $event"
            />
          </v-tabs-window-item>
          <v-tabs-window-item
            v-else-if="baseSettings.datatype === 'number'"
            value="ValueColors"
          >
            <attribute-number-value-colors
              :attribute="selectedAttribute"
              @save="colorSettings.attributeColors = $event"
            />
          </v-tabs-window-item>
        </v-tabs-window>
        <v-card-actions>
          <v-row>
            <v-tooltip
              open-delay="100"
              location="bottom"
            >
              <template #activator="{ props }">
                <div v-bind="props">
                  <v-btn
                    class="hover-show-child"
                    color="error"
                    variant="elevated"
                    :disabled="!selectedAttribute.key.length"
                    @click.prevent="deleteAttribute"
                  >
                    Delete
                  </v-btn>
                </div>
              </template>
              <span
                class="ma-0 pa-1"
              >
                Deletion of Attribute
              </span>
            </v-tooltip>
            <v-spacer />
            <v-btn
              variant="text"
              class="mr-2"
              @click="$emit('close')"
            >
              Cancel
            </v-btn>
            <v-btn
              color="primary"
              variant="elevated"
              :disabled="baseSettings.areSettingsValid === false
                || (!baseSettings.name || baseSettings.name.includes(' '))"
              @click.prevent="submit"
            >
              Save
            </v-btn>
          </v-row>
        </v-card-actions>
      </v-card-text>
    </v-card-title>
  </v-card>
</template>

<style lang="scss">
.attribute-settings {
  // v2 v-card-title was a wrapping flex row; v4's is nowrap + ellipsis, and this
  // title wraps the whole editor body.
  .attribute-settings-title {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    white-space: normal;
  }
  .v-textarea textarea {
    line-height: 24px;
  }
}
.edit-color-box {
  display: inline-block;
  margin-left: 20px;
  min-width: 50px;
  max-width: 50px;
  min-height: 50px;
  max-height: 50px;
  &:hover {
    cursor: pointer;
    border: 2px solid white
  }
}
</style>
