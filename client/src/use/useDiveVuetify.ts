/**
 * The only place DIVE reads Vuetify's display, theme and layout state.
 *
 * Backed by Vuetify 4's `useDisplay()`, `useTheme()` and `useLayout()`. The
 * returned shapes are the ones the Vuetify 2 version had (P0-10), so callers
 * didn't change.
 */
import { computed } from 'vue';
import { useDisplay, useLayout, useTheme } from 'vuetify';

/** Breakpoint state. Thresholds are v2's (see createDiveVuetify). */
export function useDiveDisplay() {
  const { mdAndDown } = useDisplay();
  return { mdAndDown };
}

/** Theme state. */
export function useDiveTheme() {
  const theme = useTheme();
  return {
    /** Configured colors of each theme, e.g. `themes.value.dark.accent`. */
    themes: computed(() => Object.fromEntries(
      Object.entries(theme.themes.value).map(([name, value]) => [name, value.colors]),
    ) as Record<string, Record<string, string>>),
  };
}

/** Space taken by app-level layout components. */
export function useDiveApplication() {
  const { mainRect } = useLayout();
  return {
    /** Height above the main content: system bar plus app bar. */
    appTopOffset: computed(() => mainRect.value.top),
  };
}
