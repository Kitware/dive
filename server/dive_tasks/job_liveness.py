"""
Worker half of job liveness: heartbeats and a cap on task redeliveries.

Tasks are acked late and requeued when their worker dies, so a job that kills
its worker (e.g. host OOM) would otherwise restart forever while showing RUNNING.
"""

import threading
from typing import Callable, Optional

from celery.exceptions import Ignore
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import requests

WORKER_HEARTBEAT_SECONDS = 60
MAX_TASK_ATTEMPTS = 3
TERMINAL_STATUSES = {JobStatus.SUCCESS, JobStatus.ERROR, JobStatus.CANCELED}


def _heartbeat(manager: JobManager, session: requests.Session, start: bool) -> Optional[dict]:
    try:
        response = session.put(
            f'{manager.url}/dive_heartbeat',
            headers=manager.headers,
            params={'start': 'true' if start else 'false'},
            timeout=30,
        )
        response.raise_for_status()
        return response.json()
    except (requests.RequestException, ValueError):
        return None


def _start_heartbeats(manager: JobManager, session: requests.Session) -> Callable[[], None]:
    stop = threading.Event()

    def beat():
        while not stop.wait(WORKER_HEARTBEAT_SECONDS):
            _heartbeat(manager, session, start=False)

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
    try:
        state = _heartbeat(manager, session, start=True)
        if state is not None:
            if state['status'] in TERMINAL_STATUSES:
                # Redelivered after the job was already finished, e.g. marked
                # failed by the server while its worker was down.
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
        stop_heartbeats = _start_heartbeats(manager, session)
        restore_refresh = _treat_finished_job_as_canceled(manager)
        try:
            return run()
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
