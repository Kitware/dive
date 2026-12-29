<script lang="ts">
import { defineComponent, PropType } from 'vue';
import { HeadTailEnd, otherEnd } from 'vue-media-annotator/headTail';
import { EditAnnotationTypes } from 'vue-media-annotator/layers/';

export default defineComponent({
  name: 'DeleteControls',

  props: {
    selectedFeatureHandle: {
      type: Number,
      required: true,
    },
    /** Points lassoed together for deletion */
    selectedPointCount: {
      type: Number,
      default: 0,
    },
    editingMode: {
      type: [String, Boolean] as PropType<EditAnnotationTypes | boolean>,
      required: true,
    },
    /** The only end of the line being edited, when it has just a head or a tail */
    loneLinePoint: {
      type: String as PropType<HeadTailEnd | null>,
      default: null,
    },
    /** The next click places the missing end */
    placingLinePoint: {
      type: Boolean,
      default: false,
    },
  },

  emits: ['delete-point', 'delete-annotation', 'add-hole', 'add-polygon', 'place-line-point', 'finish-line-point'],

  computed: {
    disabled(): boolean {
      if (this.selectedFeatureHandle < 0 && this.editingMode === false) {
        return true;
      }
      if (this.editingMode === 'rectangle') {
        return true; // deleting rectangle is unsupported
      }
      if (this.editingMode === 'Point') {
        return true; // Point mode uses reset instead of delete
      }
      return false;
    },
    pointsLabel(): string {
      return `${this.selectedPointCount} ${this.selectedPointCount === 1 ? 'pt' : 'pts'}`;
    },
    isPolygonMode(): boolean {
      return this.editingMode === 'Polygon';
    },
    missingLinePoint(): HeadTailEnd | null {
      return this.loneLinePoint && otherEnd(this.loneLinePoint);
    },
    editModeIcon(): string {
      if (this.editingMode === 'Polygon') return 'mdi-vector-polygon';
      if (this.editingMode === 'LineString') return 'mdi-vector-line';
      if (this.editingMode === 'rectangle') return 'mdi-vector-square';
      return 'mdi-shape';
    },
  },

  methods: {
    deleteSelected() {
      if (this.disabled) {
        throw new Error('Cannot delete while disabled!');
      }
      if (this.selectedPointCount > 0 || this.selectedFeatureHandle >= 0) {
        this.$emit('delete-point');
      } else {
        this.$emit('delete-annotation');
      }
    },
    addHole() {
      this.$emit('add-hole');
    },
    addPolygon() {
      this.$emit('add-polygon');
    },
  },
});
</script>

<template>
  <span data-testid="editbar-delete-controls" class="mx-1 d-flex align-center">
    <!-- Add Polygon button - shown in polygon edit mode -->
    <v-tooltip
      v-if="isPolygonMode"
      location="bottom"
    >
      <template #activator="{ props }">
        <v-btn
          color="primary"
          variant="flat"
          size="small"
          class="mr-1"
          v-bind="props"
          @click="addPolygon"
        >
          <v-icon size="small">
            mdi-vector-polygon
          </v-icon>
          <v-icon
            size="x-small"
            class="ml-n1"
          >
            mdi-plus-circle-outline
          </v-icon>
        </v-btn>
      </template>
      <span>Add another polygon</span>
    </v-tooltip>

    <!-- Add Hole button - shown in polygon edit mode -->
    <v-tooltip
      v-if="isPolygonMode"
      location="bottom"
    >
      <template #activator="{ props }">
        <v-btn
          color="primary"
          variant="flat"
          size="small"
          class="mr-1"
          v-bind="props"
          @click="addHole"
        >
          <v-icon size="small">
            mdi-vector-polygon
          </v-icon>
          <v-icon
            size="x-small"
            class="ml-n1"
          >
            mdi-minus-circle-outline
          </v-icon>
        </v-btn>
      </template>
      <span>Add hole to polygon</span>
    </v-tooltip>

    <!-- Shown while a line has only its head or its tail -->
    <v-tooltip
      v-if="loneLinePoint"
      location="bottom"
    >
      <template #activator="{ props }">
        <v-btn
          v-if="placingLinePoint"
          color="success"
          variant="flat"
          size="small"
          class="mr-1"
          data-testid="finish-line-point"
          v-bind="props"
          @click="$emit('finish-line-point')"
        >
          <v-icon start>
            mdi-check
          </v-icon>
          Done
        </v-btn>
        <v-btn
          v-else
          color="primary"
          variant="flat"
          size="small"
          class="mr-1"
          data-testid="place-line-point"
          v-bind="props"
          @click="$emit('place-line-point')"
        >
          <v-icon start>
            mdi-plus
          </v-icon>
          Add {{ missingLinePoint }}
        </v-btn>
      </template>
      <span v-if="placingLinePoint">Keep only the {{ loneLinePoint }}</span>
      <span v-else>Place the {{ missingLinePoint }} to make a line</span>
    </v-tooltip>

    <!-- Delete button -->
    <v-tooltip
      v-if="!disabled"
      location="bottom"
    >
      <template #activator="{ props }">
        <v-btn
          color="error"
          variant="flat"
          size="small"
          v-bind="props"
          @click="deleteSelected"
        >
          <span class="mr-1 text-body-medium font-weight-bold">DEL</span>
          <span v-if="selectedPointCount > 0">{{ pointsLabel }}</span>
          <span v-else-if="selectedFeatureHandle >= 0">
            pt{{ selectedFeatureHandle }}
          </span>
          <v-icon
            v-else
            size="small"
          >
            {{ editModeIcon }}
          </v-icon>
        </v-btn>
      </template>
      <span v-if="selectedPointCount > 0">Delete the selected points</span>
      <span v-else-if="selectedFeatureHandle >= 0">Delete point {{ selectedFeatureHandle }}</span>
      <span v-else-if="editingMode">Delete {{ editingMode }}</span>
    </v-tooltip>
  </span>
</template>
