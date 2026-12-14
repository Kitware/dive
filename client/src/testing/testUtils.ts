/**
 * Shared `@vue/test-utils` entry point for specs.
 *
 * Specs use @vue/test-utils v2 (Vue 3) option shapes: `props` and a `global`
 * block for stubs/mocks/provide/directives. Vuetify is installed on every mount
 * by `test/setup/vuetify.ts`, so specs don't create their own instance.
 *
 * `mount`/`shallowMount` stay loosely typed, as they were over v1, so specs
 * written against `vm` internals keep compiling; `toArray()` and
 * `MountedWrapper` keep spec call sites' shape (v2's `findAll()` already
 * returns an array).
 */
/* eslint-disable import/no-extraneous-dependencies -- imported only by specs */
import {
  mount as mountV2,
  shallowMount as shallowMountV2,
  type VueWrapper,
} from '@vue/test-utils';
import type { ComponentPublicInstance } from 'vue';

export { enableAutoUnmount } from '@vue/test-utils';

export interface MountingOptions {
  props?: Record<string, unknown>;
  global?: Record<string, unknown>;
  attachTo?: Element | string;
  [option: string]: unknown;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- specs reach into vm internals
export type MountedWrapper<V = any> = Omit<VueWrapper<any>, 'vm'> & {
  vm: ComponentPublicInstance & V;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component shape
type AnyComponent = any;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see MountedWrapper
export function mount<V = any>(
  component: AnyComponent,
  options?: MountingOptions,
): MountedWrapper<V> {
  return mountV2(component, options as AnyComponent) as unknown as MountedWrapper<V>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see MountedWrapper
export function shallowMount<V = any>(
  component: AnyComponent,
  options?: MountingOptions,
): MountedWrapper<V> {
  return shallowMountV2(component, options as AnyComponent) as unknown as MountedWrapper<V>;
}

/** v2's `findAll()`/`findAllComponents()` already return arrays. */
export function toArray<T>(wrappers: T[]): T[] {
  return wrappers;
}
