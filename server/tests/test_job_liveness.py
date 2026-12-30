import datetime
import inspect
import time
from unittest.mock import MagicMock

from celery.app.trace import task_has_custom
from celery.exceptions import Ignore
from girder_worker.utils import JobStatus
import pytest
import requests

from dive_server import job_liveness as server_liveness
from dive_tasks import job_liveness as worker_liveness
from dive_tasks.manager import CanceledError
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
    assert {
        constants.JOBCONST_REAPED: {
            '$lt': NOW - datetime.timedelta(seconds=server_liveness.REAP_INTERVAL_SECONDS)
        }
    } in query['$or']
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


@pytest.mark.parametrize('start', [True, False])
def test_only_a_start_forgets_a_stop_request_made_to_a_lost_run(start):
    model = MagicMock()
    model.load.return_value = {'status': JobStatus.RUNNING}
    server_liveness.record_heartbeat(model, {'_id': 'j1'}, start=start)
    cleared = set(model.update.call_args.args[1].get('$unset', {}))
    stop_fields = {constants.JOBCONST_STOP_TRAINING, constants.JOBCONST_STOP_SUPPORTED}
    assert cleared == (stop_fields if start else set())


def _task():
    task = MagicMock()
    task.job_manager.url = 'http://girder/api/v1/job/j1'
    task.job_manager.headers = {}
    return task


@pytest.fixture
def heartbeat_state(monkeypatch):
    holder = {'state': None, 'calls': []}

    def fake(manager, session, start, headers=None):
        holder['calls'].append(start)
        holder['headers'] = headers
        if isinstance(holder['state'], Exception):
            raise holder['state']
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


def test_redelivery_of_a_finished_job_is_ignored(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.ERROR, 'attempts': 2}
    run = MagicMock()
    with pytest.raises(Ignore):
        worker_liveness.run_with_liveness(_task(), run)
    run.assert_not_called()


@pytest.mark.parametrize('server_status', [JobStatus.ERROR, JobStatus.CANCELED])
def test_job_finished_by_the_server_reads_as_canceling_while_running(
    heartbeat_state, server_status
):
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}
    task = _task()
    manager = task.job_manager
    original_refresh = manager.refreshStatus
    original_refresh.return_value = server_status
    seen = {}

    def run():
        seen['status'] = manager.refreshStatus()
        seen['cached'] = manager.status

    worker_liveness.run_with_liveness(task, run)
    assert seen == {'status': JobStatus.CANCELING, 'cached': JobStatus.CANCELING}
    assert manager.refreshStatus is original_refresh


def test_running_job_status_is_passed_through(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}
    task = _task()
    manager = task.job_manager

    def refresh():
        manager.status = JobStatus.RUNNING
        return manager.status

    manager.refreshStatus = refresh
    assert worker_liveness.run_with_liveness(task, manager.refreshStatus) == JobStatus.RUNNING


def test_patched_task_class_runs_tasks_through_liveness(monkeypatch):
    from girder_worker.app import app
    from girder_worker.task import Task

    monkeypatch.setattr(Task, '__call__', Task.__call__)
    calls = []
    monkeypatch.setattr(
        worker_liveness, 'run_with_liveness', lambda task, run: (calls.append(task), run())[1]
    )
    worker_liveness.patch_task_class()
    worker_liveness.patch_task_class()

    @app.task(bind=True, name='dive_tasks.tests.liveness_probe')
    def probe(self, value):
        return value * 2

    try:
        assert task_has_custom(probe, '__call__')
        assert probe(21) == 42
        assert calls == [probe]
    finally:
        app.tasks.unregister(probe.name)


def test_user_token_needs_write_access_to_heartbeat():
    resource, model, job = MagicMock(), MagicMock(), {'_id': 'j1'}
    resource.getCurrentUser.return_value = {'_id': 'someone'}
    server_liveness.require_heartbeat_access(resource, model, job)
    assert model.requireAccess.call_args.args[:2] == (job, {'_id': 'someone'})
    resource.ensureTokenScopes.assert_not_called()


def test_job_token_needs_this_jobs_scope_to_heartbeat(monkeypatch):
    resource, model = MagicMock(), MagicMock()
    resource.getCurrentUser.return_value = None
    tokens = MagicMock()
    monkeypatch.setattr(server_liveness, 'Token', lambda: tokens)
    server_liveness.require_heartbeat_access(resource, model, {'_id': 'j1'})
    tokens.requireScope.assert_called_once_with(resource.getCurrentToken(), 'jobs.job_j1')
    model.requireAccess.assert_not_called()


def test_unreachable_heartbeat_endpoint_still_runs_the_task(heartbeat_state):
    heartbeat_state['state'] = worker_liveness.HeartbeatError('could not reach the server')
    assert worker_liveness.run_with_liveness(_task(), lambda: 'done') == 'done'


def test_heartbeat_reports_request_errors_as_failures():
    session = MagicMock()
    session.put.side_effect = requests.ConnectionError()
    manager = MagicMock(url='http://girder/api/v1/job/j1', headers={})
    with pytest.raises(worker_liveness.HeartbeatError) as raised:
        worker_liveness._heartbeat(manager, session, start=False)
    assert not isinstance(raised.value, worker_liveness.HeartbeatRejectedError)


@pytest.mark.parametrize('code', [401, 403])
def test_heartbeat_reports_a_refused_token(code):
    session = MagicMock()
    session.put.return_value = MagicMock(status_code=code, text='Invalid token')
    manager = MagicMock(url='http://girder/api/v1/job/j1', headers={})
    with pytest.raises(worker_liveness.HeartbeatRejectedError, match=str(code)):
        worker_liveness._heartbeat(manager, session, start=False)


