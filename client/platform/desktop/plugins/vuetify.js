import Vue from 'vue';
import Vuetify from 'vuetify';
import colors from 'vuetify/es5/util/colors';
import { vuetifyConfig as girderVuetifyConfig } from '@girder/components/src';
import { merge } from 'lodash';

import '@mdi/font/css/materialdesignicons.css';
// Vuetify 3/4 class names with Vuetify 2 styles (P0-12). They must load before
// vuetify.min.css so its later component rules still win equal-specificity ties.
import 'dive-common/styles/v4-typography-shim.scss';
import 'dive-common/styles/v3-color-shim.scss';
import 'vuetify/dist/vuetify.min.css';

Vue.use(Vuetify);

const appVuetifyConfig = merge(girderVuetifyConfig, {
  theme: {
    dark: true,
    options: {
      customProperties: true,
    },
    themes: {
      light: {
        accent: colors.blue.lighten1,
        secondary: colors.grey.darken1,
        primary: colors.blue.darken2,
        neutral: colors.grey.lighten5,
      },
      dark: {
        accent: colors.blue.lighten1,
        accentBackground: '#2c7596',
      },
    },
  },
});

export default new Vuetify(appVuetifyConfig);
