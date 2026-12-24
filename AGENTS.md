# DIVE

DIVE is a video and image annotation tool for VIAME. It ships as two platforms built from one client:

- **Web**: Vue 3 + Vuetify 4 on a Girder 5 server (Python) with Celery jobs. The server is shared by many users at once.
- **Desktop**: an Electron app with a Node backend that runs VIAME locally for one user.

Area rules live in [client/AGENTS.md](client/AGENTS.md) and [server/AGENTS.md](server/AGENTS.md). Before editing anything under `client/` or `server/`, read that folder's AGENTS.md if your tool hasn't already loaded it. User docs are in `docs/` (mkdocs).

## Where the two platforms meet

Most bugs come from changing one side of a pair and not the other:

| Desktop | Web / server |
| --- | --- |
| `client/platform/desktop/backend/native/*` | `server/dive_server` (REST) + `server/dive_tasks` (jobs) + `client/platform/web-girder` |
| `client/platform/desktop/backend/serializers/*` | `server/dive_utils/serializers/*` |

- Code shared by both platforms' UIs goes in `client/dive-common`.
- The annotator core (`client/src`, published as `vue-media-annotator`) holds no platform-specific code.

## Commands

| Task | Command |
| --- | --- |
| Client setup (from `client/`) | `ONNXRUNTIME_NODE_INSTALL=skip npm ci`. CI skips that download because it times out; the app uses `onnxruntime-web`. |
| Server setup | Python 3.10–3.11 (`server/pyproject.toml` requires <3.12; CI uses 3.11). If your default Python is newer, pin every tox env: `tox -e lint,testunit -x testenv.base_python=python3.11`. |
| Client (from `client/`) | `npm run lint && npm run lint:templates && npm run typecheck && npm test` |
| One client spec | `npx vitest run path/to/file.spec.ts` |
| Server (from `server/`) | `tox -e lint,testunit`. `tox -e format` applies black + isort. |
| Web dev server | `npm run dev` on :8080. It proxies the API to Girder on :8010, started with `docker compose up -d` at the repo root. |
| Desktop app | `npm run dev:electron` |
| Find a sample dataset | `uv run --script samples/scripts/sampleDatasets/findDatasets.py <words for what you're testing>`. Prints the hosted location, description, credit and import command. |

CI runs all of these, plus `build:web` and an Electron build. Run the gates for every side you touched before saying you're done.

## Definition of done

- The gates pass.
- For a UI or behavior change, you exercised it in the running web app:
  - If a dev server is already running, use it.
  - If not, start one yourself.
  - Never stop a server you didn't start.
- For desktop changes, exercise them in Electron through its debug port:
  - Start it from `client/` with `npm run serve:electron -- --noSandbox --remoteDebuggingPort 9222`. Electron needs a display; on a headless machine use a virtual one (e.g. `xvfb-run`).
  - Drive the renderer over the Chrome DevTools Protocol at `localhost:9222`. Node's built-in `WebSocket` is enough: `Runtime.evaluate`, `Input.dispatchMouseEvent`, `Page.captureScreenshot`.
  - Only one instance runs at a time. If the user already has `dev:electron` open, ask before restarting it with the debug port.
  - If you couldn't exercise it, the PR says "desktop not exercised".

## Platform rules

1. **Build for both platforms unless the web version would hurt the shared server.**
   - The default is parity: change the counterpart in the table above, or say in the PR why it doesn't apply.
   - Desktop-first is fine for structurally complex features: ship desktop now and do the web version in a later PR. Choose it when the web version needs significant new server structure, or would load a server many users share. When you do:
     - Say so in the PR, with a short note on what the web version needs.
     - Hide the feature in the web UI. Don't show a broken control.
   - Docs must say which platforms a feature supports, and must not describe a both-platform feature as single-platform.

2. **Put work where it scales.**
   - *Interactive* (short, the user is waiting, e.g. click-to-segment): run it in the browser. Try Hugging Face transformers.js (`@huggingface/transformers`, which loads Hugging Face Hub models; see `dive-common/use/segmentation/SamOnnx.ts`) or `onnxruntime-web` before anything server-side. Never run GPU inference inside a web request: the web deployment's few GPUs are busy with long jobs, and CPU-only deployments have none.
   - *Heavy or long* (tiling, conversion, decoding, multicam finalize): run it as a server job, never in a request thread or the UI. Server GPU work goes through the job queue and takes the GPU reservation.
   - *Dataset traversal*: use one server endpoint, not one client request per folder.
   - Cache per-dataset lookups; don't repeat them per track or annotation.
   - Desktop may use the local GPU directly.

