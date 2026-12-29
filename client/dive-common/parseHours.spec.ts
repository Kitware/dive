import { expect, it } from 'vitest';
import parseHours from './parseHours';

it('reads empty as null and refuses anything not above zero', () => {
  expect(parseHours('')).toBeNull();
  expect(parseHours(null)).toBeNull();
  expect(parseHours('72')).toBe(72);
  expect(parseHours(1.5)).toBe(1.5);
  ['0', '-1', 'x', 'Infinity'].forEach((value) => expect(parseHours(value)).toBeUndefined());
});
