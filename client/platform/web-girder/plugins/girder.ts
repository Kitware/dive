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
 * - `logout`: clear the client session and emit `userLoggedOut` immediately,
 *   then revoke the token in the background. GWC awaits
 *   `DELETE user/authentication` first, which can hang for seconds and block
 *   the browser connection pool (and the UI) after local logout. DIVE also
 *   persists the token in localStorage.
 */
class DiveRestClient extends RestClient {
  getUri(config?: AxiosRequestConfig): string {
    return this._axios.getUri(config);
  }

  async logout() {
    if (!this.token) {
      return;
    }
    const { token } = this;
    this.token = null;
    // GWC types `user` as non-null, but it is null while logged out.
    (this as { user: unknown }).user = null;
    window.localStorage.removeItem('girderToken');
    // GWC also stores a cookie when setLocalCookie is true.
    document.cookie = 'girderToken=; Max-Age=0; path=/';
    this.emit('userLoggedOut');
    // Do not await: a stuck revoke must not hold the connection pool or delay
    // callers (GWC's login() awaits logout). Short timeout so it cannot linger.
    this.delete('user/authentication', {
      headers: { 'Girder-Token': token },
      timeout: 5000,
    }).catch(() => undefined);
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
  // DIVE's own components.
  app.provide('girderRest', girderRest);
}

export default girderRest;
