import json
from types import SimpleNamespace

from girder.exceptions import AccessException
import pytest
import requests

from dive_server import views_rpc
from dive_tasks import run_training
from dive_tasks.run_training import TrainingStopRelay
from dive_utils import constants

API = 'http://girder/api/v1'


@pytest.fixture
def server(monkeypatch):
    """The two endpoints the relay calls, answering with ``server.status``."""
    fake = SimpleNamespace(reports=[], status=200, stop_requested=False)

    def respond(body):
        response = requests.Response()
        response.status_code = fake.status
        response._content = json.dumps(body).encode()
        return response

    def put(url, headers, timeout):
        fake.reports.append((url, headers))
        return respond({})

    def get(url, headers, timeout):
        assert url == f'{API}/dive_rpc/train/job1/stop'
        assert headers == {'Girder-Token': 'user-token'}
        return respond({'stopRequested': fake.stop_requested})

    monkeypatch.setattr(run_training.requests, 'put', put)
    monkeypatch.setattr(run_training.requests, 'get', get)
    return fake


def make_relay(tmp_path):
    manager = SimpleNamespace(url=f'{API}/job/job1', headers={'Girder-Token': 'job-token'})
    return TrainingStopRelay(SimpleNamespace(token='user-token'), tmp_path, manager)


def test_nothing_happens_until_the_trainer_reports_support(tmp_path, server):
    server.stop_requested = True
    relay = make_relay(tmp_path)
    assert relay.poll() is None
    assert server.reports == []
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_support_is_reported_once_with_the_job_token(tmp_path, server):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    relay = make_relay(tmp_path)
    relay.poll()
    relay.poll()
    assert server.reports == [
        (f'{API}/dive_rpc/train/job1/stop_supported', {'Girder-Token': 'job-token'})
    ]
    assert not (tmp_path / constants.TrainingStopFileName).exists()


def test_a_refused_report_is_raised_and_sent_again(tmp_path, server):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    relay = make_relay(tmp_path)
    server.status = 503
    with pytest.raises(requests.HTTPError):
        relay.poll()
    server.status = 200
    relay.poll()
    assert len(server.reports) == 2


def test_stop_request_writes_the_stop_file(tmp_path, server):
    (tmp_path / constants.TrainingStopSupportedFileName).touch()
    server.stop_requested = True
    relay = make_relay(tmp_path)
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
