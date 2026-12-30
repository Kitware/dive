"""
Worker half of job liveness: heartbeats and a cap on task redeliveries.

Tasks are acked late and requeued when their worker dies, so a job that kills
its worker (e.g. host OOM) would otherwise restart forever while showing RUNNING.
"""

from contextlib import suppress
import logging
import threading
from typing import Callable, Dict, Optional

from celery.exceptions import Ignore
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import requests

from dive_tasks.manager import CanceledError
from dive_utils import constants

logger = logging.getLogger(__name__)

WORKER_HEARTBEAT_SECONDS = 60
MAX_TASK_ATTEMPTS = 3
TERMINAL_STATUSES = {JobStatus.SUCCESS, JobStatus.ERROR, JobStatus.CANCELED}
# The server refused this job's credentials: nothing the task does can be
# reported, uploaded or seen, however long it runs.
REJECTED_STATUS_CODES = {401, 403}
# dive_server.job_liveness.STALE_HEARTBEAT_SECONDS, for messages only: the
# worker image does not import the server package
STALE_HEARTBEAT_MINUTES = 15


class HeartbeatError(Exception):
    """The heartbeat did not reach the server, or the server did not record it."""


class HeartbeatRejectedError(HeartbeatError):
    """The server refused the heartbeat's credentials."""


def _heartbeat(
    manager: JobManager,
    session: requests.Session,
    start: bool,
    headers: Optional[Dict[str, str]] = None,
) -> dict:
    """
    Send one heartbeat and return the job's state.

    Raises HeartbeatRejectedError when the server refuses the job's token, and
    HeartbeatError for any other failure.
    """
    try:
        response = session.put(
            f'{manager.url}/dive_heartbeat',
            headers=headers if headers is not None else manager.headers,
            params={'start': 'true' if start else 'false'},
            timeout=30,
        )
    except requests.RequestException as err:
        raise HeartbeatError(f'could not reach the server: {err}') from err
    if response.status_code in REJECTED_STATUS_CODES:
        raise HeartbeatRejectedError(f'HTTP {response.status_code}: {response.text[:200]}')
    try:
        response.raise_for_status()
        return response.json()
    except (requests.RequestException, ValueError) as err:
        raise HeartbeatError(str(err)) from err


def _heartbeat_headers(task: Task, manager: JobManager) -> Dict[str, str]:
    """The job's own headers, plus the task's user token so the server renews it too."""
    headers = dict(manager.headers or {})
    client_token = getattr(getattr(task, 'request', None), 'girder_client_token', None)
    if isinstance(client_token, str) and client_token:
        headers[constants.JOB_CLIENT_TOKEN_HEADER] = client_token
    return headers


def _start_heartbeats(
    manager: JobManager, session: requests.Session, headers: Dict[str, str]
) -> Callable[[], None]:
    stop = threading.Event()

    def beat():
        failing = False
        while not stop.wait(WORKER_HEARTBEAT_SECONDS):
            try:
                _heartbeat(manager, session, start=False, headers=headers)
            except HeartbeatError as err:
                # Log the first failure of a run of them, not one a minute
                if not failing:
                    consequence = (
                        ', and with its token refused this task cannot report its result'
                        if isinstance(err, HeartbeatRejectedError)
                        else ''
                    )
                    logger.error(
                        'Heartbeat for %s failed (%s). After %d minutes without one the '
                        'server marks the job failed%s.',
                        manager.url,
                        err,
                        STALE_HEARTBEAT_MINUTES,
                        consequence,
                    )
                failing = True
                continue
            if failing:
                logger.warning('Heartbeats for %s are being accepted again', manager.url)
                failing = False

    thread = threading.Thread(target=beat, name='dive-job-heartbeat', daemon=True)
    thread.start()

    def stop_heartbeats():
        stop.set()
        thread.join(timeout=5)

    return stop_heartbeats


def _treat_finished_job_as_canceled(manager: JobManager) -> Callable[[], None]:
    """
    Make cancel monitors stop work on a job the server already finished.

    The server fails a job whose heartbeats stop, which also happens when this
    worker is alive but could not reach it. Reporting that as CANCELING reuses
    the task's cancel handling, so the subprocess is killed and the GPU freed.
    """
    refresh_status = manager.refreshStatus

    def refresh_status_or_cancel():
        if refresh_status() in (JobStatus.ERROR, JobStatus.CANCELED):
            manager.status = JobStatus.CANCELING
        return manager.status

    manager.refreshStatus = refresh_status_or_cancel

    def restore():
        manager.refreshStatus = refresh_status

    return restore


def run_with_liveness(task: Task, run: Callable[[], object]) -> object:
    manager: Optional[JobManager] = getattr(task, 'job_manager', None)
    if manager is None or not manager.url:
        return run()

    session = requests.Session()
    headers = _heartbeat_headers(task, manager)
    try:
        try:
            state: Optional[dict] = _heartbeat(manager, session, start=True, headers=headers)
        except HeartbeatRejectedError as err:
            # Typically a redelivery whose tokens expired while it waited. It
            # could neither report progress nor upload a result, so running it
            # would only occupy the worker, possibly for days.
            logger.error(
                'Not running %s: the server refused its credentials (%s).', manager.url, err
            )
            raise Ignore()
        except HeartbeatError as err:
            # An older server without the endpoint, or a brief outage: run anyway
            logger.warning('First heartbeat for %s failed (%s); running anyway', manager.url, err)
            state = None
        if state is not None:
            if state['status'] in TERMINAL_STATUSES:
                # Redelivered after the job was already finished, e.g. marked
                # failed by the server while its worker was down.
                raise Ignore()
            if state['status'] == JobStatus.CANCELING:
                # Canceled while no worker had it, e.g. redelivered after its worker
                # was lost, so the revoke that would have stopped it is gone.
                manager.updateStatus(JobStatus.CANCELED)
                raise Ignore()
            if state['attempts'] > MAX_TASK_ATTEMPTS:
                raise RuntimeError(
                    f'This job stopped its worker {state["attempts"] - 1} times '
                    'without finishing; not retrying it again.'
                )
            if state['attempts'] > 1:
                manager.write(
                    f'\nThe previous worker for this job was lost; restarting it '
                    f'(attempt {state["attempts"]} of {MAX_TASK_ATTEMPTS}).\n'
                )
        stop_heartbeats = _start_heartbeats(manager, session, headers)
        restore_refresh = _treat_finished_job_as_canceled(manager)
        try:
            return run()
        except CanceledError:
            # A cancel noticed outside the task's own handling still ends as canceled
            with suppress(CanceledError):  # The server already finished the job
                manager.updateStatus(JobStatus.CANCELED)
            return None
        finally:
            restore_refresh()
            stop_heartbeats()
    finally:
        session.close()


def patch_task_class() -> None:
    """Wrap every girder_worker task in heartbeats and the redelivery cap."""
    if getattr(Task.__call__, '_dive_liveness', False):
        return
    original_call = Task.__call__

    def call_with_liveness(self, *args, **kwargs):
        return run_with_liveness(self, lambda: original_call(self, *args, **kwargs))

    call_with_liveness._dive_liveness = True  # type: ignore[attr-defined]
    Task.__call__ = call_with_liveness
