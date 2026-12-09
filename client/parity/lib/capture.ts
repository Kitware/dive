import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Locator, Page } from '@playwright/test';

import { waitForSettled } from './stabilize';

/** Computed style properties recorded per element; these explain most alignment drift. */
export const TRACKED_STYLES = [
  'display',
  'position',
  'flex-direction',
  'align-items',
  'justify-content',
  'gap',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'font-family',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'text-transform',
  'color',
  'background-color',
  'border-radius',
  'border-top-width',
  'border-bottom-width',
  'box-shadow',
  'opacity',
] as const;

export interface ElementSnapshot {
  /** Stable key: `<data-testid>`, `<data-parity>`, or `auto:<kind>:<text>`; `#n` for repeats. */
  key: string;
  source: 'testid' | 'parity' | 'auto';
  x: number;
  y: number;
  w: number;
  h: number;
  visible: boolean;
  text?: string;
  style: Record<string, string>;
}

export interface ConsoleEntry {
  type: string;
  text: string;
}

export interface CaptureSnapshot {
  key: string;
  scenario: string;
  state: string;
  viewport: { width: number; height: number };
  url: string;
  capturedAt: string;
  elements: ElementSnapshot[];
  console: ConsoleEntry[];
  unmockedRequests: string[];
}

export interface CaptureOptions {
  /** Restrict geometry + screenshot to this element instead of the whole viewport. */
  clip?: Locator;
  /** Regions painted over in the screenshot (and skipped in the pixel diff). */
  mask?: Locator[];
  /** Capture the full scrollable page instead of the viewport. */
  fullPage?: boolean;
  /** Also auto-key buttons/tabs/inputs/headings by their visible text (default true). */
  autoElements?: boolean;
  /** Extra settle time for heavy states (e.g. after GeoJS renders). */
  quietMs?: number;
}

/**
 * Runs in the page. Collects rectangles and computed styles for every tagged element, plus
 * (optionally) "auto" elements keyed by role + visible text. Auto keys exist so the harness is
 * useful before `data-testid`s are added, because text survives the Vuetify 2→3 class changes.
 */
function collectInPage(scope: Element, args: { styles: string[]; auto: boolean }) {
  const { styles, auto } = args;
  const seen = new Map<string, number>();
  const out: ElementSnapshot[] = [];

  function uniqueKey(base: string) {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n === 0 ? base : `${base}#${n}`;
  }

  function snapshot(el: Element, key: string, source: ElementSnapshot['source']) {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const visible = rect.width > 0 && rect.height > 0
      && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
    const style: Record<string, string> = {};
    styles.forEach((prop) => { style[prop] = cs.getPropertyValue(prop); });
    const text = (el as HTMLElement).innerText?.trim().replace(/\s+/g, ' ').slice(0, 80);
    out.push({
      key: uniqueKey(key),
      source,
      x: Math.round(rect.x * 2) / 2,
      y: Math.round(rect.y * 2) / 2,
      w: Math.round(rect.width * 2) / 2,
      h: Math.round(rect.height * 2) / 2,
      visible,
      text: text || undefined,
      style,
    });
  }

  scope.querySelectorAll('[data-testid]').forEach((el) => {
    snapshot(el, el.getAttribute('data-testid') as string, 'testid');
  });
  scope.querySelectorAll('[data-parity]').forEach((el) => {
    snapshot(el, el.getAttribute('data-parity') as string, 'parity');
  });

  if (auto) {
    const selector = [
      'button', 'a[href]', '[role="button"]', '[role="tab"]', '[role="menuitem"]',
      '[role="option"]', 'h1', 'h2', 'h3', 'h4', 'label', 'th',
    ].join(',');
    scope.querySelectorAll(selector).forEach((el) => {
      if (el.closest('[data-testid],[data-parity]') === el) return;
      const text = (el as HTMLElement).innerText?.trim().replace(/\s+/g, ' ');
      const aria = el.getAttribute('aria-label')?.trim();
      const label = (text && text.length <= 40 ? text : '') || aria || '';
      if (!label) return;
      const role = el.getAttribute('role') || el.tagName.toLowerCase();
      // Vuetify 2 and 3 both render <button> for v-btn; normalize anchors-as-buttons too.
      const kind = role === 'a' ? 'link' : role;
      snapshot(el, `auto:${kind}:${label}`, 'auto');
    });
  }
  return out;
}

export async function collectSnapshot(
  page: Page,
  meta: { key: string; scenario: string; state: string },
  opts: CaptureOptions,
  extras: { console: ConsoleEntry[]; unmockedRequests: string[] },
): Promise<CaptureSnapshot> {
  await waitForSettled(page, { quietMs: opts.quietMs });
  // Scope to the clip element, or <body> (Vuetify overlays teleport there, so menus count).
  const scope = opts.clip ?? page.locator('body');
  const elements: ElementSnapshot[] = await scope.evaluate(collectInPage, {
    styles: [...TRACKED_STYLES],
    auto: opts.autoElements !== false,
  });
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  return {
    ...meta,
    viewport,
    url: page.url().replace(/^https?:\/\/[^/]+/, ''),
    capturedAt: new Date().toISOString(),
    elements,
    console: [...extras.console],
    unmockedRequests: [...new Set(extras.unmockedRequests)],
  };
}

export async function screenshot(page: Page, file: string, opts: CaptureOptions) {
  mkdirSync(dirname(file), { recursive: true });
  const shotOpts = {
    path: file,
    animations: 'disabled' as const,
    caret: 'hide' as const,
    mask: opts.mask,
    maskColor: '#ff00ff',
  };
  if (opts.clip) {
    await opts.clip.screenshot(shotOpts);
  } else {
    await page.screenshot({ ...shotOpts, fullPage: opts.fullPage ?? false });
  }
}

export function writeJson(file: string, data: unknown) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
