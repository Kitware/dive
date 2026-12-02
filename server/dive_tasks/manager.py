import time
from typing import Optional

from girder_worker.utils import JobManager, StateTransitionException
import requests

RETRY_DELAYS_SECONDS = (1, 2, 5, 10, 20, 30, 60)
TRANSIENT_HTTP_STATUS = frozenset({502, 503, 504})
MAX_BUFFERED_LOG_BYTES = 1024**2
OVERSIZE_CHUNK_TAIL_BYTES = 64 * 1024


def _send(self, data: dict) -> requests.Response:
    """PUT a job update, retrying through short Girder outages."""
    response: Optional[requests.Response] = None
    for delay in (*RETRY_DELAYS_SECONDS, None):
        try:
            response = self._session.request(
                self.method.upper(),
                self.url,
                allow_redirects=True,
                headers=self.headers,
                data=data,
            )
            if response.status_code not in TRANSIENT_HTTP_STATUS:
                response.raise_for_status()
                return response
        except (requests.ConnectionError, requests.Timeout):
            if delay is None:
                raise
        if delay is None:
            break
        time.sleep(delay)
    assert response is not None
    response.raise_for_status()
    return response


def _flush(self):
    """
    Send buffered log and progress to Girder without ever raising.

    A failed log upload must not fail the task: the task's own failure handler
    flushes before it sets ERROR, so a raising flush leaves the job RUNNING.
    Status updates go through ``updateStatus`` and still raise.
    """
    if not self.url:
        return
    if not (
        len(self._buf)
        or self._progressTotal
        or self._progressMessage
        or self._progressCurrent is not None
    ):
        return

    data = {
        'progressTotal': self._progressTotal,
        'progressCurrent': self._progressCurrent,
        'progressMessage': self._progressMessage,
    }
    if self._buf:
        data['log'] = self._buf

    try:
        _send(self, data)
    except requests.HTTPError as err:
        status = err.response.status_code if err.response is not None else None
        if self._buf and status in (413, 500):
            # Too large for the request or the job record; keep only its tail.
            data['log'] = b'\n[log chunk truncated]\n' + self._buf[-OVERSIZE_CHUNK_TAIL_BYTES:]
            try:
                _send(self, data)
            except requests.RequestException:
                pass
    except requests.RequestException:
        self._buf = self._buf[-MAX_BUFFERED_LOG_BYTES:]
        return
    self._buf = b''


def _update_status(self, status):
    if not self.url or status is None or status == self.status:
        return
    self._flush()
    try:
        _send(self, {'status': status})
    except requests.HTTPError as err:
        if err.response is not None and err.response.status_code == 400:
            body = err.response.json()
            if body.get('field') == 'status':
                raise StateTransitionException(body.get('message'), err)
        raise
    self.status = status


def patch_job_manager_class():
    """Apply the resilient flush and status update to every JobManager."""
    JobManager._flush = _flush
    JobManager.updateStatus = _update_status


def patch_manager(manager):
    manager._flush = _flush.__get__(manager, JobManager)
    manager.updateStatus = _update_status.__get__(manager, JobManager)
    return manager
