import copy
import time
from unittest.mock import MagicMock, patch

import pytest
import requests

from dive_server import container_updates as updates, image_registry, worker_capabilities

RUNNING = [{'id': 'j1', 'title': 'Train', 'type': 'training'}]
MESSAGE = updates.PENDING_MESSAGE


def _matches(value, expected):
    if isinstance(expected, dict) and '$lt' in expected:
        return value < expected['$lt']
    return value == expected


class FakeSettings:
    """The setting document of the update state, with the Mongo operations the module uses."""

    def __init__(self):
        self.doc = None
        self.collection = self

    def findOne(self, _query):
        return copy.deepcopy(self.doc)

    def find_one_and_update(self, query, update):
        before = copy.deepcopy(self.doc)
        return before if self.update_one(query, update).matched_count else None

    def update_one(self, query, update, upsert=False):
        if self.doc is None and upsert:
            self.doc = dict(update['$setOnInsert'])
        value = (self.doc or {}).get('value', {})
        conditions = {k[len('value.') :]: v for k, v in query.items() if k.startswith('value.')}
        if not all(_matches(value.get(k), v) for k, v in conditions.items()):
            return MagicMock(matched_count=0)
        for key, new in update.get('$set', {}).items():
            if key == 'value':
                self.doc = {'value': dict(new)}
            else:
                self.doc['value'][key[len('value.') :]] = new
        return MagicMock(matched_count=1)


class Server:
    """Watchtower and the workers around the module under test."""

    def __init__(self):
        self.settings = FakeSettings()
        self.jobs = []
        self.history = []
        self.checks = []
        self.calls = []
        self.update_error = None
        # Queues each worker takes jobs from
        self.queues = {
            'celery@cpu.example': ['celery'],
            'celery@gpu': ['pipelines'],
            'celery@other': ['unrelated'],
        }
        self.control = MagicMock()
        inspect = self.control.inspect.return_value
        inspect.active_queues.side_effect = lambda: {
            worker: [{'name': name} for name in names] for worker, names in self.queues.items()
        }
        inspect.active.return_value = {}
        self.control.cancel_consumer.side_effect = lambda queue, destination: self.queues[
            destination[0]
        ].remove(queue)
        self.control.add_consumer.side_effect = lambda queue, destination: self.queues[
            destination[0]
        ].append(queue)

    def watchtower(self, method, path, timeout=None, **params):
        self.calls.append(path)
        if path == '/v1/update':
            if self.update_error:
                raise self.update_error
            return None
        if path == '/v1/check':
            return {'containers': self.checks}
        return {'entries': self.history}

    def has_consumers(self):
        return any(updates.SHARED_QUEUES & set(names) for names in self.queues.values())

    @property
    def phase(self):
        return updates.read_state()['phase']

    @property
    def result(self):
        return updates.read_state()['lastResult']


@pytest.fixture
def server():
    fake = Server()
    with (
        patch.object(updates, 'Setting', lambda: fake.settings),
        patch.object(updates, 'app', MagicMock(control=fake.control)),
        patch.object(updates, '_watchtower', fake.watchtower),
        patch.object(updates, 'running_jobs', lambda: fake.jobs),
        patch.object(updates, '_queues_have_consumers', fake.has_consumers),
    ):
        yield fake


def _request(force=False):
    updates.request_update({'login': 'admin'}, force)


def _scan(**fields):
    return {'timestamp': '2026-12-29T00:00:00Z', 'scanned': 3, **fields}


def _finish_with(server, **fields):
    _request(force=True)
    updates.tick()
    server.history = [_scan(**fields)]
    updates.tick()
    return server.result


