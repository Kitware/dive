<script>
import { defineComponent } from 'vue';
import { formatSize, usefileUploader } from '@girder/components';
import { clone } from 'lodash';
import { getResponseError } from 'vue-media-annotator/utils';
import {
  fileSuffixRegex,
} from 'platform/web-girder/constants';

import {
  makeViameFolder, postProcess, uploadAndSetMetadataFile,
} from 'platform/web-girder/api';
import { GirderUploadManager } from 'platform/web-girder/utils';
import { useGirderRest } from 'platform/web-girder/plugins/girder';

export default defineComponent({
  name: 'GirderUpload',
  props: {
    location: {
      type: Object,
      required: true,
    },
    pendingUploads: {
      type: Array,
      required: true,
    },
    preUploadErrorMessage: {
      type: /** @type {import('vue').PropType<string | null>} */ (String),
      default: null,
    },
  },
  emits: ['filesChanged', 'done', 'error', 'abort', 'remove-upload', 'update:uploading'],
  setup(_props, { emit }) {
    // girder_web_components' Vue 3 replacement for its Vue 2 fileUploader mixin:
    // same state (files, uploading, indeterminate, errorMessage), totals and
    // start()/setFiles(). Upload.vue reads totalProgress/totalSize/
    // totalProgressPercent/formatSize through its template ref, so they stay
    // on the instance.
    const uploader = usefileUploader({
      girderRest: useGirderRest(),
      onFilesChanged: (files) => emit('filesChanged', files),
      // GWC reports { error, file }; Upload.vue's errorHandler takes { err, name }.
      onError: ({ error, file }) => emit('error', { err: error, name: file?.file?.name ?? 'Upload' }),
      onDone: (results) => emit('done', results),
    });
    return { ...uploader, formatSize };
  },
  computed: {
    uploadEnabled() {
      return this.location && this.location._modelType === 'folder';
    },
  },
  methods: {
    abort(pendingUpload) {
      if (this.errorMessage) {
        this.errorMessage = null;
      }
      // eslint-disable-next-line no-param-reassign
      pendingUpload.uploading = false;
      this.remove(pendingUpload);
      this.$emit('abort');
    },
    remove(pendingUpload) {
      this.$emit('remove-upload', pendingUpload);
    },
    async upload() {
      if (this.location._modelType !== 'folder') {
        return;
      }
      const uploaded = [];
      this.$emit('update:uploading', true);

      // This is in a while loop to act like a Queue with it adding new items during upload
      let error = '';
      const pendingUplodsCopy = clone(this.pendingUploads); // SHALLOW COPY
      for (let i = 0; i < pendingUplodsCopy.length; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await this.uploadPending(pendingUplodsCopy[i], uploaded);
        } catch (err) {
          console.error(err);
          error = err;
          break;
        }
      }
      if (error) {
        // Reset failed/interrupted rows so the dialog recovers: the progress
        // spinner stops and each row's controls (remove, FPS) re-enable.
        pendingUplodsCopy.forEach((pendingUpload) => {
          // eslint-disable-next-line no-param-reassign
          pendingUpload.uploading = false;
        });
      }
      this.$emit('update:uploading', false);
    },
    convertFileToInternal(file) {
      if (file === null) {
        return null;
      }
      return {
        file,
        status: 'pending',
        progress: {
          indeterminate: false,
          current: 0,
          size: file.size,
        },
        upload: null,
        result: null,
      };
    },
    async uploadPending(pendingUpload, uploaded) {
      const {
        name, createSubFolders, uploadFiles, metadataFile,
      } = pendingUpload;
      // The validated package is the only source of files to upload.
      const files = uploadFiles
        .map(this.convertFileToInternal)
        .filter((item) => item !== null);
      // eslint-disable-next-line no-param-reassign
      pendingUpload.files = files;
      const fps = parseInt(pendingUpload.fps, 10);

      // eslint-disable-next-line no-param-reassign
      pendingUpload.uploading = true;
      const skipTranscoding = !!pendingUpload.skipTranscoding;

      let folder = this.location;
      if (!createSubFolders) {
        folder = await this.createUploadFolder(name, fps, pendingUpload.type);
        if (folder) {
          await this.uploadFiles(pendingUpload.name, folder, files, uploaded, skipTranscoding);
          // The media dataset is created and uploaded at this point. A metadata attachment
          // failure must not unwind the upload: doing so
          // would orphan the finished dataset on the server and leave the pending row stuck for a
          // duplicate retry. Surface the failure, but always retire the row and keep the dataset.
          try {
            if (metadataFile) {
              await uploadAndSetMetadataFile(folder._id, metadataFile);
            }
          } catch (err) {
            this.$emit('error', { err, name: pendingUpload.name });
          } finally {
            this.remove(pendingUpload);
          }
        }
      } else {
        // Fan-out: N videos have N independent frame numberings, so one frame-keyed metadata
        // attachment cannot serve them. The row reports it in `ignored` instead.
        while (files.length > 0) {
          // take the file name and convert it to a folder name;
          const subfile = files.splice(0, 1);
          const subname = subfile[0].file.name.replace(fileSuffixRegex, '');
          // All sub-folders for a pendingUpload must be the same type
          const subtype = pendingUpload.type;
          // eslint-disable-next-line no-await-in-loop
          folder = await (this.createUploadFolder(subname, fps, subtype));
          if (folder) {
            // eslint-disable-next-line no-await-in-loop
            await this.uploadFiles(subname, folder, subfile, uploaded, skipTranscoding);
          }
        }
        this.remove(pendingUpload);
      }
    },
    async createUploadFolder(name, fps, type, parentFolderId = null) {
      try {
        const { data } = await makeViameFolder({
          folderId: parentFolderId || this.location._id,
          name,
          type,
          fps,
        });
        return data;
      } catch (error) {
        this.errorMessage = getResponseError(error);
        throw error;
      }
    },
    async uploadFiles(name, folder, files, uploaded, skipTranscoding = false, stitchedSide = undefined, jobDatasetId = undefined) {
      let jobIds = [];
      // called by usefileUploader's start() once every file is uploaded
      const postUpload = async (data) => {
        uploaded.push({
          folder,
          results: data.results,
        });
        try {
          const { data: postprocessResult } = await postProcess(
            folder._id,
            false,
            skipTranscoding,
            false,
            '',
            undefined,
            stitchedSide,
            jobDatasetId,
          );
          jobIds = postprocessResult.job_ids ?? [];
        } catch (err) {
          this.$emit('error', { err, name });
          throw err;
        }
      };
      // Sets the files usefileUploader uploads
      this.setFiles(files);
      // usefileUploader: upload this.files
      await this.start({
        dest: folder,
        postUpload,
        uploadCls: GirderUploadManager,
      });
      return { folder, jobIds };
    },
    /**
     * Upload a single camera dataset folder (used by multicam import).
     */
    async uploadCameraDataset({
      name, fps, type, uploadFiles, skipTranscoding = true, parentFolderId = null,
      stitchedSide = undefined,
    }) {
      // The validated package is the only source of files to upload for the camera.
      const files = uploadFiles
        .map(this.convertFileToInternal)
        .filter((item) => item !== null);
      const folder = await this.createUploadFolder(name, parseInt(fps, 10), type, parentFolderId);
      if (!folder) {
        throw new Error(`Failed to create folder for camera ${name}`);
      }
      const { folder: uploadedFolder, jobIds } = await this.uploadFiles(
        name,
        folder,
        files,
        [],
        skipTranscoding,
        stitchedSide,
        // Tag convert/split jobs with the multicam parent so the browser spinner
        // tracks the parent folder (same as single-dataset transcode).
        parentFolderId || undefined,
      );
      return { folder: uploadedFolder, jobIds };
    },
  },
});
</script>

<template>
  <div>
    <!-- errorMessage comes from GWC's usefileUploader -->
    <div v-if="errorMessage || preUploadErrorMessage">
      <v-alert
        type="error"
        class="my-3"
      >
        {{ errorMessage || preUploadErrorMessage }}
        <v-btn
          v-if="preUploadErrorMessage || pendingUploads[0].uploading"
          class="ml-3"
          size="small"
          variant="outlined"
          @click="abort(pendingUploads[0])"
        >
          Abort
        </v-btn>
      </v-alert>
    </div>
    <slot v-bind="{ upload }" />
  </div>
</template>
