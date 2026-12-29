"""
Update the DIVE containers through Watchtower once no jobs are running.

An admin's request is stored in the database, not in memory: the update replaces the
Girder container that started it, and several Girder processes may be running. Every
process runs the same loop, and a short lease lets one of them act at a time.

``waiting``
    New jobs are refused and the shared workers stop taking jobs from their queues, so
    queued jobs stay in RabbitMQ and run after the update. When the running jobs finish,
    Watchtower is told to update.
``updating``
    Watchtower pulls the images and replaces the containers in the background. Its history
    says how that ended, including to a Girder process that started after the request.
``idle``
    Nothing to do. The result of the last update is kept for the Admin page.
"""

import datetime
import logging
import os
import threading
import time
from typing import Any, Callable, Dict, List, Optional
import uuid

from girder.models.setting import Setting
from girder_jobs.models.job import Job
from girder_worker.app import app
from girder_worker.utils import JobStatus
import requests

from dive_server import image_registry
from dive_server.job_liveness import LIVE_STATUSES
from dive_utils import constants

logger = logging.getLogger(__name__)

WATCHTOWER_URL = 'http://watchtower:8080'
IDLE, WAITING, UPDATING = 'idle', 'waiting', 'updating'
UPDATED, CURRENT, FAILED = 'updated', 'current', 'failed'

TICK_SECONDS = 5
# Long enough for one tick, including its Watchtower and worker calls
LEASE_SECONDS = 90
REQUEST_TIMEOUT = 10
CHECK_TIMEOUT = 45
# Watchtower takes seconds to list the containers, which only change with an update
VERSIONS_CACHE_SECONDS = 60
# Asking the registry takes seconds as well, and new images are not published that often
CHECK_CACHE_SECONDS = 5 * 60
# WATCHTOWER_HTTP_API_UPDATE_TIMEOUT in docker-compose.prod.yml, plus time to finish up
UPDATE_TIMEOUT = 2 * 60 * 60 + 5 * 60
# A process that was to call Watchtower and has not by now was stopped before it could
TRIGGER_TIMEOUT = 2 * LEASE_SECONDS

# Queues of the workers in docker-compose.yml. Users' private workers run elsewhere, so an
# update does not touch them.
SHARED_QUEUES = {'celery', 'pipelines', 'training', 'local'}

PENDING_MESSAGE = 'The server is about to be updated. New jobs can be started after the update.'


class WatchtowerError(Exception):
    """Watchtower refused a request or could not be reached. The message is for the admin."""


class WatchtowerBusyError(WatchtowerError):
    """Watchtower is already running an update."""


class WatchtowerNoAnswerError(WatchtowerError):
    """Watchtower got the request but did not answer in time. It may still act on it."""


def _watchtower(method: str, path: str, timeout: float = REQUEST_TIMEOUT, **params) -> Any:
    token = os.environ.get('WATCHTOWER_API_TOKEN', 'mytoken')
    try:
        response = requests.request(
            method,
            f'{WATCHTOWER_URL}{path}',
            headers={'Authorization': f'Bearer {token}'},
            params=params,
            timeout=timeout,
        )
    except requests.ReadTimeout:
        raise WatchtowerNoAnswerError('Watchtower did not answer in time.')
    except requests.Timeout:
        raise WatchtowerError('Watchtower did not answer in time.')
    except requests.RequestException:
        raise WatchtowerError(
            'Watchtower, the service that updates the containers, is not running. '
            'It is part of docker-compose.prod.yml.'
        )
    if response.status_code == 401:
        raise WatchtowerError(
            'Watchtower rejected the API token. WATCHTOWER_API_TOKEN must be the same for '
            'the girder and watchtower containers.'
        )
    if response.status_code == 404:
        raise WatchtowerError(
            f'Watchtower does not offer {path}. Check that it runs the image and the '
            'WATCHTOWER_HTTP_API_ENDPOINTS from docker-compose.prod.yml.'
        )
    if response.status_code == 429:
        raise WatchtowerBusyError('Watchtower is busy with another request.')
    if not response.ok:
        try:
            detail = response.json().get('detail')
        except ValueError:
            detail = None
        raise WatchtowerError(
            f'Watchtower answered with an error: {detail or response.reason} '
            f'({response.status_code}).'
        )
    try:
        return response.json() if response.content else None
    except ValueError:
        raise WatchtowerError('Watchtower sent an answer that could not be read.')


# State


def read_state() -> Dict[str, Any]:
    # Not Setting().get(): that is cached per process, and every process must see changes
    doc = Setting().findOne({'key': constants.CONTAINER_UPDATE_STATE})
    return (doc or {}).get('value') or {'phase': IDLE}


