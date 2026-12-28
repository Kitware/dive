<script>
import { defineComponent } from 'vue';

import {
  GirderDataBrowser,
  GirderUpload,
  GirderUpsertFolder,
  GirderBreadcrumb,
  GirderAccessControl,
  getLocationType,
  isRootLocation,
  createLocationValidator,
} from '@girder/components';
import { clampPage } from '../browserPages';
import DataSharedBreadCrumb from './DataSharedBreadCrumb.vue';

export default defineComponent({
  components: {
    GirderAccessControl,
    GirderBreadcrumb,
    GirderUpload,
    GirderUpsertFolder,
    GirderDataBrowser,
    DataSharedBreadCrumb,
  },

  inject: ['girderRest'],

  props: {
    modelValue: {
      type: Array,
      default: () => [],
    },
    location: {
      type: /** @type {import('vue').PropType<Record<string, unknown> | null>} */ (Object),
      validator: createLocationValidator(true),
      default: null,
    },
    rootLocationDisabled: {
      type: Boolean,
      default: false,
    },
    noAccessControl: {
      type: Boolean,
      default: false,
    },
    selectable: {
      type: Boolean,
      default: false,
    },
    dragEnabled: {
      type: Boolean,
      default: false,
    },
    uploadEnabled: {
      type: Boolean,
      default: false,
    },
    newFolderEnabled: {
      type: Boolean,
      default: false,
    },
    uploadMaxShow: {
      type: Number,
      default: 0,
    },
    uploadMultiple: {
      type: Boolean,
      default: false,
    },
    uploadAccept: {
      type: String,
      default: '*',
    },
    preUpload: {
      type: Function,
      default: async () => {},
    },
    postUpload: {
      type: Function,
      default: async () => {},
    },
    preUpsert: {
      type: Function,
      default: async () => {},
    },
    postUpsert: {
      type: Function,
      default: async () => {},
    },
    itemsPerPage: {
      type: Number,
      default: 10,
    },
    itemsPerPageOptions: {
      type: Array,
      default: () => ([10, 25, 50]),
    },
    /** The page to open on. Key this component by location so each one opens on its own page. */
    page: {
      type: Number,
      default: 1,
    },
  },

  emits: [
    'update:modelValue',
    'update:location',
    'update:itemsPerPage',
    'update:page',
    'rowclick',
    'drag',
    'dragstart',
    'dragend',
    'drop',
  ],

  data() {
    return {
      // GWC's DataBrowser takes v-data-table options, not an items-per-page prop.
      tableOptions: { itemsPerPage: this.itemsPerPage, page: this.page },
      uploaderDialog: false,
      newFolderDialog: false,
      lazyLocation: null,
      collectionAndFolderMenu: {
        show: false,
        x: 0,
        y: 0,
      },
      actOnItem: null,
      showAccessControlDialog: false,
      hasAccessPermission: false,
    };
  },

  computed: {
    // A copy: GWC's DataTable pushes into the `selected` array it was given.
    internalSelected() {
      return [...this.modelValue];
    },
    internalLocation: {
      get() {
        const { location, lazyLocation } = this;
        if (location) {
          return location;
        } if (lazyLocation) {
          return lazyLocation;
        }
        return { type: 'root' };
      },
      set(newVal) {
        this.lazyLocation = newVal;
        this.$emit('update:location', newVal);
      },
    },
    uploadDest() {
      const { internalLocation } = this;
      return (internalLocation && getLocationType(internalLocation) === 'folder')
        ? internalLocation
        : null;
    },
    shouldShowUpload() {
      return this.uploadEnabled
        && !isRootLocation(this.internalLocation)
        && this.girderRest.user
        && this.uploadDest;
    },
  },

  watch: {
    itemsPerPage(itemsPerPage) {
      if (itemsPerPage !== this.tableOptions.itemsPerPage) {
        this.tableOptions = { ...this.tableOptions, itemsPerPage, page: 1 };
      }
    },
    location() {
      // GWC goes to page 1 on any new location object, even the same folder with its details
      // loaded. It does so on the options it holds, so a copy keeps the page.
      this.tableOptions = { ...this.tableOptions };
    },
    'tableOptions.page': function onPageChange(page) {
      this.$emit('update:page', page);
    },
  },

  created() {
    if (!createLocationValidator(!this.rootLocationDisabled)(this.internalLocation)) {
      throw new Error('root location cannot be used when root-location-disabled is true');
    }
  },

  mounted() {
    // Vuetify only corrects an out-of-range page when the page count changes, which misses a
    // list that has shrunk to a single page.
    this.$watch(() => this.$refs.girderBrowser?.serverItemsLength, (total) => {
      const { itemsPerPage, page } = this.tableOptions;
      const lastPage = total ? clampPage(page, itemsPerPage, total) : page;
      if (lastPage !== page) {
        this.tableOptions = { itemsPerPage, page: lastPage };
      }
    });
  },

  methods: {
    isRootLocation,
    refresh() {
      this.$refs.girderBrowser.refresh();
    },
    postUploadInternal() {
      // postUpload is an example of using hooks for greater control of component behavior.
      // here, we can complete the dialog disappear animation before the upload UI resets.
      this.$refs.girderBrowser.refresh();
      this.uploaderDialog = false;
      return Promise.all([
        new Promise((resolve) => setTimeout(resolve, 400)),
        this.postUpload(),
      ]);
    },
    postUpsertInternal() {
      this.$refs.girderBrowser.refresh();
      this.newFolderDialog = false;
      return Promise.all([
        new Promise((resolve) => setTimeout(resolve, 400)),
        this.postUpsert(),
      ]);
    },
    updateOptions(options) {
      const { itemsPerPage, page } = this.tableOptions;
      if (options.itemsPerPage !== itemsPerPage || options.page !== page) {
        this.tableOptions = { itemsPerPage: options.itemsPerPage, page: options.page };
      }
      if (options.itemsPerPage !== this.itemsPerPage) {
        this.$emit('update:itemsPerPage', options.itemsPerPage);
      }
    },
    rowRightClick({ row, event: e }) {
      // currently there is only one item on the menu. so when no access control, there is no menu.
      if (this.noAccessControl) {
        return;
      }
      if (['collection', 'folder'].indexOf(row._modelType) !== -1) {
        e.preventDefault();
        this.collectionAndFolderMenu.show = false;
        this.collectionAndFolderMenu.x = e.clientX;
        this.collectionAndFolderMenu.y = e.clientY;
        this.actOnItem = row;
        this.$nextTick(() => {
          this.collectionAndFolderMenu.show = true;
        });
      }
    },
  },
});
</script>

