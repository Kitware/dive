import json
import logging
import os
from pathlib import Path
import shutil
import threading
import time
from typing import IO, Callable, Dict, List, Optional
from urllib.parse import urlparse
import zipfile

import gdown
from gdown.parse_url import is_google_drive_url, parse_url
from girder_client import GirderClient
from girder_worker.app import app
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import requests

from dive_tasks import utils
from dive_tasks.manager import patch_manager
from dive_tasks.pipeline_discovery import discover_configs
from dive_tasks.viame_config import EMPTY_JOB_SCHEMA, Config
from dive_utils.addons import file_md5

logger = logging.getLogger(__name__)

# Remembers the name and md5 of each zip in the zip directory
ZIP_MANIFEST = 'manifest.json'

MEGABYTE = 1 << 20
# How often a download is written to the job log
LOG_EVERY_PERCENT = 10
LOG_EVERY_MEGABYTES = 100
# How often a running download is checked for progress, cancellation and stalls
DOWNLOAD_POLL_SECONDS = 0.5
# Give up on a download that has received nothing for this long
DOWNLOAD_STALL_SECONDS = 60

# Called with the bytes received so far and the total, when the server gives one
ProgressCallback = Callable[[int, Optional[int]], None]


class DownloadCanceledError(Exception):
    """The job was canceled while an addon was downloading."""


class AddonProgress:
    """
    Reports downloads through the Girder job's progress, which holds a single value.
    Each addon is an equal share of it, since sizes are not known ahead of time.
    """

    def __init__(self, manager: JobManager, count: int, is_canceled: Callable[[], bool]):
        self.manager = manager
        self.count = count
        self.is_canceled = is_canceled
        self.index = 0
        self.name = ''
        self.logged = 0

    def start(self, index: int, name: str) -> None:
        self.index, self.name, self.logged = index, name, 0
        self._update(0, 'checking')

    def _update(self, fraction: float, status: str) -> None:
        self.manager.updateProgress(
            total=100,
            current=round(100 * (self.index + fraction) / self.count, 1),
            message=f'Addon {self.index + 1} of {self.count}: {self.name}, {status}',
        )

    def report(self, done: int, total: Optional[int]) -> None:
        if total:
            percent = 100 * done // total
            status = f'{done // MEGABYTE} / {total // MEGABYTE} MB ({percent}%)'
            step = percent // LOG_EVERY_PERCENT
            self._update(done / total, status)
        else:
            status = f'{done // MEGABYTE} MB'
            step = done // (LOG_EVERY_MEGABYTES * MEGABYTE)
            self._update(0, status)
        if step > self.logged:
            self.logged = step
            self.manager.write(f'{self.name}: {status}\n')

    def finish(self) -> None:
        self.manager.updateProgress(
            total=100, current=100, message='Extracting addons', forceFlush=True
        )


# https://github.com/VIAME/VIAME/blob/master/cmake/download_viame_addons.csv
UPGRADE_JOB_DEFAULT_URLS: List[str] = [
    'https://viame.kitware.com/api/v1/item/627b145487bad2e19a4c4697/download',  # HabCam
    'https://viame.kitware.com/api/v1/item/627b32b1994809b024f207a7/download',  # SEFSC
    'https://viame.kitware.com/api/v1/item/627b3289ea630db5587b577d/download',  # SWFSC-PengHead
    'https://viame.kitware.com/api/v1/item/627b326fea630db5587b577b/download',  # Motion
    'https://viame.kitware.com/api/v1/item/627b326cc4da86e2cd3abb5b/download',  # EM Tuna
    'https://viame.kitware.com/api/v1/item/627b3282c4da86e2cd3abb5d/download',  # MOUSS
    'https://viame.kitware.com/api/v1/item/615bc7aa7e5c13a5bb9af7a7/download',  # Aerial Penguin
    'https://viame.kitware.com/api/v1/item/629807c192adc2f0ecfa5b54/download',  # Sea Lion
]


def _normalize_google_drive_url(url: str) -> str:
    """Strip a leading www. so gdown recognizes common pasted Drive links."""
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    if host.startswith('www.'):
        return parsed._replace(netloc=host[4:]).geturl()
    return url


