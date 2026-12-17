/**
 * Installs DIVE's Vuetify 4 instance on every @vue/test-utils mount, and the
 * browser APIs Vuetify 4 reads that jsdom does not provide.
 */
/* eslint-disable class-methods-use-this, import/no-extraneous-dependencies -- test setup and jsdom shims */
import { config } from '@vue/test-utils';
import createDiveVuetify from 'dive-common/vuetify/createDiveVuetify';

if (typeof window !== 'undefined') {
  if (!('ResizeObserver' in window)) {
    class ResizeObserverStub {
      observe() { /* jsdom has no layout */ }

      unobserve() { /* jsdom has no layout */ }

      disconnect() { /* jsdom has no layout */ }
    }
    Object.assign(window, { ResizeObserver: ResizeObserverStub });
    Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
  }
  if (!window.matchMedia) {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    });
  }
}

config.global.plugins.push(createDiveVuetify());

// P4-2: the suite is free of `[Vue warn]` output, so keep it that way: any Vue
// warning raised while mounting fails the test instead of scrolling past.
config.global.config = {
  ...config.global.config,
  warnHandler: (msg, _instance, trace) => {
    // shallowMount renders stubs as custom elements, and jsdom refuses to set
    // props like `prefix` / `attributes` that clash with read-only DOM
    // properties. That is a stubbing artifact, not an app warning.
    if (/^Failed setting prop ".+" on <[\w-]+-stub>/.test(msg)) return;
    throw new Error(`[Vue warn]: ${msg}${trace}`);
  },
};
