/**
 * Version-neutral wrappers around `@vue/test-utils` for specs.
 *
 * Specs pass @vue/test-utils v2 (Vue 3) option shapes: `props` and a `global`
 * block for stubs/mocks/provide/directives. Wrappers get the v2 `unmount()`,
 * and `toArray()` turns a v1 `WrapperArray` into the plain array v2's
 * `findAll()` returns. On Vue 2.7 this file translates to the installed v1.
 *
 * vue3: when @vue/test-utils v2 lands, re-export `mount`, `shallowMount` and
 * `enableAutoUnmount` from it, make `toArray` the identity; spec call
 * sites keep their shape.
 */
// eslint-disable-next-line import/no-extraneous-dependencies -- imported only by specs
import {
  mount as mountV1,
  shallowMount as shallowMountV1,
  enableAutoDestroy,
  Wrapper,
  WrapperArray,
} from '@vue/test-utils';
import type Vue from 'vue';
import type { Component, DirectiveFunction, DirectiveOptions } from 'vue';

export interface GlobalMountOptions {
  stubs?: Record<string, Component | boolean> | string[];
  mocks?: Record<string, unknown>;
  provide?: Record<string | symbol, unknown>;
  directives?: Record<string, DirectiveOptions | DirectiveFunction>;
}

export interface MountingOptions {
  props?: Record<string, unknown>;
  global?: GlobalMountOptions;
  attachTo?: Element | string;
}

export type MountedWrapper<V extends Vue = Vue> = Wrapper<V> & {
  /** v2 name for v1 `destroy()`. */
  unmount(): void;
};

type V1Mount = (component: Component, options: object) => Wrapper<Vue>;

function toV1Options({ props, global, ...rest }: MountingOptions = {}) {
  return {
    ...rest,
    ...global,
    ...(props ? { propsData: props } : {}),
  };
}

function withUnmount<V extends Vue>(wrapper: Wrapper<V>): MountedWrapper<V> {
  return Object.assign(wrapper, { unmount: () => wrapper.destroy() });
}

export function mount<V extends Vue = Vue>(
  component: Component,
  options?: MountingOptions,
): MountedWrapper<V> {
  return withUnmount((mountV1 as V1Mount)(component, toV1Options(options)) as Wrapper<V>);
}

export function shallowMount<V extends Vue = Vue>(
  component: Component,
  options?: MountingOptions,
): MountedWrapper<V> {
  return withUnmount((shallowMountV1 as V1Mount)(component, toV1Options(options)) as Wrapper<V>);
}

/** v2 name for v1 `enableAutoDestroy`. */
export function enableAutoUnmount(hook: (callback: () => void) => void) {
  enableAutoDestroy(hook);
}

/** v1 `findAll()`/`findAllComponents()` return a WrapperArray; v2 returns an array. */
export function toArray<V extends Vue>(wrappers: WrapperArray<V>): Wrapper<V>[] {
  return wrappers.wrappers;
}