def is_google_drive_addon_url(url: str) -> bool:
    """Return True if url is a Google Drive link (after normalizing www.)."""
    return is_google_drive_url(_normalize_google_drive_url(url))


def download_google_drive_zip(url: str, output: IO[bytes], progress: ProgressCallback) -> None:
    """Download a publicly shared Google Drive zip via gdown."""
    gdown.download(
        url=_normalize_google_drive_url(url), output=output, quiet=True, progress=progress
    )


def download_http_zip(url: str, output: IO[bytes], progress: ProgressCallback) -> None:
    with requests.get(
        url,
        stream=True,
        timeout=DOWNLOAD_STALL_SECONDS,
        # Keeps Content-Length equal to the number of bytes received
        headers={'Accept-Encoding': 'identity'},
    ) as response:
        response.raise_for_status()
        total = int(response.headers.get('Content-Length') or 0) or None
        done = 0
        for chunk in response.iter_content(chunk_size=MEGABYTE):
            output.write(chunk)
            done += len(chunk)
            progress(done, total)
        if total and done != total:
            raise ValueError(f'incomplete download: received {done} of {total} bytes')


def run_download(url: str, output: IO[bytes], progress: AddonProgress) -> None:
    """
    Download url in a background thread while this one reports progress. Waiting on
    Girder then never pauses the transfer, and a transfer that hangs can be abandoned:
    gdown has no timeout of its own.
    """
    fetch = download_google_drive_zip if is_google_drive_addon_url(url) else download_http_zip
    abandoned = threading.Event()
    errors: List[Exception] = []
    done, total, last_data = 0, None, time.monotonic()

    def on_data(new_done: int, new_total: Optional[int]) -> None:
        nonlocal done, total, last_data
        if abandoned.is_set():
            raise DownloadCanceledError()
        done, total, last_data = new_done, new_total, time.monotonic()

    def target() -> None:
        try:
            fetch(url, output, on_data)
        except Exception as exc:
            errors.append(exc)

    thread = threading.Thread(target=target, name='addon-download', daemon=True)
    thread.start()
    try:
        while True:
            thread.join(DOWNLOAD_POLL_SECONDS)
            finished = not thread.is_alive()
            if errors:
                raise errors[0]
            if done:
                progress.report(done, total)
            if finished:
                return
            if progress.is_canceled():
                raise DownloadCanceledError()
            if time.monotonic() - last_data > DOWNLOAD_STALL_SECONDS:
                raise TimeoutError(f'no data received for {DOWNLOAD_STALL_SECONDS} seconds')
    finally:
        abandoned.set()


def _addon_zip_path_for_url(addon_url: str, addon_zip_dir: Path) -> Path:
    normalized = _normalize_google_drive_url(addon_url)
    if is_google_drive_url(normalized):
        file_id, _ = parse_url(normalized)
        if file_id:
            return addon_zip_dir / f'gdrive_{file_id}.zip'
    download_name = urlparse(addon_url).path.replace(os.path.sep, '_')
    return addon_zip_dir / f'{download_name}.zip'


def download_addon_zip(url: str, dest: Path, expected_md5: str, progress: AddonProgress) -> str:
    """
    Download url and return its md5. dest is only replaced once the whole file has
    arrived and matches expected_md5, so a failure leaves any existing zip usable.
    """
    partial = dest.with_name(f'{dest.name}.part')
    try:
        with open(partial, 'wb') as output:
            run_download(url, output, progress)
        actual_md5 = file_md5(partial)
        if expected_md5 and actual_md5 != expected_md5:
            raise ValueError(f'checksum mismatch: expected {expected_md5}, got {actual_md5}')
        if not zipfile.is_zipfile(partial):
            raise ValueError('the downloaded file is not a zip archive')
        partial.replace(dest)
        return actual_md5
    finally:
        partial.unlink(missing_ok=True)


def read_zip_manifest(zip_dir: Path) -> Dict[str, Dict[str, str]]:
    try:
        manifest = json.loads((zip_dir / ZIP_MANIFEST).read_text())
    except (OSError, ValueError):
        return {}
    return manifest if isinstance(manifest, dict) else {}


