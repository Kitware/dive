import { createApp } from 'vue';
import VueGtag from 'vue-gtag';
import * as Sentry from '@sentry/vue';
import Girder from '@girder/components/src';

import registerNotifications from 'vue-media-annotator/notificatonBus';
import promptService from 'dive-common/vue-utilities/prompt-service';
import vMousetrap from 'dive-common/vue-utilities/v-mousetrap';

import getVuetify from './plugins/vuetify';
import girderRest from './plugins/girder';
import App from './App.vue';
import './store';
import router from './router';
import { bindWebGirderRouter } from './store/useLocation';
import { useBrand } from './store/useBrand';
import { useConfig } from './store/useConfig';
import { useUser } from './store/useUser';
import { reportHandledPromiseRejection } from './reportHandledPromiseRejection';

bindWebGirderRouter(router);

const app = createApp(App);
app.use(vMousetrap);

if (
  process.env.NODE_ENV === 'production'
  && window.location.hostname !== 'localhost'
) {
  Sentry.init({
    app,
    dsn: process.env.VUE_APP_SENTRY_DSN,
    logErrors: true,
    release: process.env.VUE_APP_GIT_HASH,
    environment: (window.location.hostname === 'viame.kitware.com')
      ? 'production' : 'development',
  });
  app.use(VueGtag, {
    config: { id: process.env.VUE_APP_GTAG },
  }, router);
}

Promise.all([
  useBrand().loadBrand(),
  useConfig().loadConfig(),
  girderRest.fetchUser(),
]).then(() => {
  const { user } = girderRest;
  useUser().setUser(user ? {
    admin: user.admin,
    email: user.email,
    firstName: user.firstName,
    login: user.login,
    lastName: user.lastName,
    status: user.status,
  } : null);
  const vuetify = getVuetify(useBrand().getBrandData()?.vuetify);
  app
    // vue-router 4 starts the initial navigation when it is installed, so
    // install it only once the user is known: the route guards read
    // girderRest.user and would otherwise send a signed-in user to Login.
    .use(router)
    .use(vuetify)
    .use(promptService(vuetify))
    // girder_web_components is still the Vue 2 build until Phase 3 (P3-1).
    .use(Girder)
    .provide('girderRest', girderRest)
    .provide('notificationBus', girderRest) // gwc.JobList expects this
    .provide('vuetify', vuetify)
    .mount('#app')
    .$promptAttach();

  /** Start notification stream if everything else succeeds */
  registerNotifications(girderRest).connect();
}).catch((reason) => {
  reportHandledPromiseRejection('app bootstrap (brand, config, or user)', reason);
  const el = document.getElementById('app');
  if (el) {
    el.innerHTML = `
      <div style="padding: 1.5rem; font-family: system-ui, sans-serif; max-width: 40rem;">
        <h1 style="font-size: 1.25rem; margin-top: 0;">Unable to start DIVE</h1>
        <p>Brand settings, server configuration, or sign-in could not be loaded.
        Please refresh the page or contact your administrator.</p>
        <p style="color: #666; font-size: 0.875rem;">
        Technical details are in the browser developer console.</p>
      </div>`;
  }
});
