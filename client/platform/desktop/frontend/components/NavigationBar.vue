<script lang="ts">
import {
  computed, defineComponent, onBeforeUnmount, onMounted, ref,
} from 'vue';
import { useRouter } from 'vue-router';
import JobTab from './JobTab.vue';
import AnnotationOtherMenu from './AnnotationOtherMenu.vue';
import { desktopDestinations, navigationOverflow, DesktopDestination } from './desktopNavigation';
import { lastAnnotation } from '../store/dataset';
import { viamePathValid } from '../store/settings';

export default defineComponent({
  components: { JobTab, AnnotationOtherMenu },
  props: { name: { type: String, default: 'DIVE' } },
  setup() {
    const router = useRouter();
    const container = ref<{ $el: Node }>();
    const width = ref(Infinity);
    const destinations = computed(() => {
      const items: DesktopDestination[] = desktopDestinations.filter((item) => {
        if (item.name === 'addons' && !viamePathValid.value) return false;
        return router.getRoutes().some((route) => route.name === item.name);
      });
      if (lastAnnotation.value) {
        items.unshift({
          name: 'viewer',
          label: 'Resume',
          icon: 'mdi-history',
          params: { id: lastAnnotation.value.id },
          title: `Resume editing ${lastAnnotation.value.name}`,
        });
      }
      return items;
    });
    const navigation = computed(() => navigationOverflow(destinations.value, width.value));
    const tabWidth = computed(() => `${Math.min(100, width.value / 4)}px`);
    let observer: ResizeObserver;
    onMounted(() => {
      if (!container.value) return;
      // v-tabs renders a fragment, so `$el` can be its leading text anchor.
      const root: Node = container.value.$el;
      const el = root instanceof Element ? root : (root as CharacterData).nextElementSibling;
      if (!el) return;
      width.value = el.clientWidth;
      observer = new ResizeObserver(([entry]) => { width.value = entry.contentRect.width; });
      observer.observe(el);
    });
    onBeforeUnmount(() => observer?.disconnect());
    return { container, navigation, tabWidth };
  },
});
</script>

<template>
  <v-app-bar data-testid="topbar-app-bar">
    <!-- Vuetify applies toolbar height and background styles to direct-child tabs. -->
    <v-tabs ref="container" stacked show-arrows="never" class="desktop-nav-tabs desktop-navigation" color="accent" :style="{ '--desktop-tab-width': tabWidth }" data-testid="topbar-nav-tabs">
      <template v-for="item in navigation.visible">
        <job-tab v-if="item.name === 'jobs'" :key="item.name" />
        <v-tab v-else :key="item.name" :to="{ name: item.name, params: item.params }" :title="item.title" :data-testid="`topbar-${item.name}-tab`">
          {{ item.label }}<v-icon>{{ item.icon }}</v-icon>
        </v-tab>
      </template>
      <annotation-other-menu v-if="navigation.hidden.length" :destinations="navigation.hidden" />
    </v-tabs>
  </v-app-bar>
</template>

<style lang="scss">
@import './navTabs.scss';
.desktop-navigation { flex: 1; min-width: 0; }
.desktop-navigation .v-slide-group__prev, .desktop-navigation .v-slide-group__next { display: none !important; }
.desktop-navigation .v-tab { min-width: var(--desktop-tab-width); max-width: var(--desktop-tab-width); }
</style>
