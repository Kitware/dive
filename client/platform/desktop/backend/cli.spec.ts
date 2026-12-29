import os from 'os';
import npath from 'path';
import fs from 'fs-extra';
import {
  afterEach, beforeEach, expect, it, vi,
} from 'vitest';

const mocks = vi.hoisted(() => ({ argv: { _: [] as string[], file: '' } }));

// divecli runs under plain Node, so nothing it imports may load Electron.
vi.mock('electron', () => {
  throw new Error('divecli must not import electron');
});

// cli.ts parses its arguments on import. Stand in for yargs' chained builder so
// this test picks the command and does not depend on how yargs is set up.
vi.mock('yargs', () => {
  const builder: unknown = new Proxy(() => undefined, {
    get: (_target, key) => {
      if (key === 'argv') return mocks.argv;
      if (key === 'parseSync') return () => mocks.argv;
      return builder;
    },
    apply: () => builder,
  });
  return { default: builder };
});

let tmpDir = '';

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(npath.join(os.tmpdir(), 'divecli-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.remove(tmpDir);
});

it('converts VIAME CSV to JSON without loading Electron', async () => {
  mocks.argv = { _: ['viame2json'], file: npath.join(tmpDir, 'viame.csv') };
  await fs.writeFile(mocks.argv.file, '7,1.png,0,10,20,30,40,1.0,-1,fish,0.9\n');
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

  await import('./cli');

  const json = await vi.waitFor(() => {
    const found = write.mock.calls.map(([chunk]) => String(chunk)).find((s) => s.startsWith('{'));
    if (!found) throw new Error('no JSON written yet');
    return found;
  });
  const { tracks } = JSON.parse(json);
  expect(tracks['7'].confidencePairs).toEqual([['fish', 0.9]]);
  expect(tracks['7'].features[0].bounds).toEqual([10, 20, 30, 40]);
});
