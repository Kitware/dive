import { describe, expect, it } from 'vitest';

import { normalizeConsoleText } from './compare';
import { parityPort, viteFsUrl } from './server';

describe('parityPort', () => {
  it('derives a stable port per checkout path, in range', () => {
    const prev = process.env.PARITY_PORT;
    delete process.env.PARITY_PORT;
    try {
      const a = parityPort('/work/dive/client');
      expect(parityPort('/work/dive/client')).toBe(a);
      expect(parityPort('/work/dive/.claude/worktrees/p0-8/client')).not.toBe(a);
      expect(a).toBeGreaterThanOrEqual(8100);
      expect(a).toBeLessThan(8900);
    } finally {
      if (prev !== undefined) process.env.PARITY_PORT = prev;
    }
  });

  it('honours PARITY_PORT', () => {
    const prev = process.env.PARITY_PORT;
    process.env.PARITY_PORT = '8111';
    try {
      expect(parityPort('/any')).toBe(8111);
    } finally {
      if (prev === undefined) delete process.env.PARITY_PORT;
      else process.env.PARITY_PORT = prev;
    }
  });
});

describe('viteFsUrl', () => {
  it('builds /@fs/ URLs for POSIX and Windows roots', () => {
    expect(viteFsUrl('http://127.0.0.1:8123', '/w/dive/client', 'package.json'))
      .toBe('http://127.0.0.1:8123/@fs/w/dive/client/package.json');
    expect(viteFsUrl('http://127.0.0.1:8123', 'C:\\w\\dive\\client', 'package.json'))
      .toBe('http://127.0.0.1:8123/@fs/C:/w/dive/client/package.json');
  });
});

describe('normalizeConsoleText', () => {
  const warning = (root: string, port: number, hash: string) => '[Vue warn]: Error in render: "TypeError: x"\n\n'
    + `found in\n\n---> <AddOns> at ${root}/platform/web-girder/views/Admin/Addons.vue\n`
    + `    at Proxy.render (http://127.0.0.1:${port}/platform/web-girder/views/Admin/Addons.vue:51:457)\n`
    + `    at Vue2._render (http://127.0.0.1:${port}/node_modules/.vite/deps/chunk-${hash}.js?v=7fa42a68:1718:22)`;

  it('makes the same warning from two worktrees identical', () => {
    const a = normalizeConsoleText(warning('/home/u/dev/dive/client', 8091, '636LEREJ'));
    const b = normalizeConsoleText(warning('/home/u/dev/dive/.claude/worktrees/p0-8/client', 8457, 'ABCD1234'));
    expect(a).toBe(b);
    expect(a).toContain('<client>/platform/web-girder/views/Admin/Addons.vue');
    expect(a).toContain('<origin>/platform/');
    expect(a).not.toContain('?v=');
  });

  it('keeps warnings with different messages distinct', () => {
    expect(normalizeConsoleText('[Vue warn]: a at /x/client/src/A.vue'))
      .not.toBe(normalizeConsoleText('[Vue warn]: b at /x/client/src/A.vue'));
  });
});
