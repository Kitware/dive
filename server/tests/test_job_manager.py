from unittest.mock import MagicMock

from girder_worker.utils import JobManager, StateTransitionException
import pytest
import requests

from dive_tasks import manager as manager_module
from dive_tasks.manager import patch_manager


def _response(status, body=None):
    response = requests.Response()
    response.status_code = status
    response._content = (body or '{}').encode()
    return response


def _manager(responses):
    jm = JobManager.__new__(JobManager)
    jm.url = 'http://girder/api/v1/job/1'
    jm.method = 'PUT'
    jm.headers = {}
    jm.status = None
    jm._buf = b''
    jm._progressTotal = None
    jm._progressCurrent = None
    jm._progressMessage = None
    jm._session = MagicMock()
    jm._session.request.side_effect = responses
    return patch_manager(jm)


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(manager_module.time, 'sleep', lambda _s: None)


def test_flush_retries_transient_gateway_errors():
    jm = _manager([_response(502), requests.ConnectionError(), _response(200)])
    jm._buf = b'line\n'
    jm._flush()
    assert jm._session.request.call_count == 3
    assert jm._buf == b''


def test_flush_never_raises_and_keeps_the_log_when_girder_is_down():
    jm = _manager(requests.ConnectionError())
    jm._buf = b'line\n'
    jm._flush()
    assert jm._buf == b'line\n'


def test_flush_truncates_an_oversized_chunk_instead_of_the_whole_log():
    jm = _manager([_response(413), _response(200)])
    jm._buf = b'x' * (manager_module.OVERSIZE_CHUNK_TAIL_BYTES * 2)
    jm._flush()
    retry = jm._session.request.call_args_list[1].kwargs['data']
    assert 'overwrite' not in retry
    assert retry['log'].startswith(b'\n[log chunk truncated]\n')
    assert jm._buf == b''


def test_update_status_retries_until_girder_answers():
    jm = _manager([requests.ConnectionError(), _response(503), _response(200)])
    jm.updateStatus(4)
    assert jm.status == 4


def test_update_status_keeps_state_transition_errors():
    body = '{"field": "status", "message": "Invalid state transition"}'
    jm = _manager([_response(400, body)])
    with pytest.raises(StateTransitionException):
        jm.updateStatus(3)
    assert jm.status is None
