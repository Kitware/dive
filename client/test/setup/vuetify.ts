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
