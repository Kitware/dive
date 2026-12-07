import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page } from '@playwright/test';

import { clientRoot } from './paths';

/** Fixed wall-clock so relative dates ("3 days ago") render identically on every run. */
export const FIXED_TIME = new Date('2026-01-15T12:00:00Z');

/**
 * CSS injected into every page. Kills motion, carets and ripples, the main sources
 * of pixel noise that have nothing to do with layout.
 */
export const STABILIZE_CSS = `
*, *::before, *::after {
  transition: none !important;
  transition-duration: 0s !important;
  animation: none !important;
  animation-duration: 0s !important;
  caret-color: transparent !important;
  scroll-behavior: auto !important;
}
.v-ripple__container, .v-ripple__animation { display: none !important; }
::-webkit-scrollbar { width: 0 !important; height: 0 !important; }
`;

const ROBOTO_WEIGHTS = [100, 300, 400, 500, 700, 900];

function robotoFile(weight: number, style: 'normal' | 'italic' = 'normal') {
  return resolve(clientRoot, `node_modules/@fontsource/roboto/files/roboto-latin-${weight}-${style}.woff2`);
}

/**
 * index.html / desktop.html load Roboto from Google Fonts. The harness never touches the
 * network, so it answers that request itself with the identical font files from
 * `@fontsource/roboto`. This keeps text metrics real (not a fallback font) and identical
 * across machines and across the Vue 2 and Vue 3 branches.
 */
function robotoCss(origin: string) {
  return ROBOTO_WEIGHTS
    .filter((w) => existsSync(robotoFile(w)))
    .map((w) => `@font-face {
  font-family: 'Roboto';
  font-style: normal;
  font-weight: ${w};
  font-display: block;
  src: url(${origin}/__parity_fonts/roboto-${w}.woff2) format('woff2');
}`)
    .join('\n');
}

/**
 * Prepare a page for deterministic capture. Call before the first navigation.
 * - Freezes Date.now (timers keep running so the app still works)
 * - Injects the anti-motion stylesheet as early as possible
 * - Serves Roboto locally and blocks every other non-local request
 * - Appends PARITY_INJECT_CSS, if set: a quick way to try a CSS fix, or to prove the
 *   harness catches a change, without editing source
 */
export async function stabilizePage(page: Page, baseURL: string) {
  const { origin } = new URL(baseURL);
  await page.clock.setFixedTime(FIXED_TIME);
  await page.addInitScript((css: string) => {
    const inject = () => {
      const parent = document.head || document.documentElement;
      if (!parent || document.getElementById('__parity-stabilize')) return;
      const style = document.createElement('style');
      style.id = '__parity-stabilize';
      style.textContent = css;
      parent.appendChild(style);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', inject);
    }
    inject();
  }, STABILIZE_CSS + (process.env.PARITY_INJECT_CSS ? `\n/* PARITY_INJECT_CSS */\n${process.env.PARITY_INJECT_CSS}` : ''));

  await page.route('**/__parity_fonts/*', async (route) => {
    const match = /roboto-(\d+)\.woff2$/.exec(new URL(route.request().url()).pathname);
    const file = match ? robotoFile(Number(match[1])) : '';
    if (!file || !existsSync(file)) {
      await route.fulfill({ status: 404, body: '' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'font/woff2', body: readFileSync(file) });
  });

  await page.route(
    (url) => url.origin !== origin,
    async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'fonts.googleapis.com' && /family=Roboto/i.test(url.search)) {
        await route.fulfill({ status: 200, contentType: 'text/css', body: robotoCss(origin) });
        return;
      }
      await route.abort('blockedbyclient');
    },
  );
}

/**
 * Wait until the page has settled: fonts loaded, no pending app requests for a moment,
 * and a couple of animation frames rendered.
 */
export async function waitForSettled(page: Page, { quietMs = 300, timeoutMs = 15000 } = {}) {
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  try {
    await page.waitForLoadState('networkidle', { timeout: timeoutMs });
  } catch {
    // Long-poll/WebSocket apps may never go fully idle; fall through to the quiet wait.
  }
  await page.waitForTimeout(quietMs);
  await page.evaluate(() => new Promise<void>((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  }));
}
