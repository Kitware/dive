# Demo videos

Records a short, captioned video of DIVE, web or desktop, for a pull request, with optional
narration. A demo is a small Python file, so the video can be recorded again after the UI changes.

## Setup

Needs `ffmpeg`. Recording web DIVE also needs a running DIVE and Playwright's browser:

```bash
uvx playwright install chromium
```

## Record

```bash
uv run --script recordDemo.py demos/reviewPolygons.py
```

This records the web dev server at `http://localhost:8080`, so it shows uncommitted client changes.
Use `--url http://localhost:8010` for the Docker Compose build. Set `GIRDER_USERNAME` and
`GIRDER_PASSWORD`, or `GIRDER_API_KEY`, to skip the login prompt.

Each run imports a fresh copy of the demo's [sample dataset](../sampleDatasets/README.md) and removes
it afterwards, so a demo can edit data freely. The result goes to `videos/` (git-ignored):

- an MP4 under GitHub's 10 MB limit, ending with the footage credit
- an `.srt` file with the caption text and timing

It also prints the attribution and license to put in the PR description.

## Attach to a pull request

With GitHub CLI 2.99.0 or newer:

```bash
gh pr edit <number> --attach videos/reviewPolygons.mp4
```

This adds the video to the end of the description, where GitHub shows it in a player. `gh pr edit --help`
explains how to place it elsewhere.

## Record DIVE Desktop

```bash
uv run --script recordDemo.py demos/reviewPolygons.py --desktop
```

This builds the current client code in a temporary copy and opens it with its own settings and data.
It does not use your `~/VIAME_DATA`, and a DIVE Desktop that is already open can stay open. It needs
the client's `node_modules` but no server or login. The video is named `<demo>-desktop.mp4`.

- A window opens while recording. On a machine without a display, use `xvfb-run`.
- The same demo usually works on both platforms. Use `if d.desktop:` for steps that differ.
- Steps that run a pipeline need VIAME installed.

## Narrate

```bash
uv run --script recordDemo.py demos/reviewPolygons.py --narrate
```

This speaks the captions, which stay on screen for people who watch muted. Speech is generated on
your machine by [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M) (Apache 2.0). The first use
downloads 192 MB to `~/.cache/dive-demo-videos`.

The default voice is Heart (`af_heart`). Pass `--voice` for another, e.g. `af_bella` or `am_michael`;
an unknown name lists them all. If a word is mispronounced, spell it out for the voice only:
`d.say("Run a VIAME pipeline.", spoken="Run a vy-aim pipeline.")`.

## Write a demo

Start from [demos/reviewPolygons.py](demos/reviewPolygons.py). A demo defines:

- `TITLE`: shown on the opening card
- `DATASET`: a name from `findDatasets.py`
- `demo(d)`: the steps, starting with the dataset open in the viewer. `d.page` is a [Playwright page](https://playwright.dev/python/docs/api/class-page).

Wrap each step in `with d.say("..."):`. The caption stays up while the block runs, and at least as
long as it takes to say aloud. Pass `side="top"` when the bottom of the window matters.

- Show one change, in under a minute.
- Say what the user does and what happens, one sentence per step.
- Pause about half a second before a click, so viewers can follow the pointer.
- Find controls by their full accessible name, e.g. `name="(space) Play"`. Positions on the image
  need `page.mouse` and the fixed 1280x720 window.
- Watch the video before attaching it.
- Keep demos made for a single PR out of the commit; commit one only if it will be reused.
