# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = [
#     "click",
#     "girder-client",
#     "kokoro-onnx==0.6.1",
#     "playwright>=1.59",
# ]
# ///
"""Record a DEMO script against a development DIVE as an MP4 small enough for a PR. See README.md.

Works on a fresh copy of the demo's sample dataset, which is removed afterwards.
Prints one JSON line with the video, its size, and the footage credit to put in the PR.
"""
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import click
import girder_client
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

from desktop import desktop_page
from narration import DEFAULT_VOICE, SAMPLE_RATE, Narrator

HERE = Path(__file__).resolve().parent
SAMPLES = HERE.parent / "sampleDatasets"
LOADER = SAMPLES / "loadDatasets.py"
sys.path.append(str(SAMPLES))
from loadDatasets import obtain  # noqa: E402
SIZE = {"width": 1280, "height": 720}
FPS = 30
# A normal speaking rate, so captions leave room for narration of the same text.
WORDS_PER_SECOND = 2.5
MIN_CAPTION_SECONDS = 2
PAUSE_AFTER_SPEECH = 0.4
AUDIO_BITRATE = 96_000
CAPTION = """
<div style="position:fixed; left:50%; {side}:14px; transform:translateX(-50%); max-width:1000px;
  padding:10px 20px; border-radius:8px; background:rgba(0,0,0,.88); color:#fff;
  font:500 21px/1.35 Roboto,Arial,sans-serif; text-align:center; pointer-events:none"></div>
"""


class Demo:
    """What a demo script gets: `page` is the Playwright page, `say` adds a captioned step.

    `desktop` is true when recording DIVE Desktop, for steps that differ there.
    """

    def __init__(self, page, narrator=None, desktop=False):
        self.page = page
        self.narrator = narrator
        self.desktop = desktop
        self.captions = []
        self.started = time.monotonic()

    def elapsed(self):
        return time.monotonic() - self.started

    @contextmanager
    def say(self, text, side="bottom", spoken=None):
        """Caption the actions in the block, holding until there was time to read or say it.

        `spoken` replaces the text in the narration, for words the voice gets wrong.
        """
        start = self.elapsed()
        speech = self.narrator.speak(spoken or text, start) if self.narrator else None
        escaped = text.replace("&", "&amp;").replace("<", "&lt;")
        html = CAPTION.format(side=side).replace("></div>", f">{escaped}</div>")
        with self.page.screencast.show_overlay(html):
            yield
            needed = max(MIN_CAPTION_SECONDS, len(text.split()) / WORDS_PER_SECOND)
            if speech:
                needed = max(needed, len(speech.result()[0]) / SAMPLE_RATE + PAUSE_AFTER_SPEECH)
            self.page.wait_for_timeout(max(0, needed - (self.elapsed() - start)) * 1000)
        self.captions.append((start, self.elapsed(), text))


def load_script(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    for name in ("TITLE", "DATASET", "demo"):
        if not hasattr(script, name):
            raise click.ClickException(f"{path} does not define {name}")
    return script


def import_dataset(name, folder, api_url, token_env):
    command = ["uv", "run", "-q", "--script", str(LOADER), name]
    command += ["--folder", folder, "--api-url", api_url]
    result = subprocess.run(command, env=token_env, stdout=subprocess.PIPE, text=True)
    if result.returncode:
        raise click.ClickException(f"Could not import {name}")
    return json.loads(result.stdout.splitlines()[-1])


def open_web(page, dataset):
    page.goto(dataset["viewer"])
    page.get_by_text("Type Filter").wait_for(timeout=60_000)
    page.wait_for_load_state("networkidle")
    page.wait_for_timeout(1500)
    # DIVE announces the import job that just finished; it is not part of the demo.
    if page.get_by_text("Pipeline Finished").count():
        page.get_by_role("button", name="Reload").click()
        page.get_by_text("Pipeline Finished").wait_for(state="hidden")
        page.wait_for_timeout(1500)


@contextmanager
def web_page(playwright, dataset, token, headed):
    try:
        # The full browser in headless mode; the lighter headless shell has no GPU rendering.
        browser = playwright.chromium.launch(channel="chromium", headless=not headed)
    except PlaywrightError as error:
        if "playwright install" not in str(error):
            raise
        raise click.ClickException(
            "Install the browser first: uvx playwright install chromium"
        ) from error
    try:
        page = browser.new_context(viewport=SIZE).new_page()
        page.add_init_script(f"localStorage.setItem('girderToken', {json.dumps(token)})")
        open_web(page, dataset)
        yield page
    finally:
        browser.close()


def record(script, page, dataset, webm, narrator, desktop=False):
    """Run the demo on an open viewer. Return its captions and the seconds to cut from the start."""
    page.screencast.start(path=webm, size=SIZE, fps=FPS)
    started = time.monotonic()
    try:
        if desktop:
            # Starting to record briefly resizes Electron's page, which leaves the image off center.
            page.wait_for_timeout(1000)
            page.get_by_role("button", name="(r)eset pan and zoom").click()
            page.mouse.move(0, 0)
            page.wait_for_timeout(1000)
        demo = Demo(page, narrator, desktop)
        lead = demo.started - started if desktop else 0
        page.screencast.show_actions(cursor="pointer", style={"title": "display:none"})
        page.screencast.show_chapter(script.TITLE, duration=2000)
        script.demo(demo)
        credit = f"{dataset['attribution']} License: {dataset['license']}"
        page.screencast.show_chapter("Sample footage", description=credit, duration=3000)
    finally:
        page.screencast.stop()
    return demo.captions, lead


def record_web(script, webm, narrator, url, username, password, headed):
    """Record against a DIVE server, on a copy of the dataset that is removed afterwards."""
    api_url = f"{url.rstrip('/')}/api/v1"
    client = girder_client.GirderClient(apiUrl=api_url)
    environment = dict(os.environ)
    if api_key := os.environ.get("GIRDER_API_KEY"):
        client.authenticate(apiKey=api_key)
    else:
        username = username or click.prompt("Login")
        password = password or click.prompt("Password", hide_input=True)
        client.authenticate(username, password)
        environment.update(GIRDER_USERNAME=username, GIRDER_PASSWORD=password)
    folder = f"DIVE demo {time.strftime('%Y%m%d-%H%M%S')}-{os.getpid()}"
    try:
        dataset = import_dataset(script.DATASET, folder, api_url, environment)
        with sync_playwright() as playwright:
            with web_page(playwright, dataset, client.token, headed) as page:
                return dataset, *record(script, page, dataset, webm, narrator)
    finally:
        # Only this run's own copy, found by its unique name.
        user = client.get("user/me")["_id"]
        for copy in client.listFolder(user, "user", name=folder):
            client.delete(f"folder/{copy['_id']}")


def record_desktop(script, webm, narrator, work):
    """Record a separate DIVE Desktop built from the current code."""
    entries = json.loads((SAMPLES / "datasets.json").read_text())["datasets"]
    dataset = next((entry for entry in entries if entry["name"] == script.DATASET), None)
    if not dataset:
        raise click.ClickException(f"Unknown dataset: {script.DATASET}")
    root = obtain(dataset, SAMPLES / "sample")
    with sync_playwright() as playwright:
        with desktop_page(playwright, root, dataset, work, SIZE) as page:
            return dataset, *record(script, page, dataset, webm, narrator, desktop=True)


def ffmpeg(*arguments):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, arguments)], check=True)


