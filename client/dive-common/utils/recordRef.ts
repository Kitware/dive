import type { Ref } from 'vue';

/**
 * Replacements for `Vue.set` / `Vue.delete` on a ref holding a keyed record.
 * Both assign a new object to the ref instead of adding or removing a key in
 * place, so the change is reactive in Vue 2.7 and Vue 3 alike.
 */
export function setRecordKey<T>(record: Ref<Record<string, T>>, key: string, value: T): void {
  // eslint-disable-next-line no-param-reassign -- updating the caller's ref is the point
  record.value = { ...record.value, [key]: value };
}

export function deleteRecordKey<T>(record: Ref<Record<string, T>>, key: string): void {
  if (!(key in record.value)) {
    return;
  }
  const next = { ...record.value };
  delete next[key];
  // eslint-disable-next-line no-param-reassign -- updating the caller's ref is the point
  record.value = next;
}
