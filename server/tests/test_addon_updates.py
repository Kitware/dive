import hashlib
import io
from pathlib import Path
import time
from types import SimpleNamespace
from unittest.mock import MagicMock
import zipfile

import pytest

from dive_tasks import upgrade_pipelines as module
from dive_utils.addons import addon_update_available, parse_addon_catalog

URL = 'https://example.test/item/1/download'
ZIP_NAME = '_item_1_download.zip'


def make_zip(content: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as z:
        z.writestr('configs/pipelines/fish.pipe', content)
    return buffer.getvalue()


def md5(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


OLD, NEW = make_zip('old'), make_zip('new')


@pytest.fixture
def worker(tmp_path: Path, monkeypatch):
    """Runs the job against a temporary addon directory and a fake remote."""
    zips, extracted = tmp_path / 'zips', tmp_path / 'extracted'
    zips.mkdir()
    (extracted / 'configs/pipelines').mkdir(parents=True)
    base = tmp_path / 'viame'
    base.mkdir()
    (base / 'base.pipe').write_text('base')
    conf = SimpleNamespace(
        addon_zip_path=zips,
        addon_extracted_path=extracted,
        viame_pipeline_path=base,
        pipeline_subdir='configs/pipelines',
        get_extracted_pipeline_path=lambda **_: extracted / 'configs/pipelines',
    )
    state = SimpleNamespace(
        live=extracted / 'configs/pipelines',
        zips=zips,
        remote=NEW,
        downloads=0,
        log='',
        canceled=False,
        hangs=False,
    )

    def reported():
        """The installed addons the server was last told about."""
        calls = [c for c in state.gc.put.call_args_list if 'installed_addons' in c.args[0]]
        return calls[-1].kwargs['json'] if calls else None

    def download_http_zip(_url, output, progress):
        state.downloads += 1
        output.write(state.remote)
        progress(len(state.remote), len(state.remote))
        while state.hangs:
            time.sleep(0.01)

    def run(catalog_md5=None, url=URL, **kwargs):
        gc, manager = MagicMock(), MagicMock()
        state.gc, state.downloads, state.manager = gc, 0, manager
        monkeypatch.setattr(module, 'patch_manager', lambda _: manager)
        catalog = {url: {'name': 'FISH', 'md5': catalog_md5}} if catalog_md5 else None
        module.upgrade_pipelines.run.__func__(
            SimpleNamespace(job_manager=None, girder_client=gc), [url], catalog=catalog, **kwargs
        )
        state.log = ''.join(call.args[0] for call in manager.write.call_args_list)
        pipe = extracted / 'configs/pipelines/fish.pipe'
        state.enabled = pipe.read_text() if pipe.exists() else None
        return reported()

    monkeypatch.setattr(module, 'Config', lambda: conf)
    monkeypatch.setattr(
        module.utils, 'check_canceled', lambda *_, **__: state.canceled and state.downloads > 0
    )
    monkeypatch.setattr(
        module, 'discover_configs', lambda path: sorted(p.name for p in path.glob('*.pipe'))
    )
    monkeypatch.setattr(module, 'download_http_zip', download_http_zip)
    state.run = run
    state.reported = reported
    state.published = lambda: [
        c.kwargs['json'] for c in state.gc.put.call_args_list if 'static_pipeline' in c.args[0]
    ][-1]
    return state


def test_matching_zip_is_not_downloaded(worker):
    (worker.zips / ZIP_NAME).write_bytes(NEW)
    report = worker.run(md5(NEW))
    assert worker.downloads == 0
    assert worker.enabled == 'new'
    assert report == {
        'downloaded': [ZIP_NAME],
        'zips': [{'file': ZIP_NAME, 'name': 'FISH', 'md5': md5(NEW)}],
    }


def test_outdated_zip_is_replaced_without_force(worker):
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    report = worker.run(md5(NEW))
    assert worker.downloads == 1
    assert worker.enabled == 'new'
    assert report['zips'][0]['md5'] == md5(NEW)
    assert 'Downloading FISH from ' + URL in worker.log


@pytest.mark.parametrize('remote', [b'truncated', make_zip('unexpected')])
def test_bad_download_keeps_the_existing_zip(worker, remote):
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    worker.remote = remote
    report = worker.run(md5(NEW))
    assert 'checksum mismatch' in worker.log
    assert worker.enabled == 'old'
    assert report['zips'][0]['md5'] == md5(OLD)
    assert not list(worker.zips.glob('*.part'))


def test_bad_first_download_is_skipped(worker):
    worker.remote = b'truncated'
    assert worker.run(md5(NEW))['downloaded'] == []
    assert worker.enabled is None


def test_without_a_catalog_an_existing_zip_is_reused_unless_forced(worker):
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    worker.run()
    assert (worker.downloads, worker.enabled) == (0, 'old')
    worker.run(force=True)
    assert (worker.downloads, worker.enabled) == (1, 'new')


def test_names_survive_a_url_leaving_the_catalog(worker):
    worker.run(md5(NEW))
    assert worker.run()['zips'][0]['name'] == 'FISH'


def test_failed_update_at_a_new_url_keeps_the_old_release(worker):
    worker.remote = OLD
    worker.run(md5(OLD))
    worker.remote = b'truncated'
    report = worker.run(md5(NEW), url='https://example.test/item/2/download')
    assert worker.enabled == 'old'
    assert f'Keeping the existing {worker.zips / ZIP_NAME}' in worker.log
    assert report['downloaded'] == [ZIP_NAME]


def test_canceled_job_still_records_what_it_downloaded(worker):
    worker.remote = OLD
    worker.run(md5(OLD))
    worker.remote, worker.canceled = NEW, True
    report = worker.run(md5(NEW))
    assert report and report['zips'][0]['md5'] == md5(NEW)
    # A later job does not have to select the addon for its hash to be right
    worker.canceled, worker.remote = False, OLD
    report = worker.run(md5(OLD), url='https://example.test/item/2/download')
    assert {z['file']: z['md5'] for z in report['zips']}[ZIP_NAME] == md5(NEW)


def test_failed_extraction_still_records_what_was_downloaded(worker, monkeypatch):
    worker.remote = OLD
    worker.run(md5(OLD))
    worker.remote = NEW
    monkeypatch.setattr(module.zipfile.ZipFile, 'extractall', MagicMock(side_effect=OSError))
    with pytest.raises(OSError):
        worker.run(md5(NEW))
    assert worker.published() == ['base.pipe', 'fish.pipe']
    report = worker.reported()
    assert report and report['zips'][0]['md5'] == md5(NEW)


def test_job_progress_names_the_addon(worker):
    worker.run(md5(NEW))
    messages = [c.kwargs['message'] for c in worker.manager.updateProgress.call_args_list]
    assert messages == [
        'Addon 1 of 1: FISH, checking',
        'Addon 1 of 1: FISH, 0 / 0 MB (100%)',
        'Extracting addons',
    ]


def test_progress_is_shared_between_addons_and_logged_in_steps():
    manager = MagicMock()
    progress = module.AddonProgress(manager, 4, lambda: False)
    progress.start(2, 'FISH')
    for done in (0, 19, 20, 29, 100, 200):
        progress.report(done << 20, 200 << 20)
    updates = [c.kwargs for c in manager.updateProgress.call_args_list]
    assert [u['current'] for u in updates] == [50, 50, 52.4, 52.5, 53.6, 62.5, 75]
    assert updates[-1]['message'] == 'Addon 3 of 4: FISH, 200 / 200 MB (100%)'
    assert [c.args[0] for c in manager.write.call_args_list] == [
        'FISH: 20 / 200 MB (10%)\n',
        'FISH: 100 / 200 MB (50%)\n',
        'FISH: 200 / 200 MB (100%)\n',
    ]


def test_progress_without_a_known_size():
    manager = MagicMock()
    progress = module.AddonProgress(manager, 1, lambda: False)
    progress.start(0, 'FISH')
    for done in (99, 100, 150):
        progress.report(done << 20, None)
    assert manager.updateProgress.call_args.kwargs['message'] == 'Addon 1 of 1: FISH, 150 MB'
    assert [c.args[0] for c in manager.write.call_args_list] == ['FISH: 100 MB\n']


def test_cancel_stops_a_hung_download_and_keeps_the_pipelines(worker, monkeypatch):
    monkeypatch.setattr(module, 'DOWNLOAD_POLL_SECONDS', 0.01)
    worker.remote = OLD
    worker.run(md5(OLD))
    worker.remote, worker.canceled, worker.hangs = NEW, True, True
    report = worker.run(md5(NEW))
    worker.hangs = False
    assert 'Canceled while downloading FISH' in worker.log
    assert 'Failed to download' not in worker.log
    worker.manager.updateStatus.assert_called_once_with(module.JobStatus.CANCELED)
    assert worker.enabled == 'old'
    assert worker.published() == ['base.pipe', 'fish.pipe']
    assert report['zips'][0]['md5'] == md5(OLD)
    assert not list(worker.zips.glob('*.part'))


def test_stalled_download_fails_and_keeps_the_existing_zip(worker, monkeypatch):
    monkeypatch.setattr(module, 'DOWNLOAD_POLL_SECONDS', 0.01)
    monkeypatch.setattr(module, 'DOWNLOAD_STALL_SECONDS', 0.1)
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    worker.hangs = True
    worker.run(md5(NEW))
    worker.hangs = False
    assert 'no data received' in worker.log
    assert worker.enabled == 'old'


def test_damaged_zip_leaves_the_pipelines_alone(worker):
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    worker.run()
    damaged = bytearray(OLD)
    damaged[OLD.index(b'old')] ^= 0xFF
    (worker.zips / ZIP_NAME).write_bytes(damaged)
    with pytest.raises(zipfile.BadZipFile):
        worker.run()
    assert (worker.live / 'fish.pipe').read_text() == 'old'
    assert worker.published() == ['base.pipe', 'fish.pipe']
    assert [p.name for p in worker.live.parents[1].parent.glob('extracted*')] == ['extracted']


def test_cancel_during_extraction_leaves_the_pipelines_alone(worker, monkeypatch):
    (worker.zips / ZIP_NAME).write_bytes(OLD)
    worker.run()
    (worker.zips / ZIP_NAME).write_bytes(NEW)
    checks = []

    def canceled(*_, force=True):
        checks.append(force)
        return force and checks.count(True) == 2

    monkeypatch.setattr(module.utils, 'check_canceled', canceled)
    worker.run()
    worker.manager.updateStatus.assert_called_once_with(module.JobStatus.CANCELED)
    assert worker.enabled == 'old'
    assert worker.published() == ['base.pipe', 'fish.pipe']


def test_update_detection():
    catalog = parse_addon_catalog(
        'FISH, https://example.test/fish.zip, "Fish, model", ABC, ALL-PLATFORMS, ONNX, f.pt\n'
        'VIAME, https://example.test/v.zip, VIAME only, def, ALL-EXCEPT-DIVE, ONNX, v.pt\n'
    )
    assert [(a.name, a.description, a.md5) for a in catalog] == [('FISH', 'Fish, model', 'abc')]
    fish = catalog[0]

    def outdated(file, digest):
        zips = [{'file': file, 'name': 'FISH', 'md5': digest}]
        return addon_update_available(fish, 'a.zip', {'downloaded': [file], 'zips': zips})

    assert not outdated('a.zip', 'abc')
    assert outdated('a.zip', 'older')
    # The release moved to a new URL
    assert outdated('b.zip', 'older')
    # Recorded before hashes were kept
    assert not addon_update_available(fish, 'a.zip', {'downloaded': ['a.zip']})
    assert not addon_update_available(fish, 'a.zip', {'downloaded': []})