def test_update_waits_for_running_jobs_and_holds_queued_ones(server):
    server.jobs = RUNNING
    _request()
    updates.tick()
    updates.tick()
    assert server.phase == updates.WAITING
    assert '/v1/update' not in server.calls
    # DIVE's workers take no more jobs; queues that are not DIVE's are left alone
    assert server.queues == {
        'celery@cpu.example': [],
        'celery@gpu': [],
        'celery@other': ['unrelated'],
    }

    server.jobs = []
    updates.tick()
    assert server.phase == updates.UPDATING
    assert server.calls.count('/v1/update') == 1

    server.history = [_scan(updated=1, containers=[{'name': 'girder', 'state': 'Updated'}])]
    updates.tick()
    assert server.phase == updates.IDLE
    assert server.result['status'] == updates.UPDATED
    assert server.result['updated'] == ['girder']
    assert server.queues['celery@cpu.example'] == ['celery']
    assert server.queues['celery@gpu'] == ['pipelines']


def test_a_job_taken_just_before_the_pause_is_waited_for(server):
    _request()
    updates.tick()
    # Nothing shows as running, but workers were still taking jobs a moment ago
    assert server.phase == updates.WAITING
    server.control.inspect.return_value.active.return_value = {'celery@gpu': [{'id': 't1'}]}
    updates.tick()
    assert server.phase == updates.WAITING
    server.control.inspect.return_value.active.return_value = {'celery@gpu': []}
    updates.tick()
    assert server.phase == updates.UPDATING


def test_a_worker_too_busy_to_answer_the_pause_is_waited_for(server):
    active_queues = server.control.inspect.return_value.active_queues
    answer = active_queues.side_effect
    active_queues.side_effect = None
    active_queues.return_value = None
    _request()
    updates.tick()
    updates.tick()
    assert server.phase == updates.WAITING
    active_queues.side_effect = answer
    updates.tick()
    updates.tick()
    assert server.phase == updates.UPDATING


def test_a_worker_that_reconnects_while_waiting_is_paused_again(server):
    server.jobs = RUNNING
    _request()
    updates.tick()
    server.queues['celery@gpu'] = ['pipelines']
    updates.tick()
    assert server.queues['celery@gpu'] == []


def test_a_replaced_worker_takes_no_jobs_until_the_update_ends(server):
    _request(force=True)
    updates.tick()
    del server.queues['celery@gpu']
    server.queues['celery@new-gpu'] = ['pipelines']
    updates.tick()
    assert server.queues['celery@new-gpu'] == []
    # The old worker is gone by the time the queues are taken up again
    server.queues['celery@gpu'] = []
    server.history = [_scan()]
    updates.tick()
    assert server.phase == updates.IDLE
    assert server.queues['celery@new-gpu'] == ['pipelines']


def test_waiting_update_can_be_forced(server):
    server.jobs = RUNNING
    _request()
    updates.tick()
    _request(force=True)
    updates.tick()
    assert server.phase == updates.UPDATING


def test_cancel_resumes_workers_and_keeps_the_last_result(server):
    assert _finish_with(server)['status'] == updates.CURRENT
    earlier = server.result
    server.jobs = RUNNING
    _request()
    updates.tick()
    updates.cancel_update()
    assert server.phase == updates.IDLE
    assert server.result == earlier
    assert server.queues['celery@gpu'] == ['pipelines']


@pytest.mark.parametrize('moment', ['before the pause is sent', 'after it was sent'])
def test_cancel_during_the_pause_leaves_no_worker_paused(server, moment):
    cancel_consumer = server.control.cancel_consumer.side_effect
    stale = {}

    def cancel_meanwhile(queue, destination):
        if moment == 'after it was sent':
            cancel_consumer(queue, destination)
        if updates.is_pending():
            # The cancel request read the state before the paused workers were in it
            with patch.object(updates, 'read_state', lambda: stale):
                updates.cancel_update()
        if moment == 'before the pause is sent':
            cancel_consumer(queue, destination)

    server.control.cancel_consumer.side_effect = cancel_meanwhile
    server.jobs = RUNNING
    _request()
    stale.update(updates.read_state())
    updates.tick()
    assert server.phase == updates.IDLE
    assert set(server.queues['celery@cpu.example']) == {'celery'}
    assert set(server.queues['celery@gpu']) == {'pipelines'}


