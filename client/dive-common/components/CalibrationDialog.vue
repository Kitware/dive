<script lang="ts">
import { DatasetStereoCalibration } from 'dive-common/apispec';
import {
  defineComponent,
  PropType,
  ref,
} from 'vue';

export default defineComponent({
  name: 'CalibrationDialog',
  props: {
    modelValue: { type: Boolean, required: true },
    calibration: { type: Object as PropType<DatasetStereoCalibration | undefined>, default: undefined },
    sourceFileName: { type: String as PropType<string | undefined>, default: undefined },
    jsonFileName: { type: String as PropType<string | undefined>, default: undefined },
    conversionError: { type: String as PropType<string | undefined>, default: undefined },
    showDownload: { type: Boolean, default: true },
    showDelete: { type: Boolean, default: true },
  },
  emits: ['delete', 'download', 'update:modelValue'],
  setup(props, { emit }) {
    const close = () => emit('update:modelValue', false);
    const confirmDeleteDialog = ref(false);

    const formatOptional = (value: number | undefined) => (
      value === undefined || value === null ? '' : String(value)
    );

    const formatPair = (first: number | undefined, second: number | undefined) => {
      const formattedFirst = formatOptional(first);
      const formattedSecond = formatOptional(second);
      if (!formattedFirst && !formattedSecond) {
        return '';
      }
      return `${formattedFirst} , ${formattedSecond}`;
    };

    const formatTriple = (
      first: number | undefined,
      second: number | undefined,
      third: number | undefined,
    ) => {
      const formattedFirst = formatOptional(first);
      const formattedSecond = formatOptional(second);
      const formattedThird = formatOptional(third);
      if (!formattedFirst && !formattedSecond && !formattedThird) {
        return '';
      }
      return `${formattedFirst} , ${formattedSecond} , ${formattedThird}`;
    };

    const formatResolution = (
      width: number | undefined,
      height: number | undefined,
    ) => {
      const formattedWidth = formatOptional(width);
      const formattedHeight = formatOptional(height);
      if (!formattedWidth && !formattedHeight) {
        return '';
      }
      return `${formattedWidth} x ${formattedHeight} px`;
    };

    const formatGrid = (width: number | undefined, height: number | undefined) => {
      const formattedWidth = formatOptional(width);
      const formattedHeight = formatOptional(height);
      if (!formattedWidth && !formattedHeight) {
        return '';
      }
      return `${formattedWidth} x ${formattedHeight}`;
    };

    const formatWithUnit = (value: number | undefined, unit: string) => {
      const formatted = formatOptional(value);
      return formatted ? `${formatted} ${unit}` : '';
    };

    const formatRotationRow = (rotation: number[] | undefined, start: number) => {
      if (!rotation || rotation.length < start + 3) {
        return '';
      }
      return `[${rotation[start].toFixed(4)}, ${rotation[start + 1].toFixed(4)}, ${rotation[start + 2].toFixed(4)}]`;
    };

    const formatTranslation = (translation: number[] | undefined, index: number) => {
      if (!translation || translation.length <= index) {
        return '';
      }
      return String(translation[index]);
    };

    const downloadCalibration = () => {
      emit('download');
      close();
    };

    const openDeleteConfirmation = () => {
      confirmDeleteDialog.value = true;
    };

    const confirmDelete = () => {
      emit('delete');
      confirmDeleteDialog.value = false;
    };

    return {
      close,
      downloadCalibration,
      confirmDeleteDialog,
      openDeleteConfirmation,
      confirmDelete,
      formatOptional,
      formatPair,
      formatTriple,
      formatResolution,
      formatGrid,
      formatWithUnit,
      formatRotationRow,
      formatTranslation,
    };
  },
});
</script>