def _change_state(expected: Dict[str, Any], changes: Dict[str, Any]) -> bool:
    """Apply ``changes`` only if the state still has the ``expected`` values."""
    result = Setting().collection.update_one(
        {
            'key': constants.CONTAINER_UPDATE_STATE,
            **{f'value.{name}': value for name, value in expected.items()},
        },
        {'$set': {f'value.{name}': value for name, value in changes.items()}},
    )
    return result.matched_count == 1


def is_pending(state: Optional[Dict[str, Any]] = None) -> bool:
    return (state or read_state())['phase'] != IDLE


def paused_queue_names() -> set:
    state = read_state()
    if not is_pending(state):
        return set()
    return {queue for entry in state.get('paused', []) for queue in entry['queues']}


# Jobs and workers


def running_jobs() -> List[Dict[str, Any]]:
    """Jobs that an update would interrupt."""
    jobs = Job().find(
        {
            'status': {'$in': LIVE_STATUSES},
            constants.JOBCONST_PRIVATE_QUEUE: {'$ne': True},
        },
        fields=['title', 'type', 'status', 'created'],
        sort=[('created', 1)],
    )
    return [
        {
            'id': str(job['_id']),
            'title': job.get('title') or 'Untitled job',
            'type': job.get('type') or '',
        }
        for job in jobs
    ]


def queued_job_count() -> int:
    return (
        Job()
        .find(
            {
                'status': {'$in': [JobStatus.INACTIVE, JobStatus.QUEUED]},
                constants.JOBCONST_PRIVATE_QUEUE: {'$ne': True},
            },
            fields=['_id'],
        )
        .count()
    )


def _pause_workers(state: Dict[str, Any]) -> None:
    """Stop the shared workers that answer from taking more jobs."""
    replies = app.control.inspect(timeout=2).active_queues() or {}
    listening = {
        worker: sorted({queue['name'] for queue in queues} & SHARED_QUEUES)
        for worker, queues in replies.items()
    }
    listening = {worker: queues for worker, queues in listening.items() if queues}
    if not listening:
        return
    paused = {entry['worker']: set(entry['queues']) for entry in state.get('paused', [])}
    for worker, queues in listening.items():
        paused.setdefault(worker, set()).update(queues)
    # Saved first, so the queues are taken up again even if this process is stopped here.
    # A list, because worker names have dots in them, which are special in a Mongo key.
    entries = [{'worker': worker, 'queues': sorted(queues)} for worker, queues in paused.items()]
    if not _change_state({'id': state['id'], 'phase': state['phase']}, {'paused': entries}):
        return
    state['paused'] = entries
    for worker, queues in listening.items():
        for queue in queues:
            app.control.cancel_consumer(queue, destination=[worker])
    # An admin may have cancelled the update meanwhile, and resumed the workers before the
    # pause above reached them
    current = read_state()
    if not is_pending(current) or current['id'] != state['id']:
        _resume_workers(state)


def _queues_have_consumers() -> bool:
    """Whether a worker still takes shared jobs, such as one too busy to answer the pause."""
    with app.connection_for_read() as connection:
        for queue in SHARED_QUEUES:
            try:
                with connection.channel() as channel:
                    if channel.queue_declare(queue, passive=True).consumer_count:
                        return True
            except connection.channel_errors:
                # No worker has ever listened to this queue
                continue
    return False


def _resume_workers(state: Dict[str, Any]) -> None:
    """Let paused workers take jobs again. Replaced ones are gone, and new ones do already."""
    for entry in state.get('paused', []):
        for queue in entry['queues']:
            app.control.add_consumer(queue, destination=[entry['worker']])


def _workers_are_busy(state: Dict[str, Any]) -> bool:
    """Whether a paused worker has a task that its job does not show as running (yet)."""
    workers = [entry['worker'] for entry in state.get('paused', [])]
    if not workers:
        return False
    active = app.control.inspect(destination=workers, timeout=2).active() or {}
    return any(active.values())


# Requests


def request_update(user: Dict[str, Any], force: bool) -> None:
    """
    Queue an update, or with ``force`` start it without waiting for running jobs.

    Raises WatchtowerError, and queues nothing, when Watchtower could not do the update.
    """
    _watchtower('GET', '/v1/history', limit=1)
    state = read_state()
    if state['phase'] == WAITING:
        if force:
            _change_state({'id': state['id'], 'phase': WAITING}, {'force': True})
        return
    if state['phase'] == UPDATING:
        return
    value = {
        'id': uuid.uuid4().hex,
        'phase': WAITING,
        'force': force,
        'requestedBy': user['login'],
        'requestedAt': time.time(),
        'paused': [],
        'leaseUntil': 0,
        'lastResult': state.get('lastResult'),
    }
    settings = Setting().collection
    key = {'key': constants.CONTAINER_UPDATE_STATE}
    settings.update_one(key, {'$setOnInsert': {'value': {'phase': IDLE}}}, upsert=True)
    settings.update_one({**key, 'value.phase': IDLE}, {'$set': {'value': value}})