3. **Reuse before adding.** Several PRs were closed for duplicating something DIVE already had.
   - Before adding a setting, list, button or store method, search for an existing one and name it in the PR.
   - Prefer Girder's built-ins (jobs, progress, email, tokens) over new DIVE code.
   - Never delete or rewrite data the user configured unless the user takes an explicit action to do it.
   - Make expensive actions an explicit button, not an automatic step.
   - Hide controls that don't apply in the current state, instead of disabling them.
   - If it's unclear where new UI belongs, ask.

4. **Multicam and stereo.**
   - Handle every camera. Code that reads only the first (canonical) camera is a recurring bug.
   - Tracks bind to the camera they were drawn on. Sub-cameras are not datasets.
   - Camera order comes from `orderedMultiCamCameraNames` in `client/dive-common/multicamDisplay.ts`. Don't sort cameras yourself.
   - Read current metadata, not a `subType` left over from a previous dataset.
   - Gate multicam-only code so single-camera datasets don't pay for it.

5. **Formats round-trip.**
   - A new annotation or metadata field must survive DIVE JSON, VIAME CSV and (KW)COCO, in both the desktop and the server serializers, with the same filtering and edge-case semantics on both.
   - Keep `dive_`-prefixed keys.
   - Persisted per-dataset fields go in `DatasetConfigMutable` and `DatasetConfigMutableKeys` (`client/dive-common/apispec.ts`) and in the server's `MetadataMutable` (`server/dive_utils/models.py`).
   - Document format changes in `docs/DataFormats.md`.

## Security and dependencies

- Never commit `.env`, Girder API keys, tokens or credentials. Use `.env.default` for documented defaults.
- Never run commands against the production server. The one exception is downloading the public sample datasets with `samples/scripts/sampleDatasets/loadDatasets.py`.
- Ask before adding or upgrading a dependency (`client/package.json`, `server/pyproject.toml`). Commit lockfile changes with the change that needs them.

## Docs

User-facing changes update `docs/` in the same PR, and new pages go in `mkdocs.yml`. UI-related docs changes add new screenshots to `docs/images/<Feature>/` or replace the outdated ones.

## Git and PRs

- One concern per PR. Don't put unrelated fixes on the current branch; check `git branch` before editing.
- Large features go in their own subfolder (with a README), not into shared hubs like `LayerManager.vue`.
- Fill in every section of `.github/PULL_REQUEST_TEMPLATE/agent.md` and pass it as the PR body (`gh pr create --body-file <filled copy>`). GitHub doesn't pre-fill it for human PRs. The Summary explains the user workflow: what the annotator does, step by step, where the feature lives in the UI, and how it differs from before. PRs are squash-merged with the title as the commit message: imperative, sentence case, describing the behavior ("Fix browser hang when deleting many tracks").
- **UI PRs** include:
  - Screenshots of the main changed elements. Attach images and videos yourself with `--attach` on `gh pr create` or `gh pr edit` (GitHub CLI 2.99.0 or newer; if it is older, ask to upgrade it). Only if that fails, list the shots needed under Screenshots so a human can add them.
  - For a workflow that screenshots don't explain, a short demo video recorded with `samples/scripts/demoVideos/` (see its README).
  - Step-by-step local test instructions.
  - When testing needs data, a hosted sample dataset if one fits (search with `findDatasets.py`, see Commands; credit its source when its footage appears in the PR). Otherwise, a generator added to or extended in `samples/scripts/` (a uv script with a PEP 723 header, using `click`, and `girder-client` for uploads), or a link to test data. If a generator would be too complex, describe the data setup in the test steps instead.
- Merge `main` into the branch before asking for review.
- **VIAME-linked changes.** If a change depends on or pairs with VIAME work (a new or changed pipeline, plugin, output format, or required VIAME version), link it in the PR's "Related VIAME work" section. Include:
  - The VIAME PR, branch or commit.
  - The minimum VIAME version or build needed to test it.
  - Whether the DIVE PR must merge before, after, or together with it.

  Put the link in the commit body too, so it survives the squash merge.
