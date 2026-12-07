import Vue from 'vue';
import Vuetify from 'vuetify';
import colors from 'vuetify/es5/util/colors';
import { merge } from 'lodash';

import '@mdi/font/css/materialdesignicons.css';
// Vuetify 3/4 class names with Vuetify 2 styles (P0-12). They must load before
// vuetify.min.css so its later component rules still win equal-specificity ties.
import 'dive-common/styles/v4-typography-shim.scss';
import 'dive-common/styles/v3-color-shim.scss';
import 'vuetify/dist/vuetify.min.css';
import { ThemeOptions } from 'vuetify/types/services/theme';
import { vuetifyConfig } from '@girder/components/src';

Vue.use(Vuetify);

function getVuetify(config: unknown) {
  const theme: ThemeOptions = {
    dark: true,
    options: {
      customProperties: true,
    },
    themes: {
      dark: {
        accent: colors.blue.lighten1,
        accentBackground: '#2c7596',
      },
    },
  };
  const appVuetifyConfig = merge(vuetifyConfig, config, { theme });
  return new Vuetify(appVuetifyConfig);
}

export default getVuetify;
