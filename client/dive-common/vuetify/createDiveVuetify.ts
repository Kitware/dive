/**
 * The one Vuetify 4 instance factory for desktop and web.
 *
 * Everything here aims to keep DIVE looking as it did on Vuetify 2. Each choice
 * that changes or restores a look is a row in the migration's CSS change ledger
 * (G-n below). Tune these against the parity harness, not by eye.
 *
 * Sass-level settings (type scale, breakpoints for CSS, button text) live in
 * `./settings.scss`, which vite-plugin-vuetify compiles Vuetify's styles with.
 */
import { createVuetify, type ThemeDefinition, type VuetifyOptions } from 'vuetify';
import { aliases as mdiAliases, mdi } from 'vuetify/iconsets/mdi';
import colors from 'vuetify/util/colors';
import { merge } from 'lodash';

import '@mdi/font/css/materialdesignicons.css';
import 'vuetify/styles';
import './v2-compat.scss';

/**
 * Vuetify 2's built-in theme colors. v4 ships different defaults (e.g. error
 * #B00020), so every key DIVE or girder_web_components used is set explicitly.
 */
const v2Defaults = {
  primary: '#1976D2',
  secondary: '#424242',
  accent: '#82B1FF',
  error: '#FF5252',
  info: '#2196F3',
  success: '#4CAF50',
  warning: '#FB8C00',
};

/**
 * DIVE's themes as they resolved on Vuetify 2: v2 defaults, then
 * girder_web_components' `vuetifyConfig`, then DIVE's own overrides.
 * GWC is not imported for this, so the desktop build doesn't depend on it.
 */
const themes: Record<string, ThemeDefinition> = {
  light: {
    dark: false,
    colors: {
      ...v2Defaults,
      primary: colors.blue.darken2,
      secondary: colors.grey.darken1,
      accent: colors.blue.lighten1,
      error: colors.red.base,
      info: colors.lightBlue.lighten1,
      neutral: colors.grey.lighten5,
      dropzone: colors.grey.lighten3,
      highlight: colors.yellow.lighten4,
    },
  },
  dark: {
    dark: true,
    colors: {
      ...v2Defaults,
      primary: colors.lightBlue.darken3,
      secondary: colors.grey.base,
      accent: colors.blue.lighten1,
      accentBackground: '#2c7596',
      dropzone: colors.grey.darken2,
      highlight: colors.grey.darken2,
      // G-7: v2's dark page and card backgrounds.
      background: '#121212',
      surface: '#1E1E1E',
    },
  },
};

/**
 * Icon aliases girder_web_components registered on Vuetify 2
 * (`$vuetify.icons.values.*`), on top of Vuetify's own mdi aliases.
 */
const girderIconAliases = {
  alert: 'mdi-alert-circle',
  bitbucket: 'mdi-bitbucket',
  box_com: 'mdi-package',
  chevron: 'mdi-chevron-right',
  circle: 'mdi-checkbox-blank-circle',
  collection: 'mdi-file-tree',
  download: 'mdi-download',
  edit: 'mdi-pencil',
  externalLink: 'mdi-open-in-new',
  file: 'mdi-file',
  fileMultiple: 'mdi-file-multiple',
  fileNew: 'mdi-file-plus',
  fileUpload: 'mdi-file-upload',
  folder: 'mdi-folder',
  folderNonPublic: 'mdi-folder-key',
  folderNew: 'mdi-folder-plus',
  github: 'mdi-github-circle',
  globe: 'mdi-earth',
  globus: 'mdi-earth',
  google: 'mdi-google',
  group: 'mdi-account-multiple',
  item: 'mdi-file',
  linkedin: 'mdi-linkedin',
  lock: 'mdi-lock',
  login: 'mdi-login',
  logout: 'mdi-logout',
  more: 'mdi-dots-horizontal',
  otp: 'mdi-shield-key',
  preview: 'mdi-file-find',
  search: 'mdi-magnify',
  settings: 'mdi-tune',
  user: 'mdi-account',
  userHome: 'mdi-home-account',
  view: 'mdi-eye',
};

