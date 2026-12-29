<!--
  Parent-folder import UI. Requires `ctx`; uses discovery/rename fields from props.ctx
  and passes :ctx to ImportMultiCamCameraOrderControls and ImportMultiCamFinalizeStep.
-->
<script lang="ts">
import { defineComponent, PropType } from 'vue';
import { DatasetType } from 'dive-common/apispec';
import { ImageSequenceType } from 'dive-common/constants';
import ImportMultiCamCameraGroup from './ImportMultiCamCameraGroup.vue';
import ImportMultiCamChooseSource from './ImportMultiCamChooseSource.vue';
import ImportMultiCamChooseTransform from './ImportMultiCamChooseTransform.vue';
import ImportMultiCamChooseMetadata from './ImportMultiCamChooseMetadata.vue';
import ImportMultiCamCameraOrderControls from './ImportMultiCamCameraOrderControls.vue';
import ImportMultiCamFinalizeStep from './ImportMultiCamFinalizeStep.vue';
import { importMultiCamContextProp } from './importMultiCamContext';

export default defineComponent({
  name: 'ImportMultiCamSubfolders',
  components: {
    ImportMultiCamCameraGroup,
    ImportMultiCamChooseSource,
    ImportMultiCamChooseTransform,
    ImportMultiCamChooseMetadata,
    ImportMultiCamCameraOrderControls,
    ImportMultiCamFinalizeStep,
  },
  props: {
    ...importMultiCamContextProp,
    dataType: {
      type: String as PropType<DatasetType>,
      required: true,
    },
    stereo: {
      type: Boolean,
      default: false,
    },
  },
  setup(props) {
    return {
      ctx: props.ctx,
      pickedFileName: props.ctx.pickedFileName,
      parentFolderName: props.ctx.parentFolderName,
      subfolderLayoutLabel: props.ctx.subfolderLayoutLabel,
      orderedCameraKeys: props.ctx.orderedCameraKeys,
      subfolderOriginalNames: props.ctx.subfolderOriginalNames,
      pendingImportPayloads: props.ctx.pendingImportPayloads,
      folderList: props.ctx.folderList,
      filteredImages: props.ctx.filteredImages,
      camerasReady: props.ctx.camerasReady,
      deleteSet: props.ctx.deleteSet,
      onRenameCamera: props.ctx.onRenameCamera,
      openParentFolder: props.ctx.openParentFolder,
      open: props.ctx.open,
      showTransformFileField: props.ctx.showTransformFileField,
      openTransformFile: props.ctx.openTransformFile,
      clearTransformFile: props.ctx.clearTransformFile,
      openCameraMetadataFile: props.ctx.openCameraMetadataFile,
      clearCameraMetadataFile: props.ctx.clearCameraMetadataFile,
      ImageSequenceType,
    };
  },
});
</script>

<template>
  <div>
    <v-alert
      type="info"
      variant="outlined"
      density="compact"
      class="mb-3"
    >
      Choose a parent folder with one subfolder per camera (2 or 3), or 2 or 3
      video files. Camera names come from the subfolder or file names. A flat
      folder of *_rgb / *_ir / *_uv images is split into one camera per
      modality automatically.
    </v-alert>
    <v-row
      no-gutters
      class="align-center mb-3"
    >
      <v-text-field
        label="Parent folder"
        placeholder="Not selected"
        disabled
        variant="outlined"
        density="compact"
        hide-details
        :model-value="parentFolderName"
        class="mr-3"
      />
      <v-btn
        color="primary"
        @click="openParentFolder"
      >
        Choose parent folder
        <v-icon class="ml-2">
          mdi-folder-open
        </v-icon>
      </v-btn>
    </v-row>
    <v-alert
      v-if="subfolderLayoutLabel"
      type="success"
      variant="outlined"
      density="compact"
      class="mb-3"
    >
      Cameras: {{ subfolderLayoutLabel }}
    </v-alert>
    <ImportMultiCamCameraGroup
      v-for="key in orderedCameraKeys"
      :key="key"
      :camera-name="key"
      :show-delete="true"
      class="mb-3"
      @delete="deleteSet(key)"
    >
      <ImportMultiCamCameraOrderControls
        :ctx="ctx"
        :camera-key="key"
      >
        <v-text-field
          :model-value="key"
          label="Camera name"
          hint="Used as the Girder folder name for this camera"
          persistent-hint
          density="compact"
          variant="outlined"
          hide-details="auto"
          class="flex-grow-1"
          @change="onRenameCamera(key, ($event.target as HTMLInputElement).value)"
        />
      </ImportMultiCamCameraOrderControls>
      <ImportMultiCamChooseSource
        :camera-name="key"
        :data-type="dataType"
        :value="subfolderOriginalNames[key] || key"
        @open="open(dataType, key)"
        @open-text="open('text', key)"
      />
      <v-chip
        v-if="dataType === ImageSequenceType && pendingImportPayloads[key]"
        :color="(filteredImages[key] || []).length ? 'success' : 'error'"
        variant="outlined"
        class="mt-2"
      >
        {{ (filteredImages[key] || []).length }} files
      </v-chip>
      <ImportMultiCamChooseTransform
        v-if="folderList[key] && folderList[key].sourcePath && showTransformFileField(key)"
        :camera-name="key"
        :transform-file="pickedFileName(folderList[key].transformFile)"
        class="my-3"
        @clear="clearTransformFile(key)"
        @open="openTransformFile(key)"
      />
      <ImportMultiCamChooseMetadata
        v-if="folderList[key] && folderList[key].sourcePath"
        :metadata-file="folderList[key].metadata && folderList[key].metadata.name"
        class="my-3"
        @clear="clearCameraMetadataFile(key)"
        @open="openCameraMetadataFile(key)"
      />
    </ImportMultiCamCameraGroup>
    <ImportMultiCamFinalizeStep
      v-if="camerasReady"
      :ctx="ctx"
      show-default-display-info
    />
  </div>
</template>
