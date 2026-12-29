from girder.exceptions import RestException, ValidationException
from girder_jobs.constants import JobStatus
import pytest

from dive_server import crud, crud_rpc, worker_capabilities
from dive_utils import constants, models


@pytest.mark.parametrize(
    'stored,expected',
    [(None, 120), ({'maxTrainingHours': 72.0}, 72), ({'maxTrainingHours': None}, None)],
)
def test_maximum_is_five_days_until_an_admin_changes_it(monkeypatch, stored, expected):
    settings = {constants.MAX_TRAINING_HOURS_CONFIG: stored}
    monkeypatch.setattr(worker_capabilities, 'Setting', lambda: settings)
    assert worker_capabilities.get_max_training_hours() == expected


@pytest.mark.parametrize('value', [72, 0.5, None])
def test_valid_maximums(value):
    config = crud.get_validated_model(models.MaxTrainingHoursConfig, maxTrainingHours=value)
    assert config.maxTrainingHours == value


@pytest.mark.parametrize(
    'body',
    [{}, *({'maxTrainingHours': v} for v in (0, -1, 'x', float('nan'), float('inf'), 1e16))],
)
def test_invalid_maximums_are_refused(body):
    with pytest.raises(ValidationException):
        crud.get_validated_model(models.MaxTrainingHoursConfig, **body)


def test_no_maximum_keeps_the_limit_optional():
    assert crud_rpc.resolve_training_time_limit(None, None) is None
    assert crud_rpc.resolve_training_time_limit(2, None) == 7200


def test_maximum_is_applied_when_no_limit_is_requested():
    assert crud_rpc.resolve_training_time_limit(None, 120) == 120 * 3600


def test_requested_limit_up_to_the_maximum_is_kept():
    assert crud_rpc.resolve_training_time_limit(0.0001, 120) == 1
    assert crud_rpc.resolve_training_time_limit(6, 120) == 6 * 3600
    assert crud_rpc.resolve_training_time_limit(120, 120) == 120 * 3600


def test_requested_limit_over_the_maximum_is_refused():
    with pytest.raises(RestException, match='cannot exceed 120 hours'):
        crud_rpc.resolve_training_time_limit(120.5, 120)


@pytest.mark.parametrize('hours', [0, -5, float('nan'), float('inf'), 1e16])
def test_a_limit_that_is_not_a_usable_number_is_refused(hours):
    with pytest.raises(ValidationException):
        crud.get_validated_model(crud_rpc.RunTrainingArgs, folderIds=['x'], timeLimitHours=hours)


@pytest.mark.parametrize(
    'change,message',
    [
        ({'params': {'pipeline': 'detect'}}, 'Only training jobs'),
        ({'params': None}, 'Only training jobs'),
        ({'status': JobStatus.SUCCESS}, 'Only a running training job'),
        ({constants.JOBCONST_STOP_SUPPORTED: False}, 'cannot be stopped early'),
        ({}, None),
    ],
)
def test_which_jobs_can_be_stopped(monkeypatch, change, message):
    updates = []

    class FakeJob:
        def updateJob(self, doc, otherFields=None, notify=True):
            updates.append(otherFields)

    monkeypatch.setattr(crud_rpc, 'Job', FakeJob)
    job = {
        'params': {'pipeline_name': 'fish'},
        'status': JobStatus.RUNNING,
        constants.JOBCONST_STOP_SUPPORTED: True,
        **change,
    }
    if message is None:
        assert crud_rpc.stop_training(job) == {'stopRequested': True}
        assert updates == [{constants.JOBCONST_STOP_TRAINING: True}]
    else:
        with pytest.raises(RestException, match=message):
            crud_rpc.stop_training(job)
        assert updates == []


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
    assert crud_rpc.set_training_stop_supported(job) == {'stopRequested': False}
    # Later calls only read the request
    later = {**job, constants.JOBCONST_STOP_SUPPORTED: True}
    assert crud_rpc.set_training_stop_supported(later) == {'stopRequested': False}
    later[constants.JOBCONST_STOP_TRAINING] = True
    assert crud_rpc.set_training_stop_supported(later) == {'stopRequested': True}
    assert len(sent) == 1
    assert sent[0]['type'] == 'job_status' and sent[0]['user'] is owner
    assert sent[0]['data'][constants.JOBCONST_STOP_SUPPORTED] is True
    assert 'log' not in sent[0]['data']