def update_zip_manifest(
    zip_dir: Path, catalog: Dict[str, Dict[str, str]], md5s: Dict[str, str]
) -> List[Dict[str, str]]:
    """
    Record every zip in zip_dir. Names are kept from earlier runs because a zip
    whose URL has left the catalog can no longer be named from it.
    """
    previous = read_zip_manifest(zip_dir)
    names = {
        _addon_zip_path_for_url(url, zip_dir).name: item['name'] for url, item in catalog.items()
    }
    manifest = {}
    for path in sorted(zip_dir.glob('*.zip')):
        known = previous.get(path.name, {})
        manifest[path.name] = {
            'name': names.get(path.name) or known.get('name', ''),
            'md5': md5s.get(path.name) or known.get('md5') or file_md5(path),
        }
    partial = zip_dir / f'{ZIP_MANIFEST}.part'
    partial.write_text(json.dumps(manifest, indent=2))
    partial.replace(zip_dir / ZIP_MANIFEST)
    return [{'file': file, **item} for file, item in manifest.items()]


def find_existing_zip(zip_dir: Path, zipfile_path: Path, name: str) -> Optional[Path]:
    """
    The zip to fall back on when an addon cannot be downloaded: the one for its URL,
    or else the newest earlier release, which is stored under the URL it came from.
    """
    if zipfile.is_zipfile(zipfile_path):
        return zipfile_path
    earlier = [
        zip_dir / file
        for file, item in read_zip_manifest(zip_dir).items()
        if name and item.get('name') == name and zipfile.is_zipfile(zip_dir / file)
    ]
    return max(earlier, key=lambda path: path.stat().st_mtime, default=None)


def report_installed_addons(gc: GirderClient, zips: List[Dict[str, str]]) -> None:
    gc.put(
        'dive_configuration/installed_addons',
        json={'downloaded': [item['file'] for item in zips], 'zips': zips},
    )


def extract_addons(conf: Config, manager: JobManager, zips: List[Path], staging: Path) -> None:
    """Build the complete pipeline directory in staging, leaving the live one alone."""
    staging.mkdir()
    # Seed base pipelines from the VIAME image when available (GPU workers only).
    if conf.viame_pipeline_path.exists():
        shutil.copytree(conf.viame_pipeline_path, staging / conf.pipeline_subdir)
    # Extract zipfiles over newly copied files.  Right now the zip archives
    # MUST contain the pipeline subdir (e.g. configs/pipelines) in their
    # internal structure.
    for zipfile_path in zips:
        manager.write(f'Extracting {zipfile_path}\n')
        try:
            with zipfile.ZipFile(zipfile_path) as z:
                z.extractall(staging)
        except Exception:
            manager.write(
                f'Failed to extract {zipfile_path}. The enabled pipelines were not changed. '
                'If the file is damaged, use force to download it again.\n'
            )
            raise
    if not (staging / conf.pipeline_subdir).exists():
        raise RuntimeError(f'No pipelines were found under {conf.pipeline_subdir}')


def swap_directory(new: Path, live: Path) -> None:
    """Replace live with new, putting live back if that fails."""
    old = live.with_name(f'{live.name}.old')
    shutil.rmtree(old, ignore_errors=True)
    live.rename(old)
    try:
        new.rename(live)
    except OSError:
        old.rename(live)
        raise
    shutil.rmtree(old, ignore_errors=True)


def publish_pipelines(conf: Config, manager: JobManager, gc: GirderClient) -> None:
    """Crawl the live pipeline directory and report what it holds to the server."""
    exists = conf.get_extracted_pipeline_path(missing_ok=True).exists()
    summary = discover_configs(conf.get_extracted_pipeline_path()) if exists else EMPTY_JOB_SCHEMA
    manager.write(str(summary))
    gc.put('dive_configuration/static_pipeline_configs', json=summary)


