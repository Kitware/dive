"""Run DIVE Desktop for recordDemo.py, apart from any copy the user has open."""
from contextlib import contextmanager
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import time

import click
from playwright.sync_api import Error as PlaywrightError

CLIENT = Path(__file__).resolve().parents[3] / "client"
NOT_SOURCE = shutil.ignore_patterns("node_modules", "dist*", ".electron", "lib")
START_TIMEOUT_SECONDS = 60


def build(work):
    """Build the current client code in a copy, leaving the user's build output alone."""
    modules = CLIENT / "node_modules"
    if not modules.exists():
        raise click.ClickException("Install the client first: see Commands in AGENTS.md")
    # Asking for Electron's path downloads the project's version if it is missing.
    electron = subprocess.check_output(["node", "-p", "require('electron')"], cwd=CLIENT, text=True)
    copy = work / "client"
    shutil.copytree(CLIENT, copy, ignore=NOT_SOURCE)
    (copy / "node_modules").symlink_to(modules, target_is_directory=True)
    click.echo("Building DIVE Desktop", err=True)
    command = ["node", str(modules / "electron-vite" / "bin" / "electron-vite.js"), "build"]
    result = subprocess.run(
        command, cwd=copy, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True
    )
    if result.returncode:
        raise click.ClickException(f"The desktop build failed:\n{result.stdout[-3000:]}")
    return electron.splitlines()[-1], copy


def media_path(folder, kind):
    """A folder of images, or the one file inside for a video or large image."""
    return folder if kind == "image-sequence" else next(folder.iterdir())


def import_flags(root, entry):
    """The launch flags that open a sample dataset."""
    kind = entry["type"]
    if "cameras" not in entry:
        flags = ["--import", media_path(root / "media", kind)]
        return [*flags, "--annotations", root / entry["annotations"], "--name", entry["name"]]
    flags = ["--name", entry["name"], "--default-display", entry["defaultDisplay"]]
    for camera, files in entry["cameras"].items():
        flags += ["--camera", f"{camera}={media_path(root / files['media'], kind)}"]
        flags += ["--annotations", f"{camera}={root / files['annotations']}"]
    if "calibration" in entry:
        flags += ["--calibration", root / entry["calibration"]]
    return flags


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def connect(playwright, port, app, log):
    """Wait for the app's window and return its page."""
    deadline = time.monotonic() + START_TIMEOUT_SECONDS
    browser = None
    while time.monotonic() < deadline and app.poll() is None:
        try:
            browser = browser or playwright.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
        except PlaywrightError:
            browser = None
        pages = [page for context in browser.contexts for page in context.pages] if browser else []
        for page in pages:
            if "desktop.html" in page.url:
                return page
        time.sleep(0.25)
    raise click.ClickException(f"DIVE Desktop did not start:\n{log.read_text()[-3000:]}")


def dismiss_notices(page):
    """Close what DIVE says on opening, such as that a video was converted."""
    dismiss = re.compile("^(ok|close)$", re.IGNORECASE)
    notice = page.locator(".v-overlay--active").get_by_role("button", name=dismiss)
    while notice.count():
        notice.last.click()
        page.wait_for_timeout(500)


@contextmanager
def desktop_page(playwright, root, entry, work, size):
    """Open the dataset in a separate DIVE Desktop with its own settings and data."""
    electron, client = build(work)
    home = work / "home"
    # A desktop without the fix for a missing projects folder shows a blank window.
    (home / "VIAME_DATA" / "DIVE_Projects").mkdir(parents=True)
    environment = {**os.environ, "HOME": str(home), "USERPROFILE": str(home)}
    environment.pop("ELECTRON_RUN_AS_NODE", None)
    port = free_port()
    command = [electron, ".electron/main/background.js", "--no-sandbox"]
    command += [f"--user-data-dir={work / 'profile'}", f"--remote-debugging-port={port}"]
    log = work / "desktop.log"
    with open(log, "w") as output:
        app = subprocess.Popen(
            command, cwd=client, env=environment, stdout=output, stderr=subprocess.STDOUT
        )
    try:
        page = connect(playwright, port, app, log)
        # Size the window before opening the dataset, because DIVE fits the image only once.
        page.set_viewport_size(size)
        page.get_by_text("Open images or video to get started").wait_for()
        # A second launch hands its dataset to the running app and exits.
        flags = map(str, import_flags(root, entry))
        subprocess.run([*command, *flags], cwd=client, env=environment, capture_output=True)
        page.get_by_text("Type Filter").wait_for(timeout=60_000)
        page.wait_for_timeout(1500)
        dismiss_notices(page)
        yield page
    finally:
        app.terminate()
        try:
            app.wait(5)
        except subprocess.TimeoutExpired:
            # The app may be asking about unsaved changes; its data is temporary.
            app.kill()
            app.wait()