<template>
  <v-dialog
    :model-value="modelValue"
    max-width="600px"
    scrollable
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <v-card data-testid="dialog-calibration" class="rounded-lg">
      <v-toolbar flat color="primary" dark density="compact">
        <v-icon start>
          mdi-checkerboard
        </v-icon>
        <v-toolbar-title class="text-title-large">
          Camera Calibration Information
        </v-toolbar-title>
        <v-spacer />
        <v-btn icon size="small" @click="close">
          <v-icon>mdi-close</v-icon>
        </v-btn>
      </v-toolbar>

      <v-card-text class="pa-4">
        <div v-if="sourceFileName || jsonFileName" class="mb-4">
          <div v-if="sourceFileName" class="mb-2">
            <span class="text-title-medium font-weight-bold mr-2">Source file:</span>
            <span>{{ sourceFileName }}</span>
          </div>
          <div v-if="jsonFileName">
            <span class="text-title-medium font-weight-bold mr-2">JSON file:</span>
            <span>{{ jsonFileName }}</span>
          </div>
        </div>
        <div v-if="calibration" class="mb-6">
          <div class="text-title-medium font-weight-bold mb-2">
            General
          </div>
          <v-table density="compact" class="mb-4 elevation-1">
            <template #default>
              <thead>
                <tr>
                  <th class="text-left">
                    Parameter
                  </th>
                  <th class="text-left">
                    Value
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr><td>Image resolution</td><td>{{ formatResolution(calibration.imageWidth, calibration.imageHeight) }}</td></tr>
                <tr><td>Calibration grid</td><td>{{ formatGrid(calibration.gridWidth, calibration.gridHeight) }}</td></tr>
                <tr><td>Square size</td><td>{{ formatWithUnit(calibration.squareSize, 'mm') }}</td></tr>
                <tr><td>Stereo RMS Error</td><td>{{ formatOptional(calibration.rmsError) }}</td></tr>
              </tbody>
            </template>
          </v-table>

          <div class="text-title-medium font-weight-bold mb-2">
            Intrinsics
          </div>
          <v-table density="compact" class="mb-4 elevation-1">
            <template #default>
              <thead>
                <tr>
                  <th class="text-left">
                    Property
                  </th>
                  <th v-for="(_, cameraName) in calibration.calibrations" :key="cameraName" class="text-left">
                    {{ cameraName }} camera
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Focal (fx, fy)</strong></td>
                  <td v-for="(calib, cameraName) in calibration.calibrations" :key="cameraName">
                    {{ formatPair(calib.fx, calib.fy) }}
                  </td>
                </tr>
                <tr>
                  <td><strong>Optical center (cx, cy)</strong></td>
                  <td v-for="(calib, cameraName) in calibration.calibrations" :key="cameraName">
                    {{ formatPair(calib.cx, calib.cy) }}
                  </td>
                </tr>
                <tr>
                  <td><strong>Radial Distortion (k1, k2, k3)</strong></td>
                  <td v-for="(calib, cameraName) in calibration.calibrations" :key="cameraName">
                    {{ formatTriple(calib.k1, calib.k2, calib.k3) }}
                  </td>
                </tr>
                <tr>
                  <td><strong>Tangential Distortion (p1, p2)</strong></td>
                  <td v-for="(calib, cameraName) in calibration.calibrations" :key="cameraName">
                    {{ formatPair(calib.p1, calib.p2) }}
                  </td>
                </tr>
                <tr>
                  <td><strong>RMS Error</strong></td>
                  <td v-for="(calib, cameraName) in calibration.calibrations" :key="cameraName">
                    {{ formatOptional(calib.rmsError) }}
                  </td>
                </tr>
              </tbody>
            </template>
          </v-table>

          <div class="text-title-medium font-weight-bold mb-2">
            Extrinsics
          </div>
          <v-row>
            <v-col cols="12" md="6">
              <v-card border class="pa-2 text-body-small font-mono">
                <div class="font-weight-bold mb-1">
                  Translation T (mm):
                </div>
                X: {{ formatTranslation(calibration.T, 0) }}<br>
                Y: {{ formatTranslation(calibration.T, 1) }}<br>
                Z: {{ formatTranslation(calibration.T, 2) }}
              </v-card>
            </v-col>
            <v-col cols="12" md="6">
              <v-card border class="pa-2 text-body-small font-mono">
                <div class="font-weight-bold mb-1">
                  Rotation R:
                </div>
                {{ formatRotationRow(calibration.R, 0) }}<br>
                {{ formatRotationRow(calibration.R, 3) }}<br>
                {{ formatRotationRow(calibration.R, 6) }}
              </v-card>
            </v-col>
          </v-row>
        </div>
        <div v-else-if="conversionError">
          <div class="text-title-medium font-weight-bold mb-2 text-error">
            Calibration Conversion Failed
          </div>
          <div>
            {{ conversionError }}
          </div>
        </div>
        <div v-else-if="sourceFileName || jsonFileName">
          <div class="text-title-medium font-weight-bold mb-2">
            Calibration Not Ready
          </div>
          <div>
            A calibration file is linked, but its JSON parameters are not available yet.
            Conversion to the JSON camera-rig format may still be running.
          </div>
        </div>
        <div v-else>
          <div class="text-title-medium font-weight-bold mb-2">
            No Calibration Loaded
          </div>
          <div>
            Calibration is needed to run many stereoscopic pipelines.
            <br>
            <br>
            You can import a calibration file manually via the Import button, or run a calibration pipeline on a checkerboard image sequence or video.
          </div>
        </div>
      </v-card-text>

      <v-divider />

      <v-card-actions class="pa-4">
        <v-btn variant="text" color="grey-darken-1" @click="close">
          Cancel
        </v-btn>
        <v-spacer />
        <v-btn v-if="(sourceFileName || jsonFileName) && showDelete" color="red" variant="outlined" @click="openDeleteConfirmation">
          <v-icon start>
            mdi-delete-outline
          </v-icon>
          Delete
        </v-btn>
        <v-btn v-if="(sourceFileName || jsonFileName) && showDownload" color="primary" @click="downloadCalibration">
          <v-icon start>
            mdi-download
          </v-icon>
          Download
        </v-btn>
      </v-card-actions>
    </v-card>

    <v-dialog v-model="confirmDeleteDialog" max-width="400px" persistent>
      <v-card data-testid="dialog-calibration-confirm-delete">
        <v-toolbar flat color="error" dark density="compact">
          <v-icon start>
            mdi-alert
          </v-icon>
          <v-toolbar-title class="text-title-large">
            Confirm Deletion
          </v-toolbar-title>
          <v-spacer />
        </v-toolbar>

        <v-card-text class="pt-2">
          Are you sure you want to delete this dataset calibration?
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" color="grey-darken-1" @click="confirmDeleteDialog = false">
            Cancel
          </v-btn>
          <v-btn color="error" @click="confirmDelete">
            Delete
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-dialog>
</template>
