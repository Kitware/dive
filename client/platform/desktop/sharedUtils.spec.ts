import fs from 'fs-extra';
import { cloneDeep } from 'lodash';
import { escapeDoubleQuoted, strNumericCompare } from './sharedUtils';

/** Matches tests in python utilities */
const testTuple: string[][][] = fs.readJSONSync('../testutils/imagesort.spec.json');

describe('sharedUtils', () => {
  it('sorts based on numeric extracted values', () => {
    testTuple.forEach(([input, expected]) => {
      const copy = cloneDeep(input);
      expect(input.sort(strNumericCompare)).toEqual(expected);
      expect(input.sort(strNumericCompare)).not.toEqual(copy);
    });
  });

  it('escapes everything a POSIX shell expands inside double quotes', () => {
    expect(escapeDoubleQuoted('a "fish" for $5 `id` c:\\tmp\\'))
      .toBe('a \\"fish\\" for \\$5 \\`id\\` c:\\\\tmp\\\\');
    expect(escapeDoubleQuoted('plain text')).toBe('plain text');
  });

  it('leaves backticks and backslashes alone for cmd.exe', () => {
    expect(escapeDoubleQuoted('c:\\tmp `x` "q"', false)).toBe('c:\\tmp `x` \\"q\\"');
  });
});
