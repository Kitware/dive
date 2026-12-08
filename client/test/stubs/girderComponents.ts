/**
 * Vitest stand-in for `@girder/components` and `@girder/components/src`
 * (aliased in vite.config.ts `test.alias`).
 *
 * girder_web_components is still its Vue 2 / Vuetify 2 build until Phase 3: its
 * entry points import `vuetify/lib` and extend `Vue`, so any spec that reaches it
 * fails at import. This keeps GWC's plain-JS helpers (constants, location helpers,
 * upload manager, mixins) and replaces its components and RestClient with inert
 * doubles. Specs that need behaviour from these still `vi.mock` them.
 *
 * vue3: delete this and the alias once Phase 3 ships a Vue 3 GWC.
 */
/* eslint-disable class-methods-use-this, import/no-extraneous-dependencies -- inert test double */
import { defineComponent } from 'vue';
import UploadManager from '@girder/components/src/utils/upload';
import * as mixins from '@girder/components/src/utils/mixins';

export * from '@girder/components/src/constants';
export * from '@girder/components/src/utils/locationHelpers';
export { UploadManager, mixins };

function stubComponent(name: string) {
  return defineComponent({ name, render: () => null });
}

export const GirderAccessControl = stubComponent('GirderAccessControl');
export const GirderAuthentication = stubComponent('GirderAuthentication');
export const GirderBreadcrumb = stubComponent('GirderBreadcrumb');
export const GirderDataBrowser = stubComponent('GirderDataBrowser');
export const GirderDataDetails = stubComponent('GirderDataDetails');
export const GirderDetailList = stubComponent('GirderDetailList');
export const GirderFileManager = stubComponent('GirderFileManager');
export const GirderJob = stubComponent('GirderJob');
export const GirderJobList = stubComponent('GirderJobList');
export const GirderMarkdown = stubComponent('GirderMarkdown');
export const GirderMarkdownEditor = stubComponent('GirderMarkdownEditor');
export const GirderSearch = stubComponent('GirderSearch');
export const GirderUpload = stubComponent('GirderUpload');
export const GirderUpsertFolder = stubComponent('GirderUpsertFolder');

type Handler = (...args: unknown[]) => void;

/** Inert RestClient: no network. GWC's real one is a Vue 2 instance wrapping axios. */
export class RestClient {
  apiRoot: string;

  token: string | null = null;

  user: unknown = null;

  private handlers: Record<string, Handler[]> = {};

  constructor({ apiRoot = '' }: { apiRoot?: string } = {}) {
    this.apiRoot = apiRoot;
  }

  $on(event: string, handler: Handler) {
    (this.handlers[event] ||= []).push(handler);
  }

  $off(event: string, handler: Handler) {
    this.handlers[event] = (this.handlers[event] || []).filter((h) => h !== handler);
  }

  $emit(event: string, ...args: unknown[]) {
    (this.handlers[event] || []).forEach((h) => h(...args));
  }

  private static unavailable(): Promise<never> {
    return Promise.reject(new Error('RestClient is stubbed in vitest; vi.mock the call you need.'));
  }

  get() { return RestClient.unavailable(); }

  post() { return RestClient.unavailable(); }

  put() { return RestClient.unavailable(); }

  patch() { return RestClient.unavailable(); }

  delete() { return RestClient.unavailable(); }

  fetchUser() { return Promise.resolve(this.user); }

  login() { return RestClient.unavailable(); }

  logout() { return Promise.resolve(); }
}

export default function install() { /* Vue 2 plugin entry; nothing to install in tests */ }
