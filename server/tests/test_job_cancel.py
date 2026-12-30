"""Canceling a job in each state it can be in, on the server and in the worker."""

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
