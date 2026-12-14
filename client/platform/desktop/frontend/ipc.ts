import { isProxy, toRaw } from 'vue';

/**
 * Electron's contextBridge structured-clones every argument, and a Vue 3
 * reactive Proxy can't be cloned ("An object could not be cloned"). Vue 2
 * reactivity mutated plain objects in place, so this never came up before.
 *
 * Unwrap Vue proxies, including ones nested inside plain objects and arrays.
 * Other values (Dates, typed arrays, Maps...) are left for structured clone.
 */
export function toIpcValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const raw = (isProxy(value) ? toRaw(value) : value) as unknown as object;
  if (seen.has(raw)) {
    return seen.get(raw) as T;
  }
  if (Array.isArray(raw)) {
    const out: unknown[] = [];
    seen.set(raw, out);
    raw.forEach((item) => out.push(toIpcValue(item, seen)));
    return out as unknown as T;
  }
  const proto = Object.getPrototypeOf(raw);
  if (proto !== Object.prototype && proto !== null) {
    return raw as T;
  }
  const out: Record<string, unknown> = {};
  seen.set(raw, out);
  Object.entries(raw).forEach(([key, item]) => {
    out[key] = toIpcValue(item, seen);
  });
  return out as T;
}

/** window.diveDesktop.invoke, with Vue reactivity stripped from the arguments. */
export function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return window.diveDesktop.invoke<T>(channel, ...args.map((arg) => toIpcValue(arg)));
}

/** window.diveDesktop.send, with Vue reactivity stripped from the arguments. */
export function send(channel: string, ...args: unknown[]): void {
  window.diveDesktop.send(channel, ...args.map((arg) => toIpcValue(arg)));
}
