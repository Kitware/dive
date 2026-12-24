---
name: dive-pr
description: Prepare a DIVE pull request - run the gates, check platform parity, capture screenshots, write local test steps and fill the PR template. Use when opening or updating a PR in Kitware/dive.
---

# Prepare a DIVE PR

1. **Scope.** Run `git diff main...HEAD --stat`. If the diff covers more than one concern, stop and suggest splitting it.
2. **Gates.** Run the client and/or server gates from the root AGENTS.md for the sides the diff touches. Fix failures before going on.
3. **Parity.** For each changed file in a desktop ↔ web pair (see the root AGENTS.md table), check that the counterpart changed too. If it didn't:
   - If this is deliberately desktop-first, make sure the web UI hides the feature, and draft the "what the web version needs" note.
   - Otherwise, implement the counterpart, or ask.
4. **Test data.** If a reviewer needs specific data, use the `dive-test-data` skill, then reference the generator in the test steps.
5. **Screenshots** (UI changes only):
   - Web: start or reuse the web dev server and open the changed views in the browser.
   - Desktop-only: use the debug-port method in the root AGENTS.md and capture with `Page.captureScreenshot`.
   - Capture the main changed elements.
   - If the change is a workflow with several steps, also record a demo video: write a demo script as described in `samples/scripts/demoVideos/README.md`, record it with `--narrate` (and `--desktop` for a desktop change), and check frames from the video. Put the printed attribution and license in the description.
   - If the change also updates `docs/`, save the images to `docs/images/<Feature>/` and link them from the docs.
   - Attach the images and video to the PR yourself. Reference each file in the PR body, e.g. `![Settings page](./settings.png)` or `![](./demo.mp4)`, and pass it as well: `gh pr create --body-file body.md --attach ./settings.png --attach ./demo.mp4` (or `gh pr edit`). `gh` uploads the files and replaces the references. Paths are relative to the body file.
   - `--attach` needs GitHub CLI 2.99.0 or newer; if it is older, ask the user to upgrade it. Only if attaching fails, list each needed shot (view + state) under Screenshots for a human to add.
6. **Docs.** Update `docs/` for user-facing changes, and replace screenshots that now show outdated UI.
7. **Description.** Fill in every section of `.github/PULL_REQUEST_TEMPLATE/agent.md`.
   - Write the Summary's "User workflow" from the annotator's point of view: where they start, what they click, and what they see. For a behavior change, cover before and after.
   - Under "How to test locally", write numbered steps a reviewer can follow cold: the branch, the commands, the data to load, what to click, and the expected result.
   - Tick only the boxes that were actually done, and state what wasn't exercised (for desktop, use the debug-port method in the root AGENTS.md "Definition of done").
