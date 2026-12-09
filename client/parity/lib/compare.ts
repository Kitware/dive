import {
  readFileSync, existsSync, mkdirSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

import type { CaptureSnapshot, ElementSnapshot } from './capture';

/**
 * Pass/warn/fail thresholds. Tune after a `main` vs `main` dry run (which should be ~0).
 * Override per run with PARITY_* env vars.
 */
export const THRESHOLDS = {
  /** Max |dx|,|dy|,|dw|,|dh| in CSS px for an element to count as aligned. */
  passPx: Number(process.env.PARITY_PASS_PX ?? 2),
  warnPx: Number(process.env.PARITY_WARN_PX ?? 6),
  /** % of differing pixels in the screenshot. */
  passPixelPct: Number(process.env.PARITY_PASS_PIXEL_PCT ?? 1),
  warnPixelPct: Number(process.env.PARITY_WARN_PIXEL_PCT ?? 4),
  /** pixelmatch per-pixel color sensitivity (0..1, lower = stricter). */
  pixelThreshold: Number(process.env.PARITY_PIXEL_THRESHOLD ?? 0.1),
};

export type Status = 'pass' | 'warn' | 'fail';

export interface ElementDiff {
  key: string;
  source: ElementSnapshot['source'];
  /** Present when the element exists only on one side. */
  missing?: 'in-current' | 'in-baseline';
  visibility?: [boolean, boolean];
  dx?: number;
  dy?: number;
  dw?: number;
  dh?: number;
  maxDelta?: number;
  /** property → [baseline, current] */
  style?: Record<string, [string, string]>;
  text?: [string | undefined, string | undefined];
  status: Status;
}

export interface StateResult {
  key: string;
  scenario: string;
  state: string;
  viewport: string;
  status: Status;
  reasons: string[];
  pixelDiffPct: number | null;
  sizeChanged?: [string, string];
  maxElementDelta: number;
  elementCounts: { compared: number; pass: number; warn: number; fail: number };
  /** Non-passing elements, largest movement first. */
  elements: ElementDiff[];
  console: { warnings: string[] };
  unmockedRequests: string[];
  images: { baseline: string; current: string; diff: string | null };
}

const worse = (a: Status, b: Status): Status => {
  const rank = { pass: 0, warn: 1, fail: 2 };
  return rank[a] >= rank[b] ? a : b;
};

function classifyDelta(delta: number): Status {
  if (delta <= THRESHOLDS.passPx) return 'pass';
  if (delta <= THRESHOLDS.warnPx) return 'warn';
  return 'fail';
}

/** Normalize computed-style values so cosmetic serialization differences don't count. */
function normStyle(value: string) {
  return value.replace(/\s+/g, ' ').replace(/rgba\((\d+), (\d+), (\d+), 1\)/g, 'rgb($1, $2, $3)').trim();
}

export function diffElements(base: ElementSnapshot[], cur: ElementSnapshot[]): ElementDiff[] {
  const curByKey = new Map(cur.map((e) => [e.key, e]));
  const baseByKey = new Map(base.map((e) => [e.key, e]));
  const diffs: ElementDiff[] = [];

  base.forEach((b) => {
    const c = curByKey.get(b.key);
    if (!c) {
      // A missing auto element is usually a text change, not a layout bug; warn only.
      diffs.push({
        key: b.key,
        source: b.source,
        missing: 'in-current',
        status: b.source === 'auto' || !b.visible ? 'warn' : 'fail',
      });
      return;
    }
    const d: ElementDiff = {
      key: b.key,
      source: b.source,
      dx: c.x - b.x,
      dy: c.y - b.y,
      dw: c.w - b.w,
      dh: c.h - b.h,
      status: 'pass',
    };
    d.maxDelta = Math.max(Math.abs(d.dx!), Math.abs(d.dy!), Math.abs(d.dw!), Math.abs(d.dh!));
    if (b.visible !== c.visible) {
      d.visibility = [b.visible, c.visible];
      d.status = 'fail';
    } else if (b.visible) {
      d.status = classifyDelta(d.maxDelta);
    }
    const style: Record<string, [string, string]> = {};
    Object.keys(b.style).forEach((prop) => {
      const bv = normStyle(b.style[prop] ?? '');
      const cv = normStyle(c.style[prop] ?? '');
      if (bv !== cv) style[prop] = [bv, cv];
    });
    if (Object.keys(style).length) d.style = style;
    if ((b.text ?? '') !== (c.text ?? '')) d.text = [b.text, c.text];
    diffs.push(d);
  });

  cur.forEach((c) => {
    if (!baseByKey.has(c.key)) {
      diffs.push({
        key: c.key, source: c.source, missing: 'in-baseline', status: 'warn',
      });
    }
  });
  return diffs;
}

function readPng(file: string) {
  return PNG.sync.read(readFileSync(file));
}

/** Pad an image to width×height with transparent pixels so differently sized shots can diff. */
function pad(img: PNG, width: number, height: number) {
  if (img.width === width && img.height === height) return img;
  const out = new PNG({ width, height });
  PNG.bitblt(img, out, 0, 0, img.width, img.height, 0, 0);
  return out;
}

export function diffImages(baseFile: string, curFile: string, diffFile: string) {
  const a = readPng(baseFile);
  const b = readPng(curFile);
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const diff = new PNG({ width, height });
  const changed = pixelmatch(
    pad(a, width, height).data,
    pad(b, width, height).data,
    diff.data,
    width,
    height,
    { threshold: THRESHOLDS.pixelThreshold, includeAA: false, alpha: 0.2 },
  );
  mkdirSync(dirname(diffFile), { recursive: true });
  writeFileSync(diffFile, PNG.sync.write(diff));
  return {
    pct: Math.round((changed / (width * height)) * 10000) / 100,
    sizeChanged: (a.width !== b.width || a.height !== b.height)
      ? [`${a.width}x${a.height}`, `${b.width}x${b.height}`] as [string, string]
      : undefined,
  };
}

const VUE_WARNING = /\[Vue warn\]|\[Vuetify\]/;

/**
 * Strip what differs between checkouts and runs but not between code versions, so a warning
 * recorded in one worktree matches the same warning in another: absolute paths up to `client/`,
 * the dev-server origin (its port is per worktree), and Vite's dependency hashes.
 */
export function normalizeConsoleText(text: string): string {
  return text
    .replace(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/g, '<origin>')
    .replace(/(?:[A-Za-z]:)?[\\/][^\s"'()<>]*?[\\/]client(?=[\\/])/g, '<client>')
    .replace(/\?v=[0-9a-f]{6,}/g, '')
    .replace(/(chunk-)[A-Za-z0-9_-]{6,}(\.js)/g, '$1<hash>$2');
}

function vueWarnings(entries: { text: string }[]): string[] {
  return entries
    .filter((m) => VUE_WARNING.test(m.text))
    .map((m) => normalizeConsoleText(m.text).slice(0, 300));
}

export function compareState(args: {
  baseline: CaptureSnapshot | null;
  current: CaptureSnapshot;
  images: { baseline: string; current: string; diff: string };
}): StateResult {
  const { baseline, current, images } = args;
  const viewport = `${current.viewport.width}x${current.viewport.height}`;
  const warnings = vueWarnings(current.console);

  if (!baseline || !existsSync(images.baseline)) {
    return {
      key: current.key,
      scenario: current.scenario,
      state: current.state,
      viewport,
      status: 'fail',
      reasons: ['no baseline: run `npm run parity:baseline` on the reference branch'],
      pixelDiffPct: null,
      maxElementDelta: 0,
      elementCounts: {
        compared: 0, pass: 0, warn: 0, fail: 0,
      },
      elements: [],
      console: { warnings },
      unmockedRequests: current.unmockedRequests,
      images: { ...images, diff: null },
    };
  }

  const elements = diffElements(baseline.elements, current.elements);
  const img = diffImages(images.baseline, images.current, images.diff);
  const reasons: string[] = [];
  let status: Status = 'pass';

  let pixelStatus: Status = 'fail';
  if (img.pct <= THRESHOLDS.passPixelPct) pixelStatus = 'pass';
  else if (img.pct <= THRESHOLDS.warnPixelPct) pixelStatus = 'warn';
  if (pixelStatus !== 'pass') reasons.push(`pixel diff ${img.pct}%`);
  status = worse(status, pixelStatus);
  if (img.sizeChanged) {
    reasons.push(`screenshot size ${img.sizeChanged[0]} → ${img.sizeChanged[1]}`);
    status = worse(status, 'warn');
  }

  const counts = {
    compared: elements.length, pass: 0, warn: 0, fail: 0,
  };
  elements.forEach((e) => { counts[e.status] += 1; });
  const elementStatus = elements.reduce<Status>((s, e) => worse(s, e.status), 'pass');
  if (counts.fail) reasons.push(`${counts.fail} element(s) moved/resized > ${THRESHOLDS.warnPx}px or missing`);
  else if (counts.warn) reasons.push(`${counts.warn} element(s) within warn tolerance`);
  status = worse(status, elementStatus);

  const baselineWarnings = new Set(vueWarnings(baseline.console));
  const newWarnings = warnings.filter((w) => !baselineWarnings.has(w));
  if (newWarnings.length) {
    reasons.push(`${newWarnings.length} new Vue/Vuetify console warning(s)`);
    status = worse(status, 'fail');
  }
  if (current.unmockedRequests.length) {
    reasons.push(`${current.unmockedRequests.length} API request(s) had no fixture`);
  }

  const notPassing = elements
    .filter((e) => e.status !== 'pass')
    .sort((a, b) => (b.maxDelta ?? 1e6) - (a.maxDelta ?? 1e6));

  return {
    key: current.key,
    scenario: current.scenario,
    state: current.state,
    viewport,
    status,
    reasons,
    pixelDiffPct: img.pct,
    sizeChanged: img.sizeChanged,
    maxElementDelta: Math.max(0, ...elements.map((e) => e.maxDelta ?? 0)),
    elementCounts: counts,
    elements: notPassing,
    console: { warnings: newWarnings },
    unmockedRequests: current.unmockedRequests,
    images,
  };
}
