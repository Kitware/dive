/* eslint-disable no-console */
import {
  existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import {
  parityMode, reportDir, resultsDir, baselineDir,
} from './paths';
import { THRESHOLDS } from './compare';
import type { StateResult } from './compare';

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
}[c] as string));

function fmt(n: number | undefined) {
  if (n === undefined) return '';
  return n > 0 ? `+${n}` : String(n);
}

function renderHtml(results: StateResult[], totals: Record<string, number>) {
  const rows = results.map((r) => {
    const els = r.elements.slice(0, 25).map((e) => {
      const geo = e.missing ? `missing ${e.missing}` : `dx ${fmt(e.dx)} dy ${fmt(e.dy)} dw ${fmt(e.dw)} dh ${fmt(e.dh)}`;
      const style = e.style ? Object.entries(e.style).map(([k, [a, b]]) => `${k}: ${a} → ${b}`).join('<br>') : '';
      return `<tr class="${e.status}"><td>${esc(e.key)}</td><td>${esc(geo)}</td><td class="s">${style}</td></tr>`;
    }).join('');
    return `
<section class="state ${r.status}" id="${esc(r.key)}">
  <h2><span class="badge ${r.status}">${r.status}</span> ${esc(r.key)}</h2>
  <p>${esc(r.reasons.join(' · ') || 'within tolerance')} · pixel diff ${r.pixelDiffPct ?? '–'}% · max element Δ ${r.maxElementDelta}px</p>
  ${r.console.warnings.length ? `<details><summary>${r.console.warnings.length} new console warning(s)</summary><pre>${esc(r.console.warnings.join('\n'))}</pre></details>` : ''}
  ${r.unmockedRequests.length ? `<details><summary>${r.unmockedRequests.length} unmocked API request(s)</summary><pre>${esc(r.unmockedRequests.join('\n'))}</pre></details>` : ''}
  <div class="compare" style="--pos:50%">
    <img src="${esc(r.images.baseline)}" alt="baseline">
    <div class="top"><img src="${esc(r.images.current)}" alt="current"></div>
    <input type="range" min="0" max="100" value="50" oninput="this.parentNode.style.setProperty('--pos', this.value + '%')">
  </div>
  <p class="legend">Slider: left = baseline, right = current. ${r.images.diff ? `<a href="${esc(r.images.diff)}" target="_blank">diff image</a>` : ''}</p>
  ${els ? `<table><tr><th>element</th><th>geometry</th><th>style changes</th></tr>${els}</table>` : ''}
</section>`;
  }).join('\n');

  return `<!doctype html><html><head><meta charset="utf-8"><title>DIVE parity report</title>
<style>
body{font:14px system-ui,sans-serif;margin:16px;background:#1e1e1e;color:#ddd}
a{color:#7cc4ff} h1{font-size:20px} h2{font-size:15px;margin:0 0 4px}
.state{border:1px solid #444;border-radius:6px;padding:12px;margin:12px 0}
.badge{padding:1px 6px;border-radius:4px;font-size:12px;text-transform:uppercase}
.badge.pass{background:#2e7d32}.badge.warn{background:#f9a825;color:#000}.badge.fail{background:#c62828}
.compare{position:relative;display:inline-block;max-width:100%}
.compare img{display:block;max-width:100%}
.compare .top{position:absolute;inset:0;clip-path:inset(0 0 0 var(--pos))}
.compare input{position:absolute;left:0;right:0;bottom:-24px;width:100%}
.legend{margin-top:28px;color:#999}
table{border-collapse:collapse;margin-top:8px;font-size:12px}
td,th{border:1px solid #444;padding:3px 6px;text-align:left;vertical-align:top}
tr.fail td:first-child{color:#ef9a9a} tr.warn td:first-child{color:#ffe082}
td.s{font-family:monospace}
</style></head><body>
<h1>DIVE parity report</h1>
<p>${totals.pass} pass · ${totals.warn} warn · ${totals.fail} fail · thresholds: element ≤${THRESHOLDS.passPx}px pass / ≤${THRESHOLDS.warnPx}px warn; pixels ≤${THRESHOLDS.passPixelPct}% pass / ≤${THRESHOLDS.warnPixelPct}% warn</p>
${rows}
</body></html>`;
}

/** Playwright globalTeardown: aggregate per-state results into report.json + index.html. */
export default async function summarize() {
  if (parityMode() === 'baseline') {
    const n = walk(baselineDir).filter((f) => f.endsWith('.png')).length;
    console.log(`\n[parity] baseline: ${n} state(s) in ${baselineDir}`);
    return;
  }
  const rank = { fail: 0, warn: 1, pass: 2 };
  const results: StateResult[] = walk(resultsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(f, 'utf-8')) as StateResult)
    .sort((a, b) => rank[a.status] - rank[b.status] || a.key.localeCompare(b.key));
  const totals = { pass: 0, warn: 0, fail: 0 };
  results.forEach((r) => { totals[r.status] += 1; });

  mkdirSync(reportDir, { recursive: true });
  writeFileSync(resolve(reportDir, 'report.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    thresholds: THRESHOLDS,
    totals,
    results,
  }, null, 2)}\n`);
  writeFileSync(resolve(reportDir, 'index.html'), renderHtml(results, totals));

  console.log('\n[parity] status | pixel% | maxΔpx | state');
  results.forEach((r) => {
    console.log(`[parity] ${r.status.padEnd(4)}   | ${String(r.pixelDiffPct ?? '-').padStart(6)} | ${String(r.maxElementDelta).padStart(6)} | ${r.key}${r.reasons.length ? `  (${r.reasons.join('; ')})` : ''}`);
  });
  console.log(`[parity] ${totals.pass} pass, ${totals.warn} warn, ${totals.fail} fail`);
  console.log(`[parity] report: ${resolve(reportDir, 'index.html')}`);
}