def install_addons(
    task: Task,
    conf: Config,
    manager: JobManager,
    gc: GirderClient,
    urls: List[str],
    force: bool,
    catalog: Dict[str, Dict[str, str]],
) -> bool:
    """
    Download the addons and replace the live pipeline directory with them. Returns
    False when canceled. The live directory is untouched unless this returns True.
    """
    context: dict = {}
    if utils.check_canceled(task, context):
        return False

    # zipfiles to extract after download is complete
    addons_to_update_update: List[Path] = []

    zip_md5s: Dict[str, str] = {}
    canceled = False
    progress = AddonProgress(
        manager, len(urls), lambda: utils.check_canceled(task, context, force=False)
    )

    for index, addon in enumerate(urls):
        zipfile_path = _addon_zip_path_for_url(addon, conf.addon_zip_path)
        known = catalog.get(addon, {})
        label = f"{known['name']} from {addon}" if known.get('name') else addon
        expected_md5 = known.get('md5', '')
        progress.start(index, known.get('name') or zipfile_path.name)
        try:
            current_md5 = file_md5(zipfile_path) if zipfile.is_zipfile(zipfile_path) else ''
            if current_md5:
                zip_md5s[zipfile_path.name] = current_md5
            outdated = bool(current_md5 and expected_md5 and current_md5 != expected_md5)
            if outdated:
                manager.write(f'{zipfile_path} does not match the catalog md5, updating\n')
            if not current_md5 or outdated or force:
                manager.write(f'Downloading {label} to {zipfile_path}\n')
                zip_md5s[zipfile_path.name] = download_addon_zip(
                    addon, zipfile_path, expected_md5, progress
                )
            else:
                manager.write(f'Skipping download of {zipfile_path}, it is up to date\n')
            addons_to_update_update.append(zipfile_path)
        except DownloadCanceledError:
            manager.write(f'Canceled while downloading {label}\n')
            canceled = True
        except Exception as exc:
            logger.exception('Failed to download addon %s', addon)
            manager.write(f'Failed to download {label}: {exc}\n')
            existing = find_existing_zip(conf.addon_zip_path, zipfile_path, known.get('name', ''))
            if existing:
                manager.write(f'Keeping the existing {existing}\n')
                addons_to_update_update.append(existing)
            else:
                manager.write('Skipping.\n')
        # Record each zip as it lands, so that a job that stops early leaves no stale md5.
        zips = update_zip_manifest(conf.addon_zip_path, catalog, zip_md5s)
        if canceled or utils.check_canceled(task, context, force=False):
            report_installed_addons(gc, zips)
            return False

    progress.finish()
    # Report before extracting: this lists the zips on disk, even if extraction fails.
    report_installed_addons(gc, update_zip_manifest(conf.addon_zip_path, catalog, zip_md5s))

    staging = conf.addon_extracted_path.with_name(f'{conf.addon_extracted_path.name}.new')
    # Left behind only if an earlier job was killed
    shutil.rmtree(staging, ignore_errors=True)
    try:
        extract_addons(conf, manager, addons_to_update_update, staging)
        if utils.check_canceled(task, context):
            return False
        swap_directory(staging, conf.addon_extracted_path)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return True


@app.task(bind=True, acks_late=True, ignore_result=True)
def upgrade_pipelines(
    self: Task,
    urls: List[str] = UPGRADE_JOB_DEFAULT_URLS,
    force: bool = False,
    catalog: Optional[Dict[str, Dict[str, str]]] = None,
):
    """
    Install addons from zip files over HTTP (including Google Drive share links)

    catalog maps addon URLs to their name and expected md5. A zip that is already
    present is downloaded again only when its md5 differs, or when force is set.
    """
    conf = Config()
    manager: JobManager = patch_manager(self.job_manager)
    gc: GirderClient = self.girder_client
    try:
        installed = install_addons(self, conf, manager, gc, urls, force, catalog or {})
    except Exception:
        # The server cleared its pipeline list when it queued this job.
        try:
            publish_pipelines(conf, manager, gc)
        except Exception:
            logger.exception('Could not publish the existing pipelines')
        raise
    publish_pipelines(conf, manager, gc)
    if not installed:
        manager.updateStatus(JobStatus.CANCELED)
