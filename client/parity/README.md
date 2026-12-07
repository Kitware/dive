# Visual parity harness

Checks that the UI on a branch looks and lines up like a reference branch. It was built for the
Vue 2 / Vuetify 2 → Vue 3 / Vuetify 3 migration, but works for any UI-affecting change.

For each scenario state it records:

- **a screenshot**, compared with `pixelmatch` (→ % of pixels changed + a diff image), and
- **a geometry snapshot**: position, size and ~27 computed styles of every element tagged
  `data-testid` / `data-parity`, plus "auto" elements (buttons, tabs, links, labels, headings)
  keyed by role + visible text, so it's useful before test ids exist.

A comparison says *what* moved and *why*, e.g.
`auto:button:UPLOAD dx -46 dw +23, padding-left 12.4px → 24px`, which is what an agent (or a
human) needs to fix alignment.

No backend is needed: `/api/v1/**` is answered in-browser from fixtures (`fixtures/*.ts`), media
frames are generated, Roboto is served from `@fontsource/roboto`, and every other external request
is blocked.

## Usage (from `client/`)

```bash
# 1. On the reference branch (e.g. main): record baselines
npm run parity:baseline

# 2. On the branch under test: capture and compare
npm run parity:check

# Subsets
npm run parity:check -- -g annotator             # by test title
npm run parity:check -- --project 1366x768       # one viewport
```

Output:

| Path | What |
|---|---|
| `parity/report/index.html` | Side-by-side slider per state, element table, console warnings |
| `parity/report/report.json` | Machine-readable results (agents read this) |
| `parity/report/{current,diff}/…png` | Current captures and diff images |
| `parity/report/playwright/<test>/parity-diagnostics.json` | On test failure: unmocked API requests + console errors |
| `parity/baselines/<viewport>/<scenario>/<state>.{png,json}` | Reference captures |

Baselines and reports are git-ignored. Share baselines as a CI artifact or copy the folder
between worktrees. To compare across worktrees, point `PARITY_BASELINE_DIR` at the reference
worktree's `client/parity/baselines` (absolute path).

### Reference baselines for the Vue 3 migration

Baselines are **not committed**: a full set is ~15 MB of PNGs that changes on every
re-record. For the Vue 3 / Vuetify migration the reference is a **pinned commit on `main`**
(the last Vue 2 commit the migration branch was cut from). Anyone can rebuild identical
baselines from it:

```bash
git worktree add ../dive-parity-ref <pinned-ref>
cd ../dive-parity-ref/client && npm ci && npm run parity:baseline
# then, in the migration worktree:
PARITY_BASELINE_DIR=/abs/path/to/dive-parity-ref/client/parity/baselines npm run parity:check
```

Record baselines and check on the same machine and browser (`PARITY_CHANNEL`). Don't
symlink `node_modules` into a worktree: Vite refuses to serve files outside the checkout, so
icon fonts silently fail to load and every icon renders as a box.

### Moving baselines between branches

The usual flow uses two worktrees:

```bash
# in the main worktree
npm run parity:baseline
# in the migration worktree
PARITY_BASELINE_DIR=/path/to/main-worktree/client/parity/baselines npm run parity:check
```

### Running in several worktrees at once

Each checkout gets its own dev-server port, derived from its path, so parallel runs don't share a
server. Before capturing, the harness checks that the server on its port serves this checkout
(Vite answers 403 for `/@fs/` paths outside its own project). If it doesn't, the run stops with an
error instead of capturing another worktree's code. Set `PARITY_PORT` to pick a port by hand.

Console warnings are compared after stripping absolute paths up to `client/`, the dev-server origin
and Vite's dependency hashes. A warning recorded in one worktree therefore matches the same warning
in another.

## Status rules

| Status | Rule (defaults; override with env) |
|---|---|
| pass | pixel diff ≤ 1% (`PARITY_PASS_PIXEL_PCT`) and every element moved/resized ≤ 2px (`PARITY_PASS_PX`) |
| warn | pixel diff ≤ 4% (`PARITY_WARN_PIXEL_PCT`), elements ≤ 6px (`PARITY_WARN_PX`), a new or missing *auto* element, or a screenshot size change |
| fail | anything larger, a tagged (`data-testid`) element missing or changing visibility, or **new** `[Vue warn]` / `[Vuetify]` console warnings |

A `main` vs `main` run gives 0.00% / 0px on every state (measured).

## Environment variables