def test_only_the_process_with_the_lease_acts(server):
    _request(force=True)
    server.settings.doc['value']['leaseUntil'] = time.time() + 60
    updates.tick()
    assert server.phase == updates.WAITING


def test_unavailable_watchtower_queues_nothing(server):
    with patch.object(updates, '_watchtower', side_effect=updates.WatchtowerError('down')):
        with pytest.raises(updates.WatchtowerError):
            _request()
    assert server.phase == updates.IDLE


def test_busy_watchtower_is_tried_again(server):
    server.update_error = updates.WatchtowerBusyError('busy')
    _request(force=True)
    updates.tick()
    assert server.phase == updates.WAITING
    server.update_error = None
    updates.tick()
    assert server.phase == updates.UPDATING


def test_refused_update_is_reported_and_lets_jobs_run(server):
    server.update_error = updates.WatchtowerError('no disk space')
    _request(force=True)
    updates.tick()
    assert server.phase == updates.IDLE
    assert server.result['errors'] == ['no disk space']
    assert server.queues['celery@gpu'] == ['pipelines']


def test_update_that_may_have_started_is_followed(server):
    server.update_error = updates.WatchtowerNoAnswerError('no answer')
    _request(force=True)
    updates.tick()
    assert server.phase == updates.UPDATING
    assert server.queues['celery@gpu'] == []
    server.history = [_scan()]
    updates.tick()
    assert server.result['status'] == updates.CURRENT


@pytest.mark.parametrize(
    'error, expected',
    [
        (requests.ReadTimeout, updates.WatchtowerNoAnswerError),
        (requests.ConnectTimeout, updates.WatchtowerError),
    ],
)
def test_only_a_request_that_was_sent_may_have_started_an_update(error, expected):
    with patch.object(updates.requests, 'request', side_effect=error):
        with pytest.raises(updates.WatchtowerError) as raised:
            updates._watchtower('POST', '/v1/update')
    assert raised.type is expected


def test_failed_and_skipped_containers_are_named(server):
    server.checks = [
        {'name': 'gpu', 'error': 'rate limited'},
        {'name': 'cpu', 'update_available': True},
        {'name': 'local'},
    ]
    result = _finish_with(
        server,
        skipped=2,
        containers=[
            {'name': 'girder', 'state': 'Updated'},
            {'name': 'web', 'state': 'Failed', 'error': 'cannot stop'},
        ],
    )
    assert result['status'] == updates.FAILED
    assert result['updated'] == ['girder']
    assert result['errors'][:2] == ['web: cannot stop', 'gpu: rate limited']
    assert result['errors'][2].startswith('cpu: ')
    assert len(result['errors']) == 3


def test_images_that_cannot_be_pulled_are_not_taken_for_missing_labels(server):
    server.checks = [{'name': 'girder', 'error': 'no connection'}]
    result = _finish_with(server, scanned=0, skipped=1)
    assert result['errors'] == ['girder: no connection']


@pytest.mark.parametrize('fields', [{'scan_failed': True}, {'scanned': 0}, {'skipped': 1}])
def test_incomplete_scan_is_not_reported_as_up_to_date(server, fields):
    assert _finish_with(server, **fields)['status'] == updates.FAILED


@pytest.mark.parametrize(
    'triggered, age',
    [(False, updates.TRIGGER_TIMEOUT + 1), (True, updates.UPDATE_TIMEOUT + 1)],
)
def test_update_that_never_reports_back_ends(server, triggered, age):
    _request(force=True)
    updates.tick()
    server.settings.doc['value'].update(triggered=triggered, startedAt=time.time() - age)
    updates.tick()
    assert server.phase == updates.IDLE
    assert server.result['status'] == updates.FAILED


