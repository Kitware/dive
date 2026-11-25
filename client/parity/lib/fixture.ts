import { existsSync, readFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { test as base, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

import {
  baselineDir, currentDir, diffDir, resultsDir, parityMode, reportDir, stateKey,
} from './paths';
import {
  collectSnapshot, screenshot, writeJson,
} from './capture';
import type { CaptureOptions, CaptureSnapshot, ConsoleEntry } from './capture';
import { compareState } from './compare';
import { installMockApi } from './mockApi';
import type { MockApiHandle, MockRoutes } from './mockApi';
import { installDesktopBridge } from './desktopBridge';
import type { DesktopBridgeHandle, DesktopBridgeOptions, IpcRoutes } from './desktopBridge';
import { stabilizePage } from './stabilize';

/** Where the desktop renderer thinks its local media/annotation server lives. Never served. */
export const DESKTOP_SERVER = { address: '127.0.0.1', port: 8099 };

export interface Parity {
  /** Install API fixtures for this scenario. Call before `page.goto`. */
  mock(routes: MockRoutes): Promise<MockApiHandle>;
  /**
   * Run the page as the desktop app: mock the Electron preload bridge (IPC) and the local
   * server's `/api/**` HTTP routes. Call before `page.goto('/desktop.html#/...')`.
   */
  desktop(args: {
    ipc: IpcRoutes;
    http?: MockRoutes;
    options?: DesktopBridgeOptions;
  }): Promise<{ bridge: DesktopBridgeHandle; api: MockApiHandle }>;
  /** Capture (baseline mode) or capture + compare (check mode) the current page state. */
  capture(state: string, opts?: CaptureOptions): Promise<void>;
}

export const test = base.extend<{ parity: Parity }>({
  parity: async ({ page, baseURL }, use, testInfo) => {
    const consoleEntries: ConsoleEntry[] = [];
    page.on('console', (msg) => {
      // Software-WebGL chatter from GeoJS in headless Chrome is environment noise.
      if (/WebGL|GL Driver Message/.test(msg.text())) return;
      if (msg.type() === 'warning' || msg.type() === 'error') {
        consoleEntries.push({ type: msg.type(), text: msg.text() });
      }
    });
    page.on('pageerror', (err) => consoleEntries.push({ type: 'pageerror', text: String(err) }));

    await stabilizePage(page, baseURL ?? 'http://localhost');
    let api = null as MockApiHandle | null;
    let bridge = null as DesktopBridgeHandle | null;
    const unmocked = () => [...(api?.unmocked ?? []), ...(bridge?.unhandled ?? [])];
    const viewport = testInfo.project.name;
    const scenario = testInfo.title;

    const parity: Parity = {
      async mock(routes) {
        api = await installMockApi(page, routes);
        return api;
      },
      async desktop({ ipc, http = {}, options }) {
        bridge = await installDesktopBridge(page, { 'server-info': DESKTOP_SERVER, ...ipc }, options);
        api = await installMockApi(page, http, {
          prefix: '/api/',
          origin: `http://${DESKTOP_SERVER.address}:${DESKTOP_SERVER.port}`,
        });
        return { bridge, api };
      },
      async capture(state, opts = {}) {
        const key = stateKey(viewport, scenario, state);
        const mode = parityMode();
        const outDir = mode === 'baseline' ? baselineDir : currentDir;
        const png = resolve(outDir, `${key}.png`);
        const json = resolve(outDir, `${key}.json`);

        const snap = await collectSnapshot(
          page,
          { key, scenario, state },
          opts,
          { console: consoleEntries, unmockedRequests: unmocked() },
        );
        await screenshot(page, png, opts);
        writeJson(json, snap);
        consoleEntries.length = 0;

        if (mode === 'baseline') {
          testInfo.annotations.push({ type: 'parity-baseline', description: key });
          return;
        }

        const basePng = resolve(baselineDir, `${key}.png`);
        const baseJson = resolve(baselineDir, `${key}.json`);
        const baseline: CaptureSnapshot | null = existsSync(baseJson)
          ? JSON.parse(readFileSync(baseJson, 'utf-8'))
          : null;
        const result = compareState({
          baseline,
          current: snap,
          images: { baseline: basePng, current: png, diff: resolve(diffDir, `${key}.png`) },
        });
        // Paths in the report are relative to parity/report so the HTML report can link them.
        result.images = {
          baseline: relative(reportDir, result.images.baseline),
          current: relative(reportDir, result.images.current),
          diff: result.images.diff ? relative(reportDir, result.images.diff) : null,
        };
        writeJson(resolve(resultsDir, `${key}.json`), result);

        if (result.images.diff) {
          await testInfo.attach(`${state}-diff`, { path: resolve(reportDir, result.images.diff), contentType: 'image/png' });
        }
        expect.soft(result.status, `${key}: ${result.reasons.join('; ')}`).not.toBe('fail');
      },
    };
    await use(parity);

    // On failure, surface what the app asked for and complained about: almost always
    // a missing fixture. Written next to Playwright's own error context.
    if (testInfo.status !== testInfo.expectedStatus) {
      const diagnostics = {
        url: page.url(),
        unmockedRequests: [...new Set(unmocked())],
        console: consoleEntries.map((c) => `${c.type}: ${c.text.slice(0, 400)}`),
      };
      await testInfo.attach('parity-diagnostics', {
        body: JSON.stringify(diagnostics, null, 2),
        contentType: 'application/json',
      });
      writeJson(resolve(testInfo.outputDir, 'parity-diagnostics.json'), diagnostics);
    }
  },
});

export { expect };
export type { Page };
