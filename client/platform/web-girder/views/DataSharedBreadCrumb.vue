<script>
import { createLocationValidator, getLocationType } from '@girder/components';

export default {
  inject: ['girderRest'],
  props: {
    location: {
      type: Object,
      required: true,
      validator: createLocationValidator(true),
    },
    readonly: {
      type: Boolean,
      default: false,
    },
    append: {
      type: Array,
      default: () => [],
    },
    rootLocationDisabled: {
      type: Boolean,
      default: false,
    },
  },
  emits: ['crumbclick'],
  data() {
    return {
      loading: false,
      pathBreadcrumb: [],
      // Bumped per fetch; only the newest fetch may write the breadcrumb.
      breadcrumbRequest: 0,
    };
  },
  computed: {
    pathBreadcrumbDeps() {
      return [this.location, this.rootLocationDisabled, this.girderRest.user];
    },
    // have a separate computed to prevent append triggering remote requests
    breadcrumb() {
      const { append } = this;
      return [...this.pathBreadcrumb, ...append];
    },
  },
  watch: {
    // Was a vue-async-computed property (Vue 2 GWC installed the plugin). Same
    // dependencies: what the request reads before its first await.
    pathBreadcrumbDeps: {
      handler() {
        this.fetchPathBreadcrumb();
      },
      immediate: true,
    },
  },
  created() {
    if (!createLocationValidator(!this.rootLocationDisabled)(this.location)) {
      throw new Error('root location cannot be used when root-location-disabled is true');
    }
  },
  methods: {
    async fetchPathBreadcrumb() {
      // vue-async-computed dropped results from superseded runs; do the same, so a
      // slow response for a folder the user already left can't replace the path.
      this.breadcrumbRequest += 1;
      const request = this.breadcrumbRequest;
      this.loading = true;
      try {
        const breadcrumb = await this.buildPathBreadcrumb();
        if (request === this.breadcrumbRequest) {
          this.pathBreadcrumb = breadcrumb;
        }
      } catch (err) {
        // Keep the last breadcrumb, as vue-async-computed did on error.
        console.error(err);
      } finally {
        if (request === this.breadcrumbRequest) {
          this.loading = false;
        }
      }
    },
    async buildPathBreadcrumb() {
      const breadcrumb = [];
      const { rootLocationDisabled, girderRest, location } = this;
      // The reason for this local user variable is that
      // we have to set up reactivity dependancy before the first async function call
      const { user } = girderRest;
      const type = getLocationType(location);
      const { name, _id } = location;
      if (type === 'folder') {
        // The last breadcrumb isn't returned by rootpath.
        if (name) {
          breadcrumb.unshift(this.extractCrumbData(location));
        } else {
          const { data } = await this.girderRest.get(`folder/${_id}`);
          breadcrumb.unshift(this.extractCrumbData(data));
        }
        // Get the rest of the path.
        const { data } = await this.girderRest.get(`folder/${_id}/rootpath_or_relative`);
        data.reverse().forEach((crumb) => {
          breadcrumb.unshift(this.extractCrumbData(crumb.object));
        });
      } else if (type === 'user' || type === 'collection') {
        const { data } = await this.girderRest.get(`${type}/${_id}`);
        breadcrumb.unshift(this.extractCrumbData(data));
      }
      if (!rootLocationDisabled) {
        if (
          type === 'users'
          || (user && breadcrumb.length && breadcrumb[0].type === 'user')
        ) {
          breadcrumb.unshift({ type: 'users' });
        }
        if (
          type === 'collections'
          || (breadcrumb.length && breadcrumb[0].type === 'collection')
        ) {
          breadcrumb.unshift({ type: 'collections' });
        }
        breadcrumb.unshift({ type: 'root' });
      }
      return breadcrumb;
    },
    extractCrumbData(object) {
      return {
        ...object,
        type: object.type ? object.type : object._modelType,
        name: object._modelType !== 'user' ? object.name : object.login,
      };
    },
  },
};
</script>

<template>
  <div
    class="girder-breadcrumb-component"
    data-testid="girder-breadcrumb"
  >
    <v-icon
      v-if="girderRest.user && !readonly"
      :disabled="location._id === girderRest.user._id"
      class="home-button mr-3"
      data-testid="girder-breadcrumb-home"
      color="accent"
      @click="$emit('crumbclick', girderRest.user)"
    >
      $userHome
    </v-icon>
    <v-breadcrumbs
      :items="breadcrumb"
      class="font-weight-bold pa-0"
      data-testid="girder-breadcrumb-items"
    >
      <template #divider>
        <span
          :disabled="readonly"
          class="subheading font-weight-bold"
        >/</span>
      </template>
      <template #item="{ item }">
        <v-breadcrumbs-item
          :disabled="(readonly || breadcrumb.indexOf(item) == breadcrumb.length - 1)"
          tag="a"
          @click="$emit('crumbclick', item)"
        >
          <template v-if="['folder', 'user', 'collection'].indexOf(item.type) !== -1">
            <span class="text-accent">{{ item.name }}</span>
          </template>
          <template v-else-if="item.type === 'users'">
            <v-icon
              size="18"
              class="text-accent"
            >
              $user
            </v-icon>
          </template>
          <template v-else-if="item.type === 'collections'">
            <v-icon
              size="18"
              class="text-accent"
            >
              $collection
            </v-icon>
          </template>
          <template v-else-if="item.type === 'root'">
            <v-icon
              size="18"
              class="text-accent"
            >
              $globe
            </v-icon>
          </template>
          <span v-else>{{ item }}</span>
        </v-breadcrumbs-item>
      </template>
    </v-breadcrumbs>
  </div>
</template>

<style lang="scss">
.girder-breadcrumb-component {
  display: flex;

  .v-breadcrumbs {
    .v-breadcrumbs-divider {
      padding: 0 7px;
    }

    .v-breadcrumbs-item--disabled {
      > * {
        color: inherit !important;
      }
    }

    // v4 draws the link-less crumb with the default cursor.
    .v-breadcrumbs-item:not(.v-breadcrumbs-item--disabled) {
      cursor: pointer;
    }

    // Good to always hold vertical space
    &::after {
      content: "\00a0";
    }
  }
}
</style>
