import colors from 'vuetify/util/colors';
import { merge } from 'lodash';
import createDiveVuetify, { fromV2VuetifyConfig } from 'dive-common/vuetify/createDiveVuetify';

/**
 * On Vuetify 2 the web app's light theme came from girder_web_components'
 * vuetifyConfig, not DIVE's desktop light theme. Keep those colors for brands
 * that turn the dark theme off.
 */
const girderLightColors = {
  primary: colors.lightBlue.darken1,
  secondary: colors.blueGrey.base,
  accent: colors.lightBlue.darken1,
};

/** DIVE's Vuetify instance with the server's brand theme (saved in the Vuetify 2 shape) on top. */
export default function getVuetify(brandConfig: unknown) {
  return createDiveVuetify(merge(
    { theme: { themes: { light: { colors: girderLightColors } } } },
    fromV2VuetifyConfig(brandConfig),
  ));
}