<template>
  <v-card
    class="girder-data-browser-snippet"
    data-testid="girder-data-browser"
  >
    <girder-data-browser
      ref="girderBrowser"
      v-model:location="internalLocation"
      :selectable="selectable"
      :draggable="dragEnabled"
      :root-location-disabled="rootLocationDisabled"
      :selected="internalSelected"
      :options="tableOptions"
      :items-per-page-options="itemsPerPageOptions"
      @update:options="updateOptions"
      @update:selected="$emit('update:modelValue', [...$event])"
      @row-click="$emit('rowclick', $event)"
      @row-right-click="rowRightClick"
      @drag="$emit('drag', $event)"
      @drag-start="$emit('dragstart', $event)"
      @drag-end="$emit('dragend', $event)"
      @drop="$emit('drop', $event)"
    >
      <template #breadcrumb="props">
        <DataSharedBreadCrumb
          :location="props.location"
          :root-location-disabled="props.rootLocationDisabled"
          @crumbclick="props.changeLocation($event)"
        />
      </template>
      <template #headerwidget>
        <slot name="headerwidget" />
        <v-dialog
          v-if="shouldShowUpload"
          v-model="uploaderDialog"
          max-width="800px"
        >
          <template #activator="{ props }">
            <v-btn
              class="ma-0"
              variant="text"
              size="small"
              v-bind="props"
            >
              <v-icon
                class="mr-1"
                color="accent"
              >
                $fileNew
              </v-icon>
              <span class="hidden-xs">Upload</span>
            </v-btn>
          </template>
          <girder-upload
            :dest="uploadDest"
            :pre-upload="preUpload"
            :post-upload="postUploadInternal"
            :multiple="uploadMultiple"
            :max-show="uploadMaxShow"
            :accept="uploadAccept"
          />
        </v-dialog>
        <v-dialog
          v-if="newFolderEnabled && !isRootLocation(internalLocation) && girderRest.user"
          v-model="newFolderDialog"
          max-width="800px"
        >
          <template #activator="{ props }">
            <v-btn
              class="ma-0"
              variant="text"
              size="small"
              v-bind="props"
            >
              <v-icon
                class="mr-1"
                color="accent"
              >
                $folderNew
              </v-icon>
              <span class="hidden-xs">New Folder</span>
            </v-btn>
          </template>
          <girder-upsert-folder
            :key="internalLocation._id"
            data-testid="dialog-new-folder"
            :location="internalLocation"
            :pre-upsert="preUpsert"
            :post-upsert="postUpsertInternal"
            @dismiss="newFolderDialog = false"
          />
        </v-dialog>
      </template>
      <template #row="props">
        <slot
          v-bind="props"
          name="row"
        />
      </template>
    </girder-data-browser>
    <v-menu
      v-model="collectionAndFolderMenu.show"
      :target="[collectionAndFolderMenu.x, collectionAndFolderMenu.y]"
      location="bottom start"
    >
      <v-list
        density="compact"
        data-testid="girder-row-context-menu"
      >
        <v-list-item
          :disabled="!hasAccessPermission"
          @click="showAccessControlDialog = true"
        >
          <v-list-item-title>Access control</v-list-item-title>
        </v-list-item>
      </v-list>
    </v-menu>
    <v-dialog
      v-model="showAccessControlDialog"
      max-width="700px"
      persistent
      eager
      scrollable
    >
      <girder-access-control
        v-if="actOnItem"
        v-model:has-permission="hasAccessPermission"
        data-testid="dialog-access-control"
        :model="actOnItem"
        @close="showAccessControlDialog = false"
        @model-access-changed="$refs.girderBrowser.refresh()"
      />
    </v-dialog>
  </v-card>
</template>

<style lang="scss" src="dive-common/girderDataBrowser.scss"></style>