| Var | Purpose |
|---|---|
| `PARITY_MODE` | `baseline` or `check` (set by the npm scripts) |
| `PARITY_CHANNEL` | `chrome` to use system Chrome instead of Playwright's Chromium (`npx playwright install chromium`). Use the same browser for baseline and check |
| `PARITY_BASELINE_DIR` | Where baselines live (default `parity/baselines`) |
| `PARITY_INJECT_CSS` | Extra CSS appended to every page: try a fix without editing source, or prove the harness catches a change |
| `PARITY_PORT` | Port for the harness's Vite server. Default: derived from the checkout path (8100–8899), so each worktree gets its own |
| `PARITY_BASE_URL` | Use an already-running app instead of starting Vite on `PARITY_PORT` |
| `PARITY_WORKERS` | Parallel workers (default: half the CPU cores, between 2 and 8). More than 8 barely helps, because the single Vite dev server becomes the bottleneck, and it makes hover-timed states flaky |
| `PARITY_HAR` / `PARITY_HAR_RECORD=1` | Replay / record API traffic from a real backend (via the Vite proxy, `VITE_API_PROXY_TARGET`) instead of hand-written fixtures |
| `PARITY_PASS_PX`, `PARITY_WARN_PX`, `PARITY_PASS_PIXEL_PCT`, `PARITY_WARN_PIXEL_PCT`, `PARITY_PIXEL_THRESHOLD` | Thresholds |

## Writing a scenario

```ts
// parity/scenarios/annotator-sidebar.scenario.ts (excerpt)
import { test } from '../lib/fixture';
import { clickAndPark, iconButton } from '../lib/helpers';
import { openAnnotator } from '../fixtures/annotator';

test('annotator-type-settings', async ({ page, parity }) => {
  await openAnnotator(page, parity);   // mocks API, opens viewer, hides GeoJS layers
  // Cogs in DOM order: top bar, type list header, track list header.
  await clickAndPark(iconButton(page, 'mdi-cog').nth(1));
  await parity.capture('open');
});
```

Helpers (`lib/helpers.ts`):

- `iconButton(scope, 'mdi-cog')`: visible buttons containing that Material Design icon.
  `<i class="mdi mdi-…">` renders the same in Vuetify 2 and 3, so this is the stable way to
  reach icon-only buttons that have no accessible name.
- `clickAndPark(locator)`: click, then move the mouse to a corner so hover tooltips don't
  leak into the capture.
- `openAnnotator(page, parity)` (`fixtures/annotator.ts`): mock the API, open the viewer,
  wait for the track list, and hide the GeoJS layers.

- The test title is the scenario name and `capture(name)` names the state. Keep both stable;
  they're the baseline keys.
- Interact with **selectors that work in both Vuetify 2 and 3**: roles, visible text and
  `data-testid`. Avoid `.v-*` classes in scenarios.
