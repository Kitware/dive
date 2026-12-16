from girder.exceptions import RestException
import pytest

from dive_server import crud_rpc, worker_capabilities
from dive_utils import constants


@pytest.mark.parametrize(
    'raw,expected',
    [
        ('', None),
        ('  ', None),
        ('48', 48.0),
        ('1.5', 1.5),
        ('0', None),
        ('-3', None),
        ('x', None),
        ('inf', None),
        ('nan', None),
    ],
)
def test_max_training_hours_from_environment(monkeypatch, raw, expected):
    monkeypatch.setenv(constants.MaxTrainingHoursEnv, raw)
    assert worker_capabilities.get_max_training_hours() == expected


def test_max_training_hours_unset(monkeypatch):
    monkeypatch.delenv(constants.MaxTrainingHoursEnv, raising=False)
    assert worker_capabilities.get_max_training_hours() is None


def test_no_maximum_keeps_the_limit_optional():
    assert crud_rpc.resolve_training_time_limit(None, None) is None
    assert crud_rpc.resolve_training_time_limit(0, None) is None
    assert crud_rpc.resolve_training_time_limit(2, None) == 7200


def test_maximum_is_applied_when_no_limit_is_requested():
    assert crud_rpc.resolve_training_time_limit(None, 24) == 24 * 3600
    assert crud_rpc.resolve_training_time_limit(0, 24) == 24 * 3600


def test_requested_limit_up_to_the_maximum_is_kept():
    assert crud_rpc.resolve_training_time_limit(0.0001, 24) == 1
    assert crud_rpc.resolve_training_time_limit(6, 24) == 6 * 3600
    assert crud_rpc.resolve_training_time_limit(24, 24) == 24 * 3600


def test_requested_limit_over_the_maximum_is_refused():
    with pytest.raises(RestException, match='cannot exceed 24 hours'):
        crud_rpc.resolve_training_time_limit(24.5, 24)


@pytest.mark.parametrize('max_hours', [None, 24])
def test_infinite_requested_limit_is_refused(max_hours):
    with pytest.raises(RestException, match='finite'):
        crud_rpc.resolve_training_time_limit(float('inf'), max_hours)


def test_stop_support_tells_the_job_owner(monkeypatch):
    job = {'_id': 'job1', 'userId': 'user1', 'log': ['x'], 'params': {'pipeline_name': 'fish'}}
    owner = {'_id': 'user1'}
    sent = []

    class FakeJob:
        def updateJob(self, doc, otherFields=None, notify=True):
            return {**doc, **otherFields}

        def filter(self, doc, user):
            return dict(doc)

    class FakeUser:
        def load(self, user_id, force=False):
            return owner

    class FakeNotification:
        def __init__(self, **kwargs):
            self.kwargs = kwargs

        def flush(self):
            sent.append(self.kwargs)

    monkeypatch.setattr(crud_rpc, 'Job', FakeJob)
    monkeypatch.setattr(crud_rpc, 'User', FakeUser)
    monkeypatch.setattr(crud_rpc, 'Notification', FakeNotification)
    assert crud_rpc.set_training_stop_supported(job) == {'stopSupported': True}
    assert len(sent) == 1
    assert sent[0]['type'] == 'job_status' and sent[0]['user'] is owner
    assert sent[0]['data'][constants.JOBCONST_STOP_SUPPORTED] is True
    assert 'log' not in sent[0]['data']