def cancel_update() -> None:
    """
    Drop a waiting update, or stop following one that Watchtower has started.

    Watchtower cannot be stopped midway, so the latter only lets jobs run again.
    """
    state = read_state()
    if state['phase'] == UPDATING:
        _finish(
            state,
            _result(errors=['Stopped following the update. Watchtower may still be running it.']),
        )
    elif state['phase'] == WAITING:
        _finish(state, state.get('lastResult'))


# Progress


def _result(updated: Optional[List[str]] = None, errors: Optional[List[str]] = None) -> dict:
    status = FAILED if errors else UPDATED if updated else CURRENT
    return {
        'status': status,
        'finishedAt': time.time(),
        'updated': updated or [],
        'errors': errors or [],
    }


def _finish(state: Dict[str, Any], result: Optional[Dict[str, Any]]) -> None:
    # Before the state changes: if this process is stopped here, the next one does it again
    _resume_workers(state)
    before = Setting().collection.find_one_and_update(
        {
            'key': constants.CONTAINER_UPDATE_STATE,
            'value.id': state['id'],
            'value.phase': state['phase'],
        },
        {'$set': {'value.phase': IDLE, 'value.lastResult': result, 'value.paused': []}},
    )
    if before is None:
        return
    # More workers may have been paused since ``state`` was read
    if before['value'].get('paused') != state.get('paused'):
        _resume_workers(before['value'])
    if result and result['errors']:
        logger.error('Container update: %s', ' '.join(result['errors']))


def _describe_scan(entry: Dict[str, Any]) -> dict:
    """Turn Watchtower's history entry for the update into a result."""
    updated, errors = [], []
    for container in entry.get('containers') or []:
        if container['state'] == 'Failed':
            errors.append(f'{container["name"]}: {container.get("error") or "update failed"}')
        elif container['state'] == 'Updated':
            updated.append(container['name'])
    if entry.get('scan_failed'):
        errors.append('Watchtower stopped before it had checked every container.')
    # Skipped containers do not count as scanned
    if not entry.get('scanned') and not entry.get('skipped'):
        errors.append(
            'Watchtower found no containers to update. They need the label '
            'com.centurylinklabs.watchtower.enable=true from docker-compose.yml.'
        )
    if entry.get('skipped') or entry.get('stale'):
        errors.extend(_skipped_container_errors(entry))
    return _result(updated, errors)


def _skipped_container_errors(entry: Dict[str, Any]) -> List[str]:
    """The history only counts skipped containers. A new check says what is wrong with them."""
    count = entry.get('skipped', 0) + entry.get('stale', 0)
    fallback = [
        f'{count} container{"" if count == 1 else "s"} could not be updated. '
        'See the logs of the watchtower container.'
    ]
    try:
        checks = _watchtower('POST', '/v1/check', timeout=CHECK_TIMEOUT)['containers']
    except WatchtowerError:
        return fallback
    errors = []
    for check in checks:
        if check.get('error'):
            errors.append(f'{check["name"]}: {check["error"]}')
        elif check.get('update_available'):
            errors.append(f'{check["name"]}: the new image could not be downloaded or started')
    return errors or fallback


def _start_if_ready(state: Dict[str, Any]) -> None:
    # Looked at before pausing: a worker that still took jobs may have started one just now,
    # which only the next look at the running jobs shows
    listening = _queues_have_consumers()
    _pause_workers(state)
    if not state['force'] and (listening or running_jobs() or _workers_are_busy(state)):
        return
    now = time.time()
    if not _change_state(
        {'id': state['id'], 'phase': WAITING},
        {'phase': UPDATING, 'startedAt': now, 'triggered': False},
    ):
        return
    state.update(phase=UPDATING, startedAt=now, triggered=False)
    try:
        _watchtower('POST', '/v1/update', **{'async': 'true'})
    except WatchtowerBusyError:
        # Something else started an update. Ours goes after it.
        _change_state({'id': state['id'], 'phase': UPDATING}, {'phase': WAITING})
    except WatchtowerNoAnswerError:
        # The update may be running, so jobs stay on hold. The history tells how it ends.
        _change_state({'id': state['id'], 'phase': UPDATING}, {'triggered': True})
    except WatchtowerError as err:
        _finish(state, _result(errors=[str(err)]))
    else:
        _change_state({'id': state['id'], 'phase': UPDATING}, {'triggered': True})


