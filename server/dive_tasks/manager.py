import time
from typing import Optional

from girder_worker.utils import JobManager, JobStatus, StateTransitionException
import requests

RETRY_DELAYS_SECONDS = (1, 2, 5, 10, 20, 30, 60)
TRANSIENT_HTTP_STATUS = frozenset({408, 429, 502, 503, 504})
REQUEST_TIMEOUT_SECONDS = (10, 120)
# Shorter: a status check that gets no reply is simply made again
STATUS_TIMEOUT_SECONDS = (10, 30)
MAX_BUFFERED_LOG_BYTES = 1024**2
# Girder keeps the last ``4 MB // len(chunk)`` log entries on every append, so
# one large chunk discards most of the stored log. Small pieces keep it.
MAX_LOG_CHUNK_BYTES = 16 * 1024


class CanceledError(RuntimeError):
    pass


class CanceledTransitionError(CanceledError, StateTransitionException):
    """
    A status update was refused because the job is being canceled.

    Tasks handle it as any other cancel. It is also a StateTransitionException because
    girder_worker's own signal handlers expect that, and move the job to CANCELED.
    """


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
                timeout=REQUEST_TIMEOUT_SECONDS,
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


def _next_log_chunk(buf: bytes) -> bytes:
    """Leading piece of ``buf``, ended on a line or UTF-8 character boundary."""
    if len(buf) <= MAX_LOG_CHUNK_BYTES:
        return buf
    newline = buf.rfind(b'\n', 0, MAX_LOG_CHUNK_BYTES)
    if newline >= 0:
        return buf[: newline + 1]
    end = MAX_LOG_CHUNK_BYTES
    while end > 1 and (buf[end] & 0xC0) == 0x80:
        end -= 1
    return buf[:end]


def _flush(self):
    """
    Send buffered log and progress to Girder without ever raising.

    A failed log upload must not fail the task: the task's own failure handler
    flushes before it sets ERROR, so a raising flush leaves the job RUNNING.
    Status updates go through ``updateStatus`` and still raise.
    """
    if not self.url:
        return
    progress = {
        'progressTotal': self._progressTotal,
        'progressCurrent': self._progressCurrent,
        'progressMessage': self._progressMessage,
    }
    send_progress = bool(
        self._progressTotal or self._progressMessage or self._progressCurrent is not None
    )
    while self._buf or send_progress:
        chunk = _next_log_chunk(self._buf)
        data = dict(progress) if send_progress else {}
        if chunk:
            data['log'] = chunk
        try:
            _send(self, data)
        except requests.HTTPError as err:
            if err.response is not None and err.response.status_code in TRANSIENT_HTTP_STATUS:
                self._buf = self._buf[-MAX_BUFFERED_LOG_BYTES:]
            else:
                self._buf = b''
            return
        except requests.RequestException:
            self._buf = self._buf[-MAX_BUFFERED_LOG_BYTES:]
            return
        self._buf = self._buf[len(chunk) :]
        send_progress = False


def _refresh_status(self):
    """As girder_worker's, with a timeout: one lost reply would otherwise block forever."""
    response = self._session.get(
        self.url, headers=self.headers, allow_redirects=True, timeout=STATUS_TIMEOUT_SECONDS
    )
    self.status = response.json()['status']
    return self.status


def is_canceling(manager: JobManager) -> bool:
    """
    Ask Girder whether the job is being canceled, leaving ``manager.status`` as it was.

    Every cancel sets the job's status, so this needs no answer from the message broker,
    which can block or fail for as long as the broker is unreachable. A failed check
    counts as not canceled: ask again later.
    """
    status = manager.status
    try:
        return manager.refreshStatus() in (JobStatus.CANCELING, JobStatus.CANCELED)
    except Exception:  # noqa: B902 - a failed check must not fail the job
        return False
    finally:
        manager.status = status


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
                if is_canceling(self):
                    raise CanceledTransitionError(body.get('message'), err)
                raise StateTransitionException(body.get('message'), err)
        raise
    self.status = status


def patch_job_manager_class():
    """Apply the resilient flush, status update and status check to every JobManager."""
    JobManager._flush = _flush
    JobManager.updateStatus = _update_status
    JobManager.refreshStatus = _refresh_status


def patch_manager(manager):
    manager._flush = _flush.__get__(manager, JobManager)
    manager.updateStatus = _update_status.__get__(manager, JobManager)
    return manager
