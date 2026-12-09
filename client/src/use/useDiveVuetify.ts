/**
 * The only place DIVE reads `$vuetify` breakpoint, theme and application state.
 *
 * Today these are backed by Vuetify 2's `$vuetify.breakpoint`, `$vuetify.theme`
 * and `$vuetify.application`. For Vuetify 3, rewrite this file to use
 * `useDisplay()`, `useTheme()` and `useLayout()` and keep the returned shapes.
 *
 * `$vuetify` is read lazily inside each computed, so calling these composables
 * behaves like reading `$vuetify` in a template: nothing is touched until a
 * value is used.
 */
import { computed, getCurrentInstance } from 'vue';
import type { Framework } from 'vuetify';

function useFramework(): () => Framework {
  const vm = getCurrentInstance();
  if (vm === null) {
    throw new Error('useDiveVuetify composables must be called from setup()');
  }
  return () => {
    const { $vuetify } = vm.proxy;
    if ($vuetify === undefined) {
      throw new Error('Vuetify is undefined');
    }
    return $vuetify;
  };
}

/** Breakpoint state (Vuetify 3: `useDisplay()`). */
export function useDiveDisplay() {
  const vuetify = useFramework();
  return {
    mdAndDown: computed(() => vuetify().breakpoint.mdAndDown),
  };
}

/** Theme state (Vuetify 3: `useTheme()`). */
export function useDiveTheme() {
  const vuetify = useFramework();
  return {
    /** Configured colors of each theme, e.g. `themes.value.dark.accent`. */
    themes: computed(() => vuetify().theme.themes),
  };
}

/** Space taken by app-level layout components (Vuetify 3: `useLayout()`). */
export function useDiveApplication() {
  const vuetify = useFramework();
  return {
    /** Height above the main content: system bar plus app bar. */
    appTopOffset: computed(() => vuetify().application.top + vuetify().application.bar),
  };
}
