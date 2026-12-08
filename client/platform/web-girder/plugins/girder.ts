import { shallowReactive, toRef, type App } from 'vue';
import type { AxiosRequestConfig } from 'axios';
import { RestClient } from '@girder/components';

/**
 * DIVE's Girder client: girder_web_components' Vue 3 RestClient, plus what the
 * Vue 2 one (a Vue instance wrapping axios) gave DIVE for free.
 *
 * - `shallowReactive`: the Vue 2 client's `user` / `token` were reactive, and
 *   templates, computeds and route guards still read them. Shallow, so the
 *   wrapped axios instance and event emitter stay plain objects.
 * - `getUri`: the Vue 2 client was an axios instance; the Vue 3 one keeps axios
 *   in `_axios`.
 */
class DiveRestClient extends RestClient {
  getUri(config?: AxiosRequestConfig): string {
    // eslint-disable-next-line no-underscore-dangle
    return this._axios.getUri(config);
  }
}

const girderRest = shallowReactive(new DiveRestClient({ apiRoot: 'api/v1' }));
// The token DIVE saved at login, as on Vue 2. Always overwrite GWC's constructor
// default: with no girderToken cookie it parses `location.hash` and, when the hash
// holds no OAuth token, returns the whole hash (e.g. "#/shared") as the token.
girderRest.token = window.localStorage.getItem('girderToken') || null;

export function useGirderRest() {
  return girderRest;
}

/**
 * What GWC's components `inject('girder')`: the shape its `useGirderClient()`
 * returns. Built on DIVE's one client instead of calling `useGirderClient()`,
 * which would construct a second RestClient (and GWC's plugin, which would also
 * create a second Vuetify instance).
 */
export function provideGirder(app: App) {
  app.provide('girder', {
    rest: girderRest,
    user: toRef(girderRest, 'user'),
    token: toRef(girderRest, 'token'),
    apiRoot: toRef(girderRest, 'apiRoot'),
  });
  // DIVE's own components and the local job list.
  app.provide('girderRest', girderRest);
  app.provide('notificationBus', girderRest);
}

export default girderRest;