def _follow_update(state: Dict[str, Any]) -> None:
    elapsed = time.time() - state['startedAt']
    since = datetime.datetime.fromtimestamp(int(state['startedAt']), datetime.timezone.utc)
    try:
        history = _watchtower('GET', '/v1/history', since=since.strftime('%Y-%m-%dT%H:%M:%SZ'))
        entries = history.get('entries') or []
    except WatchtowerError as err:
        logger.warning('Could not read the progress of the container update: %s', err)
        entries = []
    if entries:
        _finish(state, _describe_scan(min(entries, key=lambda entry: entry['timestamp'])))
    elif not state.get('triggered') and elapsed > TRIGGER_TIMEOUT:
        _finish(state, _result(errors=['The server was stopped before the update could start.']))
    elif elapsed > UPDATE_TIMEOUT:
        _finish(state, _result(errors=['Watchtower did not report how the update ended.']))
    else:
        # Workers are often replaced before Girder. Hold the new ones back as well, so a
        # queued job does not start just before Girder restarts.
        _pause_workers(state)


def tick() -> None:
    """Move a requested update along by one step, if no other process is doing so."""
    state = read_state()
    if not is_pending(state):
        return
    now = time.time()
    if not _change_state(
        {'id': state['id'], 'phase': state['phase'], 'leaseUntil': {'$lt': now}},
        {'leaseUntil': now + LEASE_SECONDS},
    ):
        return
    try:
        if state['phase'] == WAITING:
            _start_if_ready(state)
        else:
            _follow_update(state)
    finally:
        _change_state({'id': state['id']}, {'leaseUntil': 0})


def _tick_forever(stop: threading.Event) -> None:
    while not stop.wait(TICK_SECONDS):
        try:
            tick()
        except Exception:  # noqa: B902 - keep going through transient database or broker errors
            logger.exception('Container update step failed')


def start_updater() -> threading.Event:
    stop = threading.Event()
    threading.Thread(
        target=_tick_forever, args=(stop,), name='dive-container-updater', daemon=True
    ).start()
    return stop


# Status for the Admin page


def _service_of(image: str) -> Optional[str]:
    repository, _, tag = image.rpartition('/')[2].partition(':')
    if repository == 'viame-web':
        return 'Girder'
    if repository == 'viame-worker':
        return 'GPU worker' if 'gpu' in tag else 'CPU worker'
    return None


def list_versions() -> List[Dict[str, Any]]:
    """The images the main containers run, one row for containers that share an image."""
    rows: Dict[tuple, Dict[str, Any]] = {}
    for container in _watchtower('GET', '/v1/containers')['containers']:
        service = _service_of(container['image'])
        if service is None:
            continue
        digest = container.get('digest') or None
        row = rows.setdefault(
            (service, container['image_id']),
            {
                'service': service,
                'image': container['image'],
                # Only an image from a registry has a digest
                'hash': digest or container['image_id'],
                'local': digest is None,
                'built': digest and image_registry.get_build_date(container['image'], digest),
                'containers': [],
            },
        )
        row['containers'].append(container['name'])
    order = ['Girder', 'CPU worker', 'GPU worker']
    return sorted(rows.values(), key=lambda row: order.index(row['service']))


def _check_images() -> Dict[str, Dict[str, Any]]:
    return {
        check['name']: {
            'available': bool(check.get('update_available')),
            'error': check.get('error') or None,
        }
        for check in _watchtower('POST', '/v1/check', timeout=CHECK_TIMEOUT)['containers']
    }


_cache: Dict[str, Dict[str, Any]] = {}


def _cached(name: str, load: Callable[[], Any], seconds: float) -> Any:
    """What ``load`` returned last, unless that is old or the containers were updated since."""
    last_update = (read_state().get('lastResult') or {}).get('finishedAt')
    now = time.monotonic()
    entry = _cache.get(name)
    if entry is None or entry['for'] != last_update or now >= entry['until']:
        entry = {'value': load(), 'for': last_update, 'until': now + seconds}
        _cache[name] = entry
    return entry['value']


def check_for_updates() -> Dict[str, Dict[str, Any]]:
    """Whether the registry has a newer image, by container name. Nothing is pulled."""
    return _cached('checks', _check_images, CHECK_CACHE_SECONDS)


def _iso(timestamp: Optional[float]) -> Optional[str]:
    if timestamp is None:
        return None
    return datetime.datetime.fromtimestamp(timestamp, datetime.timezone.utc).isoformat()


def get_status() -> Dict[str, Any]:
    state = read_state()
    result = state.get('lastResult')
    versions, problem = [], None
    try:
        versions = _cached('versions', list_versions, VERSIONS_CACHE_SECONDS)
    except WatchtowerError as err:
        problem = str(err)
    return {
        'phase': state['phase'],
        'requestedBy': state.get('requestedBy'),
        'requestedAt': _iso(state.get('requestedAt')),
        'startedAt': _iso(state.get('startedAt')) if state['phase'] == UPDATING else None,
        'runningJobs': running_jobs(),
        'queuedJobs': queued_job_count(),
        'versions': versions,
        'problem': problem,
        'lastResult': result and {**result, 'finishedAt': _iso(result['finishedAt'])},
    }
