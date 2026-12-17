import { describe, expect, it } from 'vitest';
import { computed, ref } from 'vue';

import { deleteRecordKey, setRecordKey } from './recordRef';

describe('recordRef', () => {
  it('adds a new key reactively', () => {
    const record = ref<Record<string, number>>({ a: 1 });
    const keys = computed(() => Object.keys(record.value));
    expect(keys.value).toEqual(['a']);

    setRecordKey(record, 'b', 2);

    expect(record.value).toEqual({ a: 1, b: 2 });
    expect(keys.value).toEqual(['a', 'b']);
  });

  it('replaces an existing key without moving it', () => {
    const record = ref<Record<string, number>>({ a: 1, b: 2 });
    setRecordKey(record, 'a', 3);
    expect(Object.entries(record.value)).toEqual([['a', 3], ['b', 2]]);
  });

  it('removes a key reactively', () => {
    const record = ref<Record<string, number>>({ a: 1, b: 2 });
    const keys = computed(() => Object.keys(record.value));
    expect(keys.value).toEqual(['a', 'b']);

    deleteRecordKey(record, 'a');

    expect(record.value).toEqual({ b: 2 });
    expect(keys.value).toEqual(['b']);
  });

  it('leaves the record alone when deleting a missing key', () => {
    const original = { a: 1 };
    const record = ref<Record<string, number>>(original);
    const before = record.value;
    deleteRecordKey(record, 'missing');
    expect(record.value).toBe(before);
  });
});
