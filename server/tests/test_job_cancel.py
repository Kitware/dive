"""Canceling a job in each state it can be in, on the server and in the worker."""

from pathlib import Path
import socket
import time
from unittest.mock import MagicMock

from girder import events
from girder_jobs.constants import JobStatus as GirderJobStatus
from girder_plugin_worker import event_handlers
from girder_worker.utils import JobManager, JobStatus, StateTransitionException
import pytest
import requests

from dive_server import job_cancel
from dive_tasks import manager as manager_module, utils

ACTIVE = [
    JobStatus.INACTIVE,
    JobStatus.QUEUED,
    JobStatus.RUNNING,
    JobStatus.FETCHING_INPUT,
    JobStatus.CONVERTING_INPUT,
    JobStatus.CONVERTING_OUTPUT,
    JobStatus.PUSHING_OUTPUT,
]


@pytest.fixture
def transitions(monkeypatch):
    name = 'jobs.status.validTransitions'
    worker_plugin = MagicMock()
    # The worker plugin binds its own handler when loaded
    worker_plugin.load.side_effect = lambda info: events.bind(
        name, 'worker', event_handlers.validTransitions
    )
    monkeypatch.setattr(job_cancel, 'getPlugin', lambda _name: worker_plugin)
    job_cancel.allow_cancel_in_every_active_state({})
    yield lambda handler, status: GirderJobStatus.validTransitions({'handler': handler}, status)
    events.unbind(name, 'dive_server')
    events.unbind(name, 'worker')


@pytest.mark.parametrize('handler', ['celery_handler', 'worker_handler'])
def test_every_active_state_can_be_canceled(transitions, handler):
    allowed = transitions(handler, JobStatus.CANCELING)
    assert set(allowed) == set(ACTIVE)


@pytest.mark.parametrize('status', [JobStatus.RUNNING, JobStatus.SUCCESS, JobStatus.CANCELED])
def test_other_transitions_are_the_worker_plugins(transitions, status):
    event = MagicMock(info={'job': {'handler': 'celery_handler'}, 'status': status})
    event_handlers.validTransitions(event)
    expected = event.preventDefault().addResponse.call_args.args[0]
    assert transitions('celery_handler', status) == expected


def test_jobs_of_other_handlers_are_left_alone(transitions):
    assert transitions('local', JobStatus.CANCELING) is None


def _refused_manager(monkeypatch, server_status):
    """A manager whose status updates Girder refuses, with the job in ``server_status``."""
    response = MagicMock(status_code=400)
    response.json.return_value = {'field': 'status', 'message': 'Invalid state transition'}
    monkeypatch.setattr(
        manager_module, '_send', MagicMock(side_effect=requests.HTTPError(response=response))
    )
    manager = MagicMock(url='http://girder/api/v1/job/j1', status=JobStatus.FETCHING_INPUT)
    if isinstance(server_status, Exception):
        manager.refreshStatus.side_effect = server_status
    else:
        manager.refreshStatus.return_value = server_status
    manager.updateStatus = manager_module._update_status.__get__(manager, JobManager)
    return manager


@pytest.mark.parametrize('server_status', [JobStatus.CANCELING, JobStatus.CANCELED])
def test_refused_update_of_a_canceled_job_is_a_cancel(monkeypatch, server_status):
    manager = _refused_manager(monkeypatch, server_status)
    with pytest.raises(utils.CanceledError) as raised:
        manager.updateStatus(JobStatus.RUNNING)
    # girder_worker's signal handlers catch this type
    assert isinstance(raised.value, StateTransitionException)


@pytest.mark.parametrize('server_status', [JobStatus.ERROR, requests.ConnectionError('down')])
def test_other_refused_updates_stay_failures(monkeypatch, server_status):
    manager = _refused_manager(monkeypatch, server_status)
    with pytest.raises(StateTransitionException) as raised:
        manager.updateStatus(JobStatus.RUNNING)
    assert not isinstance(raised.value, utils.CanceledError)