export const diveVuetifyOptions: VuetifyOptions = {
  theme: {
    // G-9: v4 defaults to 'system'.
    defaultTheme: 'dark',
    // `text-primary-lighten-3`, `--v-theme-error-lighten-3`, ... (P0-12 color names).
    variations: {
      colors: ['primary', 'secondary', 'accent', 'error', 'info', 'success', 'warning'],
      lighten: 5,
      darken: 5,
    },
    themes,
  },
  icons: {
    defaultSet: 'mdi',
    // G-26: v2's alert icons (`$warning`/`$error`); v4 uses alert-circle / close-circle.
    aliases: {
      ...mdiAliases,
      ...girderIconAliases,
      warning: 'mdi-exclamation',
      error: 'mdi-alert',
      // v2's clear icon was a plain X; v4 defaults to the filled close-circle.
      clear: 'mdi-close',
    },
    sets: { mdi },
  },
  // G-10: v2's breakpoints. v2 thresholds were 960 / 1280 / 1920 minus a 16px
  // scrollbar, so md starts at 960, lg at 1264 and xl at 1904. `useDiveDisplay()`
  // reads these. `settings.scss` sets the same values for the CSS media queries.
  display: {
    mobileBreakpoint: 'md',
    thresholds: {
      xs: 0,
      sm: 600,
      md: 960,
      lg: 1264,
      xl: 1904,
      xxl: 2560,
    },
  },
  // Starting point for v2 density; tune with the parity harness (P1-7, Phase 2).
  defaults: {
    // G-1: v2 icons were 24px; v4 sizes them in em.
    VIcon: { size: 24 },
    // persistentClear: v2 showed the clear X whenever a value was set; v4 only on hover/focus.
    VTextField: { density: 'compact', variant: 'underlined', persistentClear: true },
    VSelect: { density: 'compact', variant: 'underlined' },
    VCombobox: { density: 'compact', variant: 'underlined' },
    VAutocomplete: { density: 'compact', variant: 'underlined' },
    VTextarea: { variant: 'underlined' },
    VFileInput: { density: 'compact', variant: 'underlined', persistentClear: true },
    // G-18: v2 drew a checked v-checkbox in primary on DIVE's dark app (v4 uses
    // the text color) and DIVE's checkboxes were mostly `dense`, whose glyph was
    // 20px. The nested VIcon default reaches only icons inside a v-checkbox, so
    // bare v-checkbox-btn (v2 v-simple-checkbox: 24px, text color) is unchanged.
    // An explicit `color` or `<v-icon size>` still wins.
    VCheckbox: {
      density: 'compact',
      color: 'primary',
      VIcon: { size: 20 },
    },
    VSwitch: { density: 'compact', color: 'primary', inset: false },
    VSlider: { density: 'compact', color: 'primary' },
    // Vuetify defaults eager:true so every tooltip mounts into the shared
    // overlay container up front; false mounts content on first open instead.
    VTooltip: { location: 'bottom', eager: false },
    // G-27: v2 card-action buttons kept the button default (elevated) with 8px
    // padding; v4's VCardActions makes them slim (8px, kept) text buttons.
    // `variant="text"` on a button still wins.
    VCardActions: { VBtn: { variant: 'elevated' } },
  },
};

const V4_THEME_KEYS = ['dark', 'colors', 'variables'];

/**
 * Brand configs saved for Vuetify 2 (`theme.themes.dark.primary`, `theme.dark`)
 * become Vuetify 4 options (`theme.themes.dark.colors.primary`,
 * `theme.defaultTheme`). Options already in the v4 shape pass through.
 */
export function fromV2VuetifyConfig(config: unknown): Partial<VuetifyOptions> {
  if (!config || typeof config !== 'object') {
    return {};
  }
  const { theme, ...rest } = config as Record<string, unknown>;
  if (!theme || typeof theme !== 'object') {
    return rest as Partial<VuetifyOptions>;
  }
  // v2's `options` (customProperties etc.) has no v4 counterpart and is dropped.
  const { dark, themes: v2Themes, ...themeRest } = theme as Record<string, unknown>;
  delete themeRest.options;
  const convertedThemes: Record<string, unknown> = {};
  Object.entries((v2Themes ?? {}) as Record<string, Record<string, unknown>>)
    .forEach(([name, value]) => {
      const colorEntries = Object.entries(value).filter(([key]) => !V4_THEME_KEYS.includes(key));
      const kept = Object.fromEntries(
        Object.entries(value).filter(([key]) => V4_THEME_KEYS.includes(key)),
      );
      convertedThemes[name] = merge(kept, { colors: Object.fromEntries(colorEntries) });
    });
  const converted: Record<string, unknown> = { ...themeRest, themes: convertedThemes };
  if (typeof dark === 'boolean' && themeRest.defaultTheme === undefined) {
    converted.defaultTheme = dark ? 'dark' : 'light';
  }
  return { ...rest, theme: converted } as Partial<VuetifyOptions>;
}

/** Builds DIVE's Vuetify instance; `customConfig` (e.g. a web brand's) wins. */
export default function createDiveVuetify(customConfig?: Partial<VuetifyOptions> | null) {
  return createVuetify(merge({}, diveVuetifyOptions, customConfig ?? {}));
}
