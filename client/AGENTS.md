# DIVE client

The repo-wide rules are in the root [AGENTS.md](../AGENTS.md). Import aliases: `vue-media-annotator` → `src/`, plus `dive-common` and `platform`.

## Vue 3 / Vuetify 4 / Electron traps

- Reactive proxies can't cross Electron's `contextBridge` ("An object could not be cloned"):
  - Send plain data through `platform/desktop/frontend/ipc.ts`.
  - Send large payloads as JSON strings.
- Vuetify 4 sliders emit `end` only on pointer release. Use `update:model-value` for live updates.
- Router guards return a value. Don't call `next()`.
- Any `[Vue warn]` fails a test (`test/setup/vuetify.ts`). Fix the cause; don't silence it.
- Don't call `splice` on a reactive array inside a loop. Use the store's batch methods (e.g. `removeMany`).
- `divecli` (`platform/desktop/backend/cli.ts`) must not import `electron` or `background.ts`. Add new files on its import path to `tsconfig.cli.json`, and run `npm run build:cli`.
- Run `npm run build:web` when you change build config, aliases or dynamic imports.

## Bugs that recurred

- IDs are numbers and track `0` is valid. Compare with `=== undefined` / `== null`, never truthiness.
- Bulk actions (delete all, etc.) act only on what the current filters show.
- `await` anything that must finish before a dataset opens (alignment, calibration).
- Cancel or close on a dialog or job must leave state exactly as it was before it opened. Cover that path in a spec.
- Write special characters such as a BOM as escapes (`'\uFEFF'`), not as literal characters.

## Saving

- New pages and flows must respect the unsaved-change guards (route leave, desktop window close, CLI open).
- Don't auto-save while a leave or confirm dialog is open.
- Web saves create revisions, so don't increase how often the web client auto-saves.

## Tests

- Specs are `*.spec.ts` (vitest), next to the source. Component, store and web-girder specs run in jsdom, selected by path glob in `vite.config.ts`.
- New logic with branches or data transforms gets a spec. Put it in a plain `.ts` module beside a `.spec.ts`, as `dive-common/*.ts` does, not inside a component.
