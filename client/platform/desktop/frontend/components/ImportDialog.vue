<script lang="ts">
import { cloneDeep } from 'lodash';
import {
  computed, defineComponent, watch, toRef, ref, PropType,
} from 'vue';
import { MediaTypes, FPSOptions } from 'dive-common/constants';

import { filterByGlob } from 'platform/desktop/sharedUtils';
import { DesktopMediaImportResponse } from 'platform/desktop/constants';
import { locateDuplicates } from 'platform/desktop/frontend/store/dataset';
import { settings } from 'platform/desktop/frontend/store/settings';
import { useApi } from 'dive-common/apispec';
import { clientSettings } from 'dive-common/store/settings';

export default defineComponent({
  name: 'ImportDialog',
  props: {
    importData: {
      type: Object as PropType<DesktopMediaImportResponse>,
      required: true,
    },
    disabled: {
      type: Boolean,
      default: false,
    },
    // If being embedded into the bulk import dialog
    embedded: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['abort', 'finalize-import'],
  setup(props) {
    const argCopy = ref(cloneDeep(props.importData));
    const duplicates = ref(locateDuplicates(props.importData.jsonConfig));
    const showAdvanced = ref(false);

    // Set default FPS to stored value or video frame rate if it exceeds current frame rate
    if (clientSettings.annotationFPS === -1
      || clientSettings.annotationFPS > argCopy.value.jsonConfig.originalFps) {
      argCopy.value.jsonConfig.fps = argCopy.value.jsonConfig.originalFps;
    } else {
      argCopy.value.jsonConfig.fps = clientSettings.annotationFPS;
    }

    watch(toRef(props, 'importData'), (val) => {
      duplicates.value = locateDuplicates(val.jsonConfig);
      argCopy.value = cloneDeep(val);
    });

    const filteredImages = computed(() => filterByGlob(
      argCopy.value.globPattern,
      argCopy.value.jsonConfig.originalImageFiles,
    ));

    const sortedFpsOptions = computed(() => {
      const filteredOptions = FPSOptions
        .filter((v) => v.value < argCopy.value.jsonConfig.originalFps);
      filteredOptions.splice(-1, 1, {
        text: `${argCopy.value.jsonConfig.originalFps} (Video FPS)`,
        value: argCopy.value.jsonConfig.originalFps,
      });
      return filteredOptions;
    });

    // Mirrors finalizeMediaImport: native playback only replaces transcoding a
    // video that needs it, and force-transcode still wins.
    const usesNativePlayback = computed(() => (
      argCopy.value.jsonConfig.type === 'video'
      && !!settings.value?.nativeVideoPlayback
      && props.importData.mediaConvertList.length > 0
      && !argCopy.value.forceMediaTranscode
    ));

    const ready = computed(() => {
      if (argCopy.value.globPattern) {
        return filteredImages.value.length > 0;
      }
      return true;
    });

    const { openFromDisk } = useApi();
    // 'config' is the DIVE JSON configuration file; 'metadata' is the optional
    // pipeline sidecar — keep these names distinct from each other.
    const openUpload = async (type: 'annotation' | 'config' | 'species' | 'metadata') => {
      const argMap = {
        annotation: 'trackFileAbsPath',
        config: 'configFileAbsPath',
        species: 'speciesFileAbsPath',
        metadata: 'metadataFileAbsPath',
      } as const;
      const ret = await openFromDisk(type);
      if (!ret.canceled) {
        if (ret.filePaths?.length) {
          const path = ret.filePaths[0];
          argCopy.value = { ...argCopy.value, [argMap[type]]: path };
        }
      }
    };

    const updateClientSettingFPS = (val: number) => {
      if (val !== argCopy.value.jsonConfig.originalFps) {
        clientSettings.annotationFPS = val;
      } else {
        clientSettings.annotationFPS = -1;
      }
    };
    return {
      argCopy,
      duplicates,
      filteredImages,
      ready,
      showAdvanced,
      usesNativePlayback,
      MediaTypes,
      FPSOptions,
      sortedFpsOptions,
      updateClientSettingFPS,
      openUpload,
    };
  },
});
</script>

<template>
  <v-card
    border
    class="import-card"
    style="overflow-x: hidden;"
    data-testid="dialog-desktop-import"
  >
    <v-card-title class="text-headline-small pt-4 px-6 pb-2">
      Import new {{ MediaTypes[argCopy.jsonConfig.type] }}
    </v-card-title>
    <v-card-text class="pt-0">
      <v-alert
        v-if="duplicates.length"
        type="warning"
        variant="outlined"
        density="compact"
      >
        <b>Found {{ duplicates.length }} possible duplicates</b>
        <p
          v-for="(duplicate, i) in duplicates"
          :key="duplicate.id"
          class="text-body-small my-0"
        >
          {{ i + 1 }}: {{ duplicate.name }}, created on
          {{ (new Date(duplicate.createdAt)).toLocaleString() }}
        </p>
        <b>Cancel</b>
        to return to the dataset list.
        <br><b>Finish Import</b>
        to ignore the warning and create a new dataset.
      </v-alert>
      <v-alert
        v-if="importData.importWarnings && importData.importWarnings.length"
        type="warning"
        variant="outlined"
        density="compact"
      >
        <p
          v-for="(warning, i) in importData.importWarnings"
          :key="i"
          class="my-0"
        >
          {{ warning }}
        </p>
      </v-alert>
      <v-alert
        v-if="usesNativePlayback"
        type="info"
        variant="outlined"
        density="compact"
      >
        This video can't be played directly, so it will use native playback
        (frames decoded on demand) instead of being transcoded.
        It will be available right away, but playback is slower than a transcoded video.
      </v-alert>
      <v-alert
        v-else-if="importData.mediaConvertList.length"
        type="info"
        variant="outlined"
        density="compact"
      >
        Found {{ argCopy.mediaConvertList.length }}
        item(s) in this dataset that will be automatically transcoded on import.
        Dataset will not be available until transcoding is complete.
      </v-alert>
      <v-alert
        v-if="argCopy.forceMediaTranscode"
        type="info"
        variant="outlined"
        density="compact"
      >
        Forcing Transcoding on video.
        Dataset will not be available until transcoding is complete.
      </v-alert>
      <v-row class="d-flex mt-7 mb-4">
        <v-col
          cols="9"
          data-testid="desktop-import-name"
        >
          <v-text-field
            v-model="argCopy.jsonConfig.name"
            label="Name"
            placeholder="Name for this dataset"
            hint="Changing the name does not modify the data source directory."
            persistent-hint
            variant="outlined"
            density="compact"
          />
        </v-col>
        <v-col
          cols="3"
          data-testid="desktop-import-fps"
        >
          <v-select
            v-model="argCopy.jsonConfig.fps"
            :items="sortedFpsOptions"
            item-title="text"
            item-value="value"
            type="number"
            required
            variant="outlined"
            density="compact"
            label="Annotation FPS"
            hint="downsampling rate"
            persistent-hint
            class="flex-grow-0 flex-shrink-1"
            @update:model-value="updateClientSettingFPS"
          />
        </v-col>
      </v-row>
      <v-row
        v-if="!argCopy.jsonConfig.multiCam"
        class="d-flex mt-2 mb-4"
      >
        <v-col data-testid="desktop-import-annotation-file">
          <v-text-field
            :model-value="argCopy.trackFileAbsPath"
            variant="outlined"
            clearable
            density="compact"
            prepend-inner-icon="mdi-file-table"
            label="Annotation File (Optional)"
            hint="Optional. Load existing annotations. Supports DIVE JSON and VIAME CSV."
            persistent-hint
            @update:model-value="argCopy.trackFileAbsPath = $event"
            @click="openUpload('annotation')"
            @click:prepend-inner="openUpload('annotation')"
            @click:clear="argCopy.trackFileAbsPath = ''"
          />
        </v-col>
      </v-row>
      <p class="mb-5">
        <span
          class="text-body-large"
          style="cursor: pointer;"
          @click="showAdvanced = !showAdvanced"
        >
          <v-icon
            class="pr-1"
            color="primary-lighten-3"
          >
            {{ showAdvanced ? 'mdi-chevron-up' : 'mdi-chevron-down' }}
          </v-icon>
          <span
            class="text-primary-lighten-3"
          >
            <span v-if="!showAdvanced">
              Show advanced options
            </span>
            <span v-else>
              Hide advanced options
            </span>
          </span>
        </span>
      </p>
      <div v-if="showAdvanced">
        <v-text-field
          :model-value="argCopy.configFileAbsPath"
          variant="outlined"
          clearable
          density="compact"
          prepend-inner-icon="mdi-file-table"
          label="Configuration File (Optional)"
          hint="Optional. Supports DIVE JSON configuration file."
          persistent-hint
          @update:model-value="argCopy.configFileAbsPath = $event"
          @click="openUpload('config')"
          @click:prepend-inner="openUpload('config')"
          @click:clear="argCopy.configFileAbsPath = ''"
        />
        <v-text-field
          :model-value="argCopy.speciesFileAbsPath"
          variant="outlined"
          clearable
          density="compact"
          class="mt-3"
          prepend-inner-icon="mdi-format-list-bulleted-type"
          label="Species List (Optional)"
          hint="Optional. Types you can choose from: KWCOCO JSON, VIAME TXT, or VIAME CSV."
          persistent-hint
          @update:model-value="argCopy.speciesFileAbsPath = $event"
          @click="openUpload('species')"
          @click:prepend-inner="openUpload('species')"
          @click:clear="argCopy.speciesFileAbsPath = ''"
        />
        <v-text-field
          :model-value="argCopy.metadataFileAbsPath"
          variant="outlined"
          clearable
          density="compact"
          class="mt-3"
          prepend-inner-icon="mdi-file-cog"
          label="Metadata File (Optional)"
          hint="Passed to pipelines that request it. CSV and TXT frame rows also appear as
            Frame Metadata (e.g. a sea-lion flight log)."
          persistent-hint
          @update:model-value="argCopy.metadataFileAbsPath = $event"
          @click="openUpload('metadata')"
          @click:prepend-inner="openUpload('metadata')"
          @click:clear="argCopy.metadataFileAbsPath = ''"
        />
        <v-text-field
          v-if="argCopy.jsonConfig.type === 'image-sequence'"
          v-model="argCopy.globPattern"
          label="Glob Filter Pattern"
          placeholder="Leave blank to use all images. example: *.png"
          hint="
            Used to filter input images. Multiple patterns should be separated with semicolon.
          "
          persistent-hint
          variant="outlined"
          density="compact"
          class="mt-3 mb-3"
        />
        <v-chip
          v-if="argCopy.globPattern"
          :color="filteredImages.length ? 'success' : 'error'"
          variant="outlined"
          class="mb-3"
        >
          "{{ argCopy.globPattern }}" matches {{ filteredImages.length }}
          out of {{ argCopy.jsonConfig.originalImageFiles.length }} images
        </v-chip>
        <v-switch
          v-if="argCopy.jsonConfig.type === 'video'"
          v-model="argCopy.forceMediaTranscode"
          :disabled="importData.mediaConvertList.length !== 0"
          class="mt-3"
          label="Force Media Transcoding"
          hint="Transcode media to correct display and
            frame timing errors"
          persistent-hint
        />
        <p class="my-3">
          New Dataset Properties
        </p>
        <table
          class="key-value-table"
        >
          <tbody>
            <tr v-if="argCopy.jsonConfig.type == 'video'">
              <td>Video</td>
              <td>{{ argCopy.jsonConfig.originalVideoFile }}</td>
            </tr>
            <tr>
              <td>Source</td>
              <td>
                <pre>{{ argCopy.jsonConfig.imageListPath || argCopy.jsonConfig.originalBasePath }}</pre>
              </td>
            </tr>
            <tr>
              <td>Annotation FPS</td>
              <td>
                {{ argCopy.jsonConfig.fps }}
                <span
                  v-if="argCopy.jsonConfig.type === 'video'"
                  class="pl-2"
                >
                  <b>Note</b> video downsampled annotation framerate is different than raw video FPS
                </span>
              </td>
            </tr>
            <tr v-if="argCopy.jsonConfig.type == 'video'">
              <td>Raw FPS</td>
              <td>
                {{ argCopy.jsonConfig.originalFps }}
              </td>
            </tr>
            <tr v-if="argCopy.jsonConfig.type == 'image-sequence'">
              <td>Image Count</td>
              <td>{{ argCopy.jsonConfig.originalImageFiles.length }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div
        class="d-flex flex-row mt-4"
        data-testid="desktop-import-actions"
      >
        <v-spacer />
        <v-btn
          variant="outlined"
          class="mr-5"
          @click="$emit('abort')"
        >
          Cancel
        </v-btn>
        <v-btn
          color="primary"
          :disabled="!ready || disabled"
          @click="$emit('finalize-import', argCopy)"
        >
          {{ embedded ? "Save" : "Finish Import" }}
        </v-btn>
      </div>
    </v-card-text>
  </v-card>
</template>

<style scoped lang="scss">
@import 'dive-common/components/styles/KeyValueTable.scss';
</style>