def test_pending_update_disables_jobs_without_changing_the_setting(server):
    stored = MagicMock()
    stored.return_value.get.return_value = {'disabled': False, 'message': 'mine'}
    with patch.object(worker_capabilities, 'Setting', stored):
        assert not worker_capabilities.get_jobs_disabled_config()['disabled']
        _request()
        assert worker_capabilities.get_jobs_disabled_config() == {
            'disabled': True,
            'message': MESSAGE,
        }
        updates.cancel_update()
        assert worker_capabilities.get_jobs_disabled_config()['message'] == 'mine'
    stored.return_value.set.assert_not_called()


@pytest.mark.parametrize(
    'status, text', [(401, 'WATCHTOWER_API_TOKEN'), (404, 'ENDPOINTS'), (500, 'broken')]
)
def test_watchtower_errors_explain_themselves(status, text):
    response = MagicMock(status_code=status, ok=False)
    response.json.return_value = {'detail': 'broken'}
    with patch.object(updates.requests, 'request', return_value=response):
        with pytest.raises(updates.WatchtowerError, match=text):
            updates._watchtower('GET', '/v1/history')


def test_versions_group_replicas_and_skip_other_containers():
    def container(name, image, image_id, digest='sha256:d'):
        return {'name': name, 'image': image, 'image_id': image_id, 'digest': digest}

    containers = [
        container('gpu', 'kitware/viame-worker:gpu', 'g'),
        container('cpu', 'kitware/viame-worker:cpu', 'c', digest=''),
        container('girder-1', 'kitware/viame-web:latest', 'w'),
        container('girder-2', 'kitware/viame-web:latest', 'w'),
        container('proxy', 'traefik:v3', 't'),
    ]
    with (
        patch.object(updates, '_watchtower', return_value={'containers': containers}),
        patch.object(image_registry, 'get_build_date', return_value='2026-12-01T00:00:00Z'),
    ):
        rows = updates.list_versions()
    assert [row['service'] for row in rows] == ['Girder', 'CPU worker', 'GPU worker']
    assert rows[0]['containers'] == ['girder-1', 'girder-2']
    assert rows[0]['built'] == '2026-12-01T00:00:00Z'
    assert (rows[1]['hash'], rows[1]['local'], rows[1]['built']) == ('c', True, None)


def test_newer_images_are_looked_up_again_after_an_update(server):
    updates._cache.clear()
    server.checks = [
        {'name': 'girder', 'update_available': True},
        {'name': 'gpu', 'update_available': False, 'error': 'rate limited'},
    ]
    expected = {
        'girder': {'available': True, 'error': None},
        'gpu': {'available': False, 'error': 'rate limited'},
    }
    assert updates.check_for_updates() == expected
    assert updates.check_for_updates() == expected
    assert server.calls.count('/v1/check') == 1
    _finish_with(server)
    server.checks = [{'name': 'girder', 'update_available': False}]
    assert updates.check_for_updates() == {'girder': {'available': False, 'error': None}}


@pytest.mark.parametrize(
    'image, repository',
    [
        ('kitware/viame-web:latest', 'kitware/viame-web'),
        ('docker.io/kitware/viame-worker:gpu', 'kitware/viame-worker'),
        ('ghcr.io/kitware/viame-web:latest', None),
        ('localhost:5005/kitware/viame-web', None),
        ('localhost/viame-web', None),
    ],
)
def test_only_docker_hub_images_are_looked_up(image, repository):
    assert image_registry._docker_hub_repository(image) == repository


def test_build_date_lookups_are_cached_even_when_they_fail():
    image_registry._cache.clear()
    with patch.object(image_registry, '_fetch_build_date') as fetch:
        fetch.side_effect = requests.ConnectionError
        assert image_registry.get_build_date('kitware/viame-web', 'sha256:a') is None
        assert image_registry.get_build_date('kitware/viame-web', 'sha256:a') is None
        assert fetch.call_count == 1
        fetch.side_effect = ['2026-12-01T00:00:00Z']
        assert image_registry.get_build_date('kitware/viame-web', 'sha256:b')
        assert image_registry.get_build_date('kitware/viame-web', 'sha256:b')
        assert fetch.call_count == 2
