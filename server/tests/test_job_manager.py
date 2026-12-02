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


def test_gateway_outage_keeps_the_unsent_log():
    jm = _manager(lambda *_a, **_k: _response(503))
    jm._buf = b'line'
    jm._flush()
    assert jm._buf == b'line'


def test_flush_sends_a_large_buffer_in_small_line_aligned_pieces():
    jm = _manager(lambda *_a, **_k: _response(200))
    line = ('é' * 499 + '\n').encode()
    jm._buf = line * 100
    jm._flush()
    sent = [c.kwargs['data']['log'] for c in jm._session.request.call_args_list]
    assert len(sent) > 1
    assert all(len(piece) <= manager_module.MAX_LOG_CHUNK_BYTES for piece in sent)
    assert all(piece.endswith(b'\n') for piece in sent)
    assert b''.join(sent) == line * 100
    assert jm._buf == b''


def test_flush_splits_a_newline_free_buffer_on_character_boundaries():
    jm = _manager(lambda *_a, **_k: _response(200))
    jm._buf = ('é' * manager_module.MAX_LOG_CHUNK_BYTES).encode()
    jm._flush()
    for call in jm._session.request.call_args_list:
        call.kwargs['data']['log'].decode('utf-8')


def test_flush_keeps_unsent_pieces_when_girder_goes_down_midway():
    jm = _manager([_response(200)] + [requests.ConnectionError()] * 20)
    jm._buf = b'x\n' * manager_module.MAX_LOG_CHUNK_BYTES
    jm._flush()
    assert 0 < len(jm._buf) < 2 * manager_module.MAX_LOG_CHUNK_BYTES


def test_flush_drops_a_rejected_update_without_overwriting_the_log():
    jm = _manager([_response(500)])
    jm._buf = b'line\n'
    jm._flush()
    assert jm._session.request.call_count == 1
    assert 'overwrite' not in jm._session.request.call_args.kwargs['data']
    assert jm._buf == b''


def test_requests_carry_a_timeout():
    jm = _manager([_response(200)])
    jm._buf = b'line\n'
    jm._flush()
    assert jm._session.request.call_args.kwargs['timeout']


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