- Missing fixture? Unanswered requests get a 404 and show up in the report ("unmocked API
  requests") and in `parity-diagnostics.json`. Add them to `fixtures/`.
  Routes are first-match-wins: put specific routes before generic ones.
- Non-200 or non-JSON responses: use `reply(status, json)` / `raw(body, contentType)` from
  `lib/mockApi.ts`. A plain object is always a 200 JSON body (Girder objects often have a
  `status` field, so this can't be inferred).
- `capture()` options: `mask`, `clip` (a locator: geometry + screenshot scoped to it),
  `fullPage`, `autoElements: false`, `quietMs`.
- **Prefer hiding over masking.** A `mask` is painted on top of everything, including menus
  and dialogs that open over the masked region. To drop noisy content, hide it with CSS
  (`page.addStyleTag`), as `openAnnotator` does for GeoJS.
- `open-on-hover` menus close shortly after the mouse leaves, so `clickAndPark` races the
  capture. Wait for the menu, then `hover()` something inside it (see `annotator-time-filter`).
- One test per menu/dialog: tests run in parallel and a broken one doesn't hide the others.
- Check new scenarios by eye once: open the baseline PNGs and confirm each state shows what
  its name says (a click that misses still produces a valid-looking capture).

## Desktop (Electron) scenarios

The desktop renderer runs in the same headless Chrome as the web app, loaded from
`/desktop.html` on the same Vite server. Electron itself isn't launched:

- `lib/desktopBridge.ts` replaces the preload bridge (`window.diveDesktop`). `invoke(channel,
  ...args)` is answered in Node from an `IpcRoutes` table, keyed by channel name. Unhandled
  channels resolve to `null` and are reported as `IPC <channel>` alongside unmocked HTTP.
  Native file dialogs resolve as cancelled unless a scenario routes the `OPEN_DIALOG`
  pseudo-channel (exported by `lib/desktopBridge.ts`) to `{ canceled: false, filePaths }`;
  that is how `desktop-import` reaches the import dialogs. The app version is pinned, so a version bump on either branch
  isn't a visual diff.
- `server-info` points the renderer at `http://127.0.0.1:8099/api`. Nothing listens there:
  `parity.desktop()` installs the HTTP mock on that origin (with CORS headers).
- localStorage (settings, acknowledged version, recents) is seeded before boot.

```ts
import { openDesktop } from '../fixtures/desktop';

test('desktop-settings', async ({ page, parity }) => {
  await openDesktop(page, parity, 'settings', {
    ipc: { 'validate-settings': 'VIAME install not found' },   // per-test override
  });
  await page.getByText('Synchronize Recents').waitFor();
  await parity.capture('default');
});
```

Why not real Electron? The Vue/Vuetify migration only changes the renderer. Launching
Electron would need an `electron-vite build` per run plus real datasets and settings on disk,
and it would add main-process behavior that doesn't affect how pages look.
Playwright's `_electron.launch()` remains an option for a separate smoke test.

## Scenario inventory (194 states = 97 per viewport)

| File | Scenarios |
|---|---|
| `web-shell` | login dialog, data browser (+ row selected), jobs (empty) |
| `web-pages` | shared, label summaries, trained models, review, scoring (+ new run), admin (recents, users, jobs, addons, branding, update), data browser run-pipeline menu, run-training menu, upload dialog, new-folder dialog, empty subfolder |
| `annotator` | viewer default, track selected |
| `annotator-menus` | run pipeline menu, import menu, download menu, help dialog, user settings, edit+visibility bars collapsed, visibility advanced settings |
| `annotator-sidebar` | type settings, track settings, type editor, type search filtered, confidence advanced (threshold panel), track notes dialog, track type combobox focused |
| `annotator-controls` | timeline events view, timeline collapsed, image adjustments, lock-to-track toggled, time filter, next frame, context sidebar |
| `desktop-pages` | library/recent (+ row selected, bulk-import / open-image-sequence / open-video split menus), settings (+ invalid VIAME path), jobs (history, queued), add-ons, training, models, query, review, pipelines (+ type menu), scoring (+ new run) |
| `desktop-viewer` | viewer default, Export menu, Import menu, Run pipeline menu, "Other" nav menu, dataset locations dialog |
| `annotator-details` | track details (empty, selected), attribute editor (edit, add), merge mode, group editing, delete-all-tracks dialog |
| `annotator-context` | context panels: group manager, attribute details (no mode, filtering, timeline), attribute track filters (+ add-filter dialog), revision history, annotation sets, panel picker open |
| `annotator-dialogs` | prompt-service delete confirmation, autosave prompt (download with unsaved changes) |
| `web-review` | review grid with a dataset loaded, datasets tab |
| `desktop-multicam` | two-camera viewer, multicam toolbar (track selected), camera select, Multi Camera Tools panel, import Multi Camera / Stereo dialogs |
| `desktop-import` | import image-sequence dialog (+ advanced options), bulk import dialog |

`annotator-context` uses `annotatorRichRoutes` (a track group, a second annotation set,
three revisions) so those panels have rows; the older annotator scenarios keep the plain
fixture so their captures don't move. Loaded groups never reach the Group Manager list on
`main` (the group store's sorting is never enabled), so that capture shows "Groups (0)".

Not covered yet: video datasets, large-image, admin stats tab (charts), non-empty desktop
job lists and stereo calibration / camera registration.

## Tagging elements (`data-testid`)

Auto elements cover buttons and text, but the containers whose alignment matters (rows,
toolbars, panels, inputs) need explicit ids. Format: `area-thing[-variant]`, e.g.
`tracklist-row-0`, `topbar-run-pipeline-btn`, `context-panel-threshold`. Vuetify passes
attributes through to the root element in both v2 and v3. Never rename an id after baselines
exist; the comparison is keyed on it.

## Layout

```
parity/
  playwright.config.ts   viewports (1920x1080, 1366x768), Vite web server, browser options
  lib/
    fixture.ts           `test` with the `parity` fixture: mock(), capture(); diagnostics on failure
    capture.ts           geometry + computed-style snapshot, screenshot
    compare.ts           geometry diff, pixel diff, pass/warn/fail rules
    mockApi.ts           route table for /api/v1/** (or any prefix/origin), reply()/raw(), HAR replay/record
    desktopBridge.ts     mocked Electron preload bridge (window.diveDesktop) + seeded localStorage
    helpers.ts           iconButton(), clickAndPark(), resetOverlays()
    stabilize.ts         frozen clock, no motion, local Roboto, external requests blocked
    summarize.ts         report.json + index.html + console table (global teardown)
    globalSetup.ts       clears stale outputs
  fixtures/              web.ts (user, folders, config), annotator.ts (dataset, frames, tracks),
                         desktop.ts (IPC answers, settings, recents, desktop viewer dataset)
  scenarios/             *.scenario.ts
```

## Known limits

- Desktop runs as a mocked renderer, not real Electron (see Desktop scenarios).
- GeoJS layers are hidden in annotator captures (WebGL drawing isn't a Vuetify concern), so
  annotation rendering itself isn't checked.
- The Vite dev server is used, not a production build. Fine for parity (same CSS both sides), but
  run on the same machine and browser for baseline and check.
