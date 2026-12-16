"""Sessions of the interactive service, bounded so they cannot crowd the GPU.

Each session is one service process holding its models resident. The manager
caps how many exist, retires idle ones, runs one inference at a time per
process, and bounds how many inferences run at once across all of them; a
request that cannot get a turn quickly is refused rather than queued forever.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import threading
import time
from typing import Any, Callable, Dict, Optional
import uuid

from .service import InteractiveProcess, ServiceError


class BusyError(RuntimeError):
    """The server is at its interactive capacity right now."""


@dataclass
class Session:
    key: str
    process: InteractiveProcess
    generation: int
    created: float = field(default_factory=time.monotonic)
    last_used: float = field(default_factory=time.monotonic)
    lock: threading.Lock = field(default_factory=threading.Lock)
    inflight: int = 0
    retire: bool = False
    info: Dict[str, Any] = field(default_factory=dict)

    def touch(self) -> None:
        self.last_used = time.monotonic()


class SessionManager:
    def __init__(
        self,
        spawn: Callable[[Dict[str, Any]], InteractiveProcess],
        max_sessions: int = 2,
        idle_seconds: float = 600.0,
        queue_timeout: float = 30.0,
        max_inflight: int = 1,
        request_timeout: float = 300.0,
    ):
        self._spawn = spawn
        self.max_sessions = max_sessions
        self.idle_seconds = idle_seconds
        self.queue_timeout = queue_timeout
        self.request_timeout = request_timeout
        self._sessions: Dict[str, Session] = {}
        self._lock = threading.Lock()
        self._started = threading.Condition(self._lock)
        self._starting: set[str] = set()
        self._retiring = 0
        self._inflight = threading.BoundedSemaphore(max_inflight)
        self._generation = 0
        # Generations restart from zero with the broker, so callers that cache
        # per-process state need to tell one broker run from the next.
        self._boot = uuid.uuid4().hex

    # ---- lifecycle ---------------------------------------------------------

    def _acquire_session(self, key: str, info: Dict[str, Any]) -> Session:
        """Reserve a resident slot and pin the session until this request finishes."""
        victim = None
        deadline = time.monotonic() + self.queue_timeout
        with self._lock:
            while key in self._starting:
                if not self._started.wait(deadline - time.monotonic()):
                    raise BusyError('The interactive session is starting; retry shortly.')
            session = self._sessions.get(key)
            if session is not None:
                method = info.get('stereoMethod')
                if (
                    session.process.alive
                    and not session.retire
                    and (not method or method == session.info.get('stereoMethod', 'ncc'))
                ):
                    session.inflight += 1
                    session.touch()
                    return session
                if session.inflight:
                    raise BusyError('The interactive session is in use; retry shortly.')
                victim = self._sessions.pop(key)
            elif len(self._sessions) + len(self._starting) + self._retiring >= self.max_sessions:
                victim = self._idle_victim()
                if victim is None:
                    raise BusyError('All interactive sessions are in use; retry shortly.')
                self._sessions.pop(victim.key)
            self._starting.add(key)
            self._generation += 1
            generation = self._generation
        try:
            if victim is not None:
                victim.process.stop()
            process = self._spawn(info)
            process.start()
            session = Session(key, process, generation, inflight=1, info=dict(info))
            with self._lock:
                self._sessions[key] = session
            return session
        finally:
            with self._lock:
                self._starting.discard(key)
                self._started.notify_all()

    def _idle_victim(self) -> Optional[Session]:
        idle = [s for s in self._sessions.values() if s.inflight == 0]
        if not idle:
            return None
        return min(idle, key=lambda s: s.last_used)

    def _retire_locked(self, session: Session) -> None:
        self._retiring += 1

        def stop():
            try:
                session.process.stop()
            finally:
                with self._lock:
                    self._retiring -= 1

        threading.Thread(target=stop, daemon=True).start()

    def drop(self, key: str) -> None:
        with self._lock:
            session = self._sessions.get(key)
            if session is None:
                return
            if session.inflight:
                session.retire = True
                return
            del self._sessions[key]
            self._retire_locked(session)

    def reap_idle(self, now: Optional[float] = None) -> int:
        now = time.monotonic() if now is None else now
        with self._lock:
            stale = [
                s
                for s in self._sessions.values()
                if s.inflight == 0 and now - s.last_used > self.idle_seconds
            ]
            for session in stale:
                self._sessions.pop(session.key, None)
                self._retire_locked(session)
        return len(stale)

    def stop_all(self) -> None:
        with self._lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        for session in sessions:
            session.process.stop()

    # ---- requests ----------------------------------------------------------

    def request(
        self,
        key: str,
        command: str,
        params: Dict[str, Any],
        info: Optional[Dict[str, Any]] = None,
        timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        if not self._inflight.acquire(timeout=self.queue_timeout):
            raise BusyError(
                'The interactive service is busy with other requests; try again in a moment.'
            )
        try:
            session = self._acquire_session(key, info or {})
            try:
                with session.lock:
                    session.touch()
                    response = session.process.request(
                        command, params, timeout or self.request_timeout
                    )
            finally:
                with self._lock:
                    session.inflight -= 1
                    session.touch()
                    if (
                        session.retire
                        and not session.inflight
                        and self._sessions.get(key) is session
                    ):
                        del self._sessions[key]
                        self._retire_locked(session)
        finally:
            self._inflight.release()
        response['_session'] = {'generation': session.generation, 'boot': self._boot}
        return response

    def events(self, key: str, since: int) -> Dict[str, Any]:
        with self._lock:
            session = self._sessions.get(key)
        if session is None:
            return {'events': [], 'next': since, 'generation': None}
        events, following = session.process.events_since(since)
        return {'events': events, 'next': following, 'generation': session.generation}

    def status(self) -> Dict[str, Any]:
        with self._lock:
            sessions = [
                {
                    'key': s.key,
                    'generation': s.generation,
                    'inflight': s.inflight,
                    'idleSeconds': round(time.monotonic() - s.last_used, 1),
                    'alive': s.process.alive,
                }
                for s in self._sessions.values()
            ]
        return {
            'sessions': sessions,
            'maxSessions': self.max_sessions,
            'idleSeconds': self.idle_seconds,
        }


__all__ = ['BusyError', 'Session', 'SessionManager', 'ServiceError']
