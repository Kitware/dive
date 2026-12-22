from types import SimpleNamespace

from girder.exceptions import AccessException
import pytest
import requests

from dive_server import views_rpc
from dive_tasks import run_training
from dive_tasks.run_training import TrainingStopRelay
from dive_utils import constants

API = 'http://girder/api/v1'


class FakeClient:
    def __init__(self, stop_requested=False):
        self.stop_requested = stop_requested

    def get(self, path):
        assert path == 'dive_rpc/train/job1/stop'
        return {'stopRequested': self.stop_requested}


@pytest.fixture
def puts(monkeypatch):
    """Requests to report stop support, answered with ``puts.status``."""
    sent = SimpleNamespace(calls=[], status=200)

    def put(url, headers, timeout):
        sent.calls.append((url, headers))
        response = requests.Response()
        response.status_code = sent.status
        return response

    monkeypatch.setattr(run_training.requests, 'put', put)
    return sent


def make_relay(tmp_path, client):
    manager = SimpleNamespace(url=f'{API}/job/job1', headers={'Girder-Token': 'job-token'})
    return TrainingStopRelay(client, tmp_path, manager)


def test_nothing_happens_until_the_trainer_reports_support(tmp_path, puts):
    relay = make_relay(tmp_path, FakeClient(stop_requested=True))
    assert relay.poll() is None
    assert puts.calls == []
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_support_is_reported_once_with_the_job_token(tmp_path, puts):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    relay = make_relay(tmp_path, FakeClient())
    relay.poll()
    relay.poll()
    assert puts.calls == [
        (f'{API}/dive_rpc/train/job1/stop_supported', {'Girder-Token': 'job-token'})
    ]
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_a_refused_report_is_raised_and_sent_again(tmp_path, puts):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    relay = make_relay(tmp_path, FakeClient())
    puts.status = 503
    with pytest.raises(requests.HTTPError):
        relay.poll()
    puts.status = 200
    relay.poll()
    assert len(puts.calls) == 2


def test_stop_request_writes_the_stop_file(tmp_path, puts):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    relay = make_relay(tmp_path, FakeClient(stop_requested=True))
    assert 'Stop requested' in relay.poll()
    assert (tmp_path / constants.TrainingStopFileName).exists()
    assert relay.poll() is None


@pytest.mark.parametrize(
    'scope,allowed',
    [('jobs.job_job1', True), ('jobs.job_other', False), ('core.user_auth', False)],
)
def test_only_the_jobs_own_token_can_report_support(monkeypatch, scope, allowed):
    class FakeToken:
        def requireScope(self, token, required):
            if required not in token['scope']:
                raise AccessException('Invalid token scope')

    reported = []
    monkeypatch.setattr(views_rpc, 'Token', FakeToken)
    monkeypatch.setattr(views_rpc.crud_rpc, 'set_training_stop_supported', reported.append)
    resource = SimpleNamespace(getCurrentToken=lambda: {'scope': [scope]})
    handler = views_rpc.RpcResource.set_stop_supported
    while hasattr(handler, '__wrapped__'):
        handler = handler.__wrapped__
    if allowed:
        handler(resource, {'_id': 'job1'})
        assert reported == [{'_id': 'job1'}]
    else:
        with pytest.raises(AccessException):
            handler(resource, {'_id': 'job1'})
        assert reported == []