def seconds_in(path):
    command = ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0"]
    return float(subprocess.check_output([*command, str(path)]))


def encode(webm, output, limit_bytes, narration=None, lead=0):
    """Write H.264, which GitHub plays inline, lowering quality only when over the limit."""
    video = ["-c:v", "libx264", "-preset", "slow", "-pix_fmt", "yuv420p"]
    seconds = seconds_in(webm) - lead
    recording = ["-ss", lead, "-i", webm]
    sources, audio, audio_rate = [*recording], [], 0
    if narration:
        audio_rate = AUDIO_BITRATE
        sources += ["-i", narration]
        # Even out the loudness, and pad with silence to the length of the video.
        audio = ["-af", f"loudnorm=I=-16:TP=-1.5,apad=whole_dur={seconds}", "-ar", 48000]
        audio += ["-c:a", "aac", "-b:a", AUDIO_BITRATE]
    finish = [*audio, "-movflags", "+faststart", output]
    ffmpeg(*sources, *video, "-crf", 22, *finish)
    if output.stat().st_size <= limit_bytes:
        return
    rate = int(limit_bytes * 8 * 0.93 / seconds) - audio_rate
    if rate <= 0:
        raise click.ClickException("The demo is too long for the size limit; shorten it")
    log = webm.with_suffix("")
    passes = [*video, "-b:v", rate, "-passlogfile", log]
    ffmpeg(*recording, *passes, "-pass", 1, "-f", "null", os.devnull)
    ffmpeg(*sources, *passes, "-pass", 2, *finish)
    if output.stat().st_size > limit_bytes:
        raise click.ClickException(f"{output} is still over the size limit; shorten the demo")


def subtitles(captions):
    def stamp(seconds):
        ms = round(seconds * 1000)
        return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"

    return "\n".join(
        f"{number}\n{stamp(start)} --> {stamp(end)}\n{text}\n"
        for number, (start, end, text) in enumerate(captions, 1)
    )


@click.command(help=__doc__)
@click.argument("script", metavar="DEMO", type=click.Path(exists=True, path_type=Path))
@click.option("--desktop", is_flag=True, help="Record DIVE Desktop, built from the current code.")
@click.option("--url", default="http://localhost:8080", show_default=True, help="DIVE to record.")
@click.option("--username", envvar="GIRDER_USERNAME")
@click.option("--password", envvar="GIRDER_PASSWORD")
@click.option("--output", "-o", type=click.Path(path_type=Path), help="Default: videos/<demo>.mp4")
@click.option("--max-mb", default=9.5, show_default=True, help="GitHub accepts under 10 MB.")
@click.option("--narrate", is_flag=True, help="Speak the captions as well as showing them.")
@click.option("--voice", default=DEFAULT_VOICE, show_default=True, help="Voice for --narrate.")
@click.option("--headed", is_flag=True, help="Show the browser while recording.")
def main(script, desktop, url, username, password, output, max_mb, narrate, voice, headed):
    name = f"{script.stem}-desktop" if desktop else script.stem
    output = output or HERE / "videos" / f"{name}.mp4"
    output.parent.mkdir(parents=True, exist_ok=True)
    demo_script = load_script(script)
    narrator = Narrator(voice) if narrate else None
    # An open app can still be writing its profile while this is removed.
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temporary:
        work = Path(temporary).resolve()
        webm = work / "recording.webm"
        if desktop:
            dataset, captions, lead = record_desktop(demo_script, webm, narrator, work)
        else:
            dataset, captions, lead = record_web(
                demo_script, webm, narrator, url, username, password, headed
            )
        track = None
        if narrator:
            track = work / "narration.wav"
            narrator.write_track(track)
        encode(webm, output, max_mb * 1e6, track, lead)
    output.with_suffix(".srt").write_text(subtitles(captions))
    summary = {
        "video": str(output),
        "seconds": round(seconds_in(output), 1),
        "megabytes": round(output.stat().st_size / 1e6, 2),
        "attribution": dataset["attribution"],
        "license": dataset["license"],
    }
    click.echo(json.dumps(summary))


if __name__ == "__main__":
    main()