def test_task_whose_token_is_refused_is_not_run(heartbeat_state):
    heartbeat_state['state'] = worker_liveness.HeartbeatRejectedError('HTTP 401: expired')
    run = MagicMock()
    with pytest.raises(Ignore):
        worker_liveness.run_with_liveness(_task(), run)
    run.assert_not_called()


def test_heartbeat_carries_the_tasks_user_token(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}
    task = _task()
    task.job_manager.headers = {'Girder-Token': 'job-token'}
    task.request.girder_client_token = 'user-token'
    worker_liveness.run_with_liveness(task, lambda: None)
    assert heartbeat_state['headers'] == {
        'Girder-Token': 'job-token',
        constants.JOB_CLIENT_TOKEN_HEADER: 'user-token',
    }


def test_repeated_heartbeat_failures_are_logged_once(monkeypatch, caplog):
    monkeypatch.setattr(worker_liveness, 'WORKER_HEARTBEAT_SECONDS', 0.01)
    outcomes = iter(
        [{'status': JobStatus.RUNNING, 'attempts': 1}]
        + [worker_liveness.HeartbeatRejectedError('HTTP 401: expired')] * 5
        + [{'status': JobStatus.RUNNING, 'attempts': 1}] * 1000
    )

    def fake(manager, session, start, headers=None):
        outcome = next(outcomes)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(worker_liveness, '_heartbeat', fake)
    with caplog.at_level('WARNING', logger=worker_liveness.__name__):
        worker_liveness.run_with_liveness(_task(), lambda: time.sleep(0.3))
    failures = [r for r in caplog.records if 'failed' in r.getMessage()]
    recoveries = [r for r in caplog.records if 'accepted again' in r.getMessage()]
    assert len(failures) == 1
    assert 'cannot report its result' in failures[0].getMessage()
    assert len(recoveries) == 1


def _token_model():
    return MagicMock()


def test_heartbeat_renews_the_jobs_tokens():
    tokens = _token_model()
    job = {'_id': 'j1', 'userId': 'u1'}
    server_liveness.renew_job_tokens(tokens, job, NOW, 'user-token')
    lease = NOW + datetime.timedelta(days=constants.JOB_TOKEN_LEASE_DAYS)
    due = {'$lt': lease - server_liveness.TOKEN_RENEW_SLACK}
    (job_query, job_update), job_kwargs = tokens.update.call_args_list[0]
    assert job_query == {'scope': 'jobs.job_j1', 'expires': due}
    assert job_update == {'$set': {'expires': lease}}
    assert job_kwargs == {'multi': True}
    (user_query, user_update), user_kwargs = tokens.update.call_args_list[1]
    # Only the job owner's token, so a job token cannot extend someone else's
    assert user_query == {'_id': 'user-token', 'userId': 'u1', 'expires': due}
    assert user_update == {'$set': {'expires': lease}}
    assert user_kwargs == {'multi': False}


@pytest.mark.parametrize('client_token', [None, ''])
def test_without_a_user_token_only_the_job_token_is_renewed(client_token):
    tokens = _token_model()
    server_liveness.renew_job_tokens(tokens, {'_id': 'j1', 'userId': 'u1'}, NOW, client_token)
    assert tokens.update.call_count == 1
    assert tokens.update.call_args.args[0]['scope'] == 'jobs.job_j1'


def test_heartbeat_endpoint_renews_tokens_before_recording(monkeypatch):
    calls = []
    tokens = _token_model()
    monkeypatch.setattr(server_liveness, 'Token', lambda: tokens)
    monkeypatch.setattr(server_liveness, 'Job', MagicMock)
    monkeypatch.setattr(server_liveness, 'require_heartbeat_access', lambda *a: None)
    monkeypatch.setattr(
        server_liveness,
        'renew_job_tokens',
        lambda model, job, now, client: calls.append(('renew', model, job['_id'], client)),
    )
    monkeypatch.setattr(
        server_liveness,
        'record_heartbeat',
        lambda model, job, start: calls.append(('record', start)) or {'status': 2},
    )
    monkeypatch.setattr(
        server_liveness.cherrypy.request,
        'headers',
        {constants.JOB_CLIENT_TOKEN_HEADER: 'user-token'},
        raising=False,
    )
    handler = inspect.unwrap(server_liveness.job_heartbeat)
    handler(MagicMock(), {'_id': 'j1', 'userId': 'u1'}, True)
    assert calls == [('renew', tokens, 'j1', 'user-token'), ('record', True)]


def test_heartbeats_continue_while_the_task_runs(monkeypatch, heartbeat_state):
    monkeypatch.setattr(worker_liveness, 'WORKER_HEARTBEAT_SECONDS', 0.02)
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}

    worker_liveness.run_with_liveness(_task(), lambda: time.sleep(0.2))
    assert heartbeat_state['calls'].count(False) >= 3


def test_job_canceled_while_no_worker_had_it_is_not_run(heartbeat_state):
    """Its worker was lost, and the revoke went with it."""
    heartbeat_state['state'] = {'status': JobStatus.CANCELING, 'attempts': 2}
    task, run = _task(), MagicMock()
    with pytest.raises(Ignore):
        worker_liveness.run_with_liveness(task, run)
    run.assert_not_called()
    task.job_manager.updateStatus.assert_called_once_with(JobStatus.CANCELED)


def test_cancel_escaping_the_task_ends_as_canceled(heartbeat_state):
    heartbeat_state['state'] = {'status': JobStatus.RUNNING, 'attempts': 1}
    task = _task()
    run = MagicMock(side_effect=CanceledError('Job was canceled'))
    assert worker_liveness.run_with_liveness(task, run) is None
    task.job_manager.updateStatus.assert_called_once_with(JobStatus.CANCELED)