def _image_dataset(images):
    gc = MagicMock(urlBase='http://girder/api/v1/')
    gc.get.side_effect = lambda path: (
        {
            'imageData': [{'id': n, 'url': f'file/{n}', 'filename': n} for n in images],
            'video': None,
            'sourceVideo': None,
        }
        if path.endswith('/media')
        else {
            'id': 'ds1',
            'name': 'ds',
            'createdAt': '2026-09-02 16:37:43.583000+00:00',
            'type': 'image-sequence',
            'fps': 1.0,
            'annotate': True,
            'confidenceFilters': {'default': 0.1},
        }
    )
    return gc


def test_cancel_stops_an_image_download_between_files(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(utils, 'TIMEOUT_CHECK_INTERVAL', 0)
    fetched = []
    monkeypatch.setattr(
        utils.request, 'urlretrieve', lambda url, filename, reporthook: fetched.append(url)
    )
    manager = MagicMock()
    manager.refreshStatus.side_effect = [JobStatus.FETCHING_INPUT, JobStatus.CANCELING]
    with pytest.raises(utils.CanceledError):
        utils.download_source_media(
            _image_dataset(['a.png', 'b.png', 'c.png']),
            'ds1',
            tmp_path,
            check_canceled=utils.download_cancel_check(manager),
        )
    assert len(fetched) == 1
    manager.updateStatus.assert_called_once_with(JobStatus.CANCELED)


def test_cancel_stops_a_download_partway_through_a_file(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(utils, 'TIMEOUT_CHECK_INTERVAL', 0)
    source, dest = tmp_path / 'video.mp4', tmp_path / 'copy.mp4'
    source.write_bytes(b'0' * 1024 * 1024)
    manager = MagicMock()
    manager.refreshStatus.side_effect = [JobStatus.FETCHING_INPUT] * 5 + [JobStatus.CANCELING]
    with pytest.raises(utils.CanceledError):
        utils._download_url(source.as_uri(), dest, utils.download_cancel_check(manager))
    assert dest.stat().st_size < source.stat().st_size


def test_download_checks_are_spaced_out_and_survive_errors(monkeypatch):
    clock = [0.0]
    monkeypatch.setattr(utils.time, 'monotonic', lambda: clock[0])
    manager = MagicMock()
    manager.refreshStatus.side_effect = requests.ConnectionError('down')
    check = utils.download_cancel_check(manager)
    for _ in range(100):
        check()
    manager.refreshStatus.assert_not_called()
    clock[0] += utils.TIMEOUT_CHECK_INTERVAL
    check()
    check()
    manager.refreshStatus.assert_called_once()


def test_status_check_gives_up_on_a_reply_that_never_comes(monkeypatch):
    monkeypatch.setattr(manager_module, 'STATUS_TIMEOUT_SECONDS', (1, 0.2))
    with socket.create_server(('127.0.0.1', 0)) as silent:  # Accepts, never answers
        manager = JobManager(False, f'http://127.0.0.1:{silent.getsockname()[1]}/job/j1')
        manager.refreshStatus = manager_module._refresh_status.__get__(manager, JobManager)
        manager.status = JobStatus.RUNNING
        start = time.monotonic()
        assert manager_module.is_canceling(manager) is False
    assert time.monotonic() - start < 5
    assert manager.status == JobStatus.RUNNING


def test_every_job_manager_checks_status_with_the_timeout(monkeypatch):
    for name in ('_flush', 'updateStatus', 'refreshStatus'):
        monkeypatch.setattr(JobManager, name, getattr(JobManager, name))
    manager_module.patch_job_manager_class()
    manager = JobManager(False, 'http://girder/api/v1/job/j1')
    manager._session = MagicMock()
    manager._session.get.return_value.json.return_value = {'status': JobStatus.CANCELING}
    assert manager.refreshStatus() == JobStatus.CANCELING
    assert manager._session.get.call_args.kwargs['timeout'] == manager_module.STATUS_TIMEOUT_SECONDS
