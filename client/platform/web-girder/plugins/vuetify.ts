import createDiveVuetify, { fromV2VuetifyConfig } from 'dive-common/vuetify/createDiveVuetify';

/** DIVE's Vuetify instance with the server's brand theme (saved in the Vuetify 2 shape) on top. */
export default function getVuetify(brandConfig: unknown) {
  return createDiveVuetify(fromV2VuetifyConfig(brandConfig));
}
