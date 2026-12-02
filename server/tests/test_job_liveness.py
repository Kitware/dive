import datetime
import time
from unittest.mock import MagicMock

from girder_worker.utils import JobStatus
import pytest
import requests

from dive_server import job_liveness as server_liveness
from dive_tasks import job_liveness as worker_liveness
from dive_utils import constants

NOW = datetime.datetime(2026, 12, 1, 12, 0, tzinfo=datetime.timezone.utc)
STALE = NOW - datetime.timedelta(seconds=server_liveness.STALE_HEARTBEAT_SECONDS + 1)


def _job_model(jobs, claimed=1):
    model = MagicMock()
    model.find.return_value = jobs
    model.update.return_value = MagicMock(modified_count=claimed)
    return model


def test_stale_running_job_is_marked_failed():
    job = {'_id': 'j1', 'status': JobStatus.RUNNING, constants.JOBCONST_HEARTBEAT: STALE}
    model = _job_model([job])
    assert server_liveness.reap_stale_jobs(model, NOW) == ['j1']
    kwargs = model.updateJob.call_args.kwargs
    assert kwargs['status'] == JobStatus.ERROR
    assert 'stopped responding' in kwargs['log']


def test_stale_canceling_job_is_marked_canceled():
    job = {'_id': 'j1', 'status': JobStatus.CANCELING, constants.JOBCONST_HEARTBEAT: STALE}
    model = _job_model([job])
    server_liveness.reap_stale_jobs(model, NOW)
    assert model.updateJob.call_args.kwargs['status'] == JobStatus.CANCELED


def test_query_only_matches_jobs_that_have_sent_heartbeats():
    model = _job_model([])
    server_liveness.reap_stale_jobs(model, NOW)
    query = model.find.call_args.args[0]
    assert query[constants.JOBCONST_HEARTBEAT] == {
        '$lt': NOW - datetime.timedelta(seconds=server_liveness.STALE_HEARTBEAT_SECONDS)
    }
    assert JobStatus.QUEUED not in query['status']['$in']
    assert JobStatus.INACTIVE not in query['status']['$in']


def test_job_claimed_elsewhere_or_refreshed_is_skipped():
    job = {'_id': 'j1', 'status': JobStatus.RUNNING, constants.JOBCONST_HEARTBEAT: STALE}
    model = _job_model([job], claimed=0)
    assert server_liveness.reap_stale_jobs(model, NOW) == []
    model.updateJob.assert_not_called()


def test_one_failing_job_does_not_stop_the_sweep():
    jobs = [
        {'_id': 'bad', 'status': JobStatus.RUNNING, constants.JOBCONST_HEARTBEAT: STALE},
        {'_id': 'ok', 'status': JobStatus.RUNNING, constants.JOBCONST_HEARTBEAT: STALE},
    ]
    model = _job_model(jobs)
    model.updateJob.side_effect = [ValueError('invalid transition'), None]
    assert server_liveness.reap_stale_jobs(model, NOW) == ['ok']


def test_record_heartbeat_counts_starts():
    model = MagicMock()
    model.load.return_value = {'status': JobStatus.RUNNING, constants.JOBCONST_ATTEMPTS: 2}
    state = server_liveness.record_heartbeat(model, {'_id': 'j1'}, start=True)
    update = model.update.call_args.args[1]
    assert update['$inc'] == {constants.JOBCONST_ATTEMPTS: 1}
    assert state == {'status': JobStatus.RUNNING, 'attempts': 2}


def _task():
    task = MagicMock()
    task.job_manager.url = 'http://girder/api/v1/job/j1'
    task.job_manager.headers = {}
    return task


@pytest.fixture
def heartbeat_state(monkeypatch):
    holder = {'state': None, 'calls': []}

    def fake(manager, session, start):
        holder['calls'].append(start)
        return holder['state']

    monkeypatch.setattr(worker_liveness, '_heartbeat', fake)
    return holder


def test_first_delivery_runs_the_task(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}
    assert worker_liveness.run_with_liveness(_task(), lambda: 'done') == 'done'
    assert heartbeat_state['calls'][0] is True


def test_redelivery_past_the_cap_fails_without_running(heartbeat_state):
    heartbeat_state['state'] = {
        'status': JobStatus.RUNNING,
        'attempts': worker_liveness.MAX_TASK_ATTEMPTS + 1,
    }
    run = MagicMock()
    with pytest.raises(RuntimeError, match='not retrying'):
        worker_liveness.run_with_liveness(_task(), run)
    run.assert_not_called()


def test_redelivery_of_a_finished_job_is_skipped(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.ERROR, 'attempts': 2}
    run = MagicMock()
    assert worker_liveness.run_with_liveness(_task(), run) is None
    run.assert_not_called()


def test_unreachable_heartbeat_endpoint_still_runs_the_task(heartbeat_state):
    heartbeat_state['state'] = None
    assert worker_liveness.run_with_liveness(_task(), lambda: 'done') == 'done'


def test_heartbeat_swallows_request_errors():
    session = MagicMock()
    session.put.side_effect = requests.ConnectionError()
    manager = MagicMock(url='http://girder/api/v1/job/j1', headers={})
    assert worker_liveness._heartbeat(manager, session, start=False) is None


def test_heartbeats_continue_while_the_task_runs(monkeypatch, heartbeat_state):
    monkeypatch.setattr(worker_liveness, 'WORKER_HEARTBEAT_SECONDS', 0.02)
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}

    worker_liveness.run_with_liveness(_task(), lambda: time.sleep(0.2))
    assert heartbeat_state['calls'].count(False) >= 3
