<!--
  Multicam import dialog shell: owns platform props (importMedia, stereo, …), builds shared
  dialog state via useImportMultiCamDialog() as `ctx`, passes :ctx to mode panels, and
  handles errors plus Cancel / Begin Import. See README.md § Shared context (`ctx`).
-->
<script lang="ts">
import { defineComponent, PropType } from 'vue';
import { MediaImportResponse } from 'dive-common/apispec';
import { ImageSequenceType, VideoType } from 'dive-common/constants';
import { useImportMultiCamDialog } from 'dive-common/components/ImportMultiCamDialog/useImportMultiCamDialog';
import ImportMultiCamTypeSelector from './ImportMultiCamTypeSelector.vue';
import ImportMultiCamSubfolders from './ImportMultiCamSubfolders.vue';
import ImportMultiCamMultiFolder from './ImportMultiCamMultiFolder.vue';
import ImportMultiCamKeyword from './ImportMultiCamKeyword.vue';
import ImportMultiCamStitched from './ImportMultiCamStitched.vue';
import ImportMultiCamFinalizeStep from './ImportMultiCamFinalizeStep.vue';
import ImportMultiCamCalibration from './ImportMultiCamCalibration.vue';
import ImportMultiCamMetadata from './ImportMultiCamMetadata.vue';

export default defineComponent({
  name: 'ImportMultiCamDialog',
  components: {
    ImportMultiCamTypeSelector,
    ImportMultiCamSubfolders,
    ImportMultiCamMultiFolder,
    ImportMultiCamKeyword,
    ImportMultiCamStitched,
    ImportMultiCamFinalizeStep,
    ImportMultiCamCalibration,
    ImportMultiCamMetadata,
  },
  props: {
    stereo: {
      type: Boolean as PropType<boolean>,
      required: false,
    },
    dataType: {
      type: String as PropType<typeof VideoType | typeof ImageSequenceType>,
      default: ImageSequenceType,
    },
    importMedia: {
      type: Function as PropType<(path: string) => Promise<MediaImportResponse>>,
      required: true,
    },
    enableSubfolderImport: {
      type: Boolean,
      default: false,
    },
    /** Offer per-camera registration .json transform pickers (desktop multicam only). */
    enableTransformImport: {
      type: Boolean,
      default: false,
    },
    registerSubfolderCameras: {
      type: Function as PropType<(assignments: {
        cameraName: string;
        sourcePath: string;
        files: File[];
      }[]) => void>,
      default: undefined,
    },
    unregisterSubfolderCamera: {
      type: Function as PropType<(sourcePath: string) => void>,
      default: undefined,
    },
    renameSubfolderCamera: {
      type: Function as PropType<(oldSourcePath: string, newSourcePath: string) => void>,
      default: undefined,
    },
  },
  emits: ['abort', 'begin-multicam-import'],

  setup(props, { emit }) {
    const ctx = useImportMultiCamDialog(props, emit);
    return {
      ctx,
      ...ctx,
    };
  },
});
</script>

<template>
  <v-card
    data-testid="dialog-import-multicam"
    border
    class="import-card px-3"
  >
    <v-card-title class="text-headline-small">
      Import {{ stereo ? 'Stereo' : 'Multi Camera' }}
      {{ dataType === 'image-sequence' ? 'Image Sequence' : 'Videos' }}
    </v-card-title>
    <v-card-text>
      <ImportMultiCamTypeSelector
        :ctx="ctx"
        :data-type="dataType"
        :enable-subfolder-import="enableSubfolderImport"
        :stereo="stereo"
      />

      <ImportMultiCamSubfolders
        v-if="importType === 'subfolders'"
        :ctx="ctx"
        :data-type="dataType"
        :stereo="stereo"
      />

      <ImportMultiCamMultiFolder
        v-if="importType === 'multi'"
        :ctx="ctx"
        :data-type="dataType"
        :stereo="stereo"
      />

      <ImportMultiCamKeyword
        v-else-if="importType === 'keyword'"
        :ctx="ctx"
        :data-type="dataType"
        :stereo="stereo"
      />

      <ImportMultiCamStitched
        v-else-if="importType === 'stitched'"
        :ctx="ctx"
        :data-type="dataType"
      />

      <ImportMultiCamCalibration
        v-if="stereo && importType"
        :ctx="ctx"
      />

      <ImportMultiCamMetadata
        v-if="importType"
        :ctx="ctx"
      />

      <div>
        <v-alert
          v-if="errorMessage"
          type="error"
          variant="outlined"
          density="compact"
        >
          {{ errorMessage }}
        </v-alert>
      </div>

      <div v-if="showFinalizeStep">
        <v-alert
          type="info"
          variant="outlined"
          density="compact"
        >
          Visualization currently doesn't support multi views so please choose
          a list of images or video to display by default when viewing
        </v-alert>
        <ImportMultiCamFinalizeStep
          :ctx="ctx"
          :show-default-display="camerasReady"
        />
      </div>

      <v-checkbox
        v-if="importType && dataType === 'image-sequence'"
        v-model="inferFrameIndexFromFilename"
        label="Infer frame index from filename"
        hint="Example: test_seattle_2020_fl09_C_20200830_020814.141365_rgb.jpg"
        density="compact"
        persistent-hint
        class="mt-0"
      />

      <v-row
        no-gutters
        class="align-center"
      >
        <v-checkbox
          v-if="importType"
          v-model="importAnnotationFilesCheck"
          label="Import Annotations"
          density="compact"
          persistent-hint
        />
        <v-spacer />
        <span
          v-if="nextStepsBlocker"
          class="text-body-small text-warning mr-3"
        >
          {{ nextStepsBlocker }}
        </span>
        <v-btn
          variant="outlined"
          class="mr-3"
          @click="$emit('abort')"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          :disabled="!nextSteps"
          @click="prepForImport"
        >
          Begin Import
        </v-btn>
      </v-row>
    </v-card-text>
  </v-card>
</template>

<style lang="scss" scoped>
@import 'dive-common/components/styles/KeyValueTable.scss';
</style>
