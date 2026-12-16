from pathlib import Path
import sys
import threading
import time

import pytest

from dive_interactive.manager import BusyError, SessionManager
from dive_interactive.service import InteractiveProcess, ServiceError

FAKE = Path(__file__).parent / 'fixtures' / 'fake_interactive_service.py'


def spawn(_info):
    return InteractiveProcess([sys.executable, '-u', str(FAKE)], ready_timeout=10)


@pytest.fixture
def manager():
    manager = SessionManager(
        spawn, max_sessions=2, idle_seconds=60, queue_timeout=0.5, max_inflight=1
    )
    yield manager
    manager.stop_all()


def test_requests_are_answered_by_id_even_when_deferred(manager):
    first = manager.request('a', 'deferred', {})
    second = manager.request('a', 'predict', {'points': [[1, 2]]})
    assert first['deferred'] is True
    assert second['echo'] == {'points': [[1, 2]]}
    assert first['_session']['generation'] == second['_session']['generation']


def test_events_reusing_a_request_id_are_kept_for_polling(manager):
    manager.request('a', 'set_frame', {})
    time.sleep(0.3)
    events = manager.events('a', 0)
    assert [e.get('type') for e in events['events']] == ['disparity_ready']
    assert manager.events('a', events['next'])['events'] == []


def test_one_inference_at_a_time_and_a_refusal_instead_of_a_long_wait(manager):
    started = threading.Event()

    def slow():
        started.set()
        manager.request('a', 'sleep', {'seconds': 1.5})

    thread = threading.Thread(target=slow)
    thread.start()
    started.wait()
    time.sleep(0.1)
    with pytest.raises(BusyError):
        manager.request('b', 'predict', {})
    thread.join()
    assert manager.request('b', 'predict', {})['success'] is True


def test_session_cap_evicts_the_idlest_session(manager):
    manager.request('a', 'predict', {})
    manager.request('b', 'predict', {})
    a_generation = manager.request('a', 'predict', {})['_session']['generation']
    manager.request('c', 'predict', {})
    keys = {s['key'] for s in manager.status()['sessions']}
    assert keys == {'a', 'c'}
    assert manager.request('a', 'predict', {})['_session']['generation'] == a_generation


def test_idle_sessions_are_reaped_and_restarted_with_a_new_generation(manager):
    generation = manager.request('a', 'predict', {})['_session']['generation']
    assert manager.reap_idle(now=time.monotonic() + 120) == 1
    assert manager.status()['sessions'] == []
    assert manager.request('a', 'predict', {})['_session']['generation'] > generation


def test_a_crashed_session_is_reported_and_replaced(manager):
    with pytest.raises(ServiceError):
        manager.request('a', 'crash', {})
    assert manager.request('a', 'predict', {})['success'] is True


def test_startup_reserves_the_last_slot():
    starting = threading.Event()
    resume = threading.Event()

    def slow_spawn(info):
        starting.set()
        assert resume.wait(5)
        return spawn(info)

    manager = SessionManager(slow_spawn, max_sessions=1, max_inflight=2)
    thread = threading.Thread(target=manager.request, args=('a', 'predict', {}))
    thread.start()
    try:
        assert starting.wait(2)
        with pytest.raises(BusyError):
            manager.request('b', 'predict', {})
    finally:
        resume.set()
        thread.join()
        manager.stop_all()


def test_method_change_restarts_the_service(manager):
    first = manager.request('a', 'predict', {})
    second = manager.request('a', 'enable', {}, info={'stereoMethod': 'foundation'})
    assert second['_session']['generation'] > first['_session']['generation']
    third = manager.request('a', 'predict', {})
    assert third['_session'] == second['_session']


def test_a_service_that_exits_on_startup_is_reported_at_once():
    process = InteractiveProcess(
        [sys.executable, '-c', 'import sys; sys.stderr.write("no gpu\\n"); sys.exit(2)'],
        ready_timeout=30,
    )
    began = time.monotonic()
    with pytest.raises(ServiceError, match='exited on startup.*no gpu'):
        process.start()
    assert time.monotonic() - began < 10


def test_a_request_for_a_starting_session_waits_for_it():
    starting = threading.Event()
    resume = threading.Event()

    def slow_spawn(info):
        starting.set()
        assert resume.wait(5)
        return spawn(info)

    manager = SessionManager(slow_spawn, max_sessions=1, max_inflight=2, queue_timeout=5)
    thread = threading.Thread(target=manager.request, args=('a', 'predict', {}))
    thread.start()
    try:
        assert starting.wait(2)
        threading.Timer(0.2, resume.set).start()
        assert manager.request('a', 'predict', {})['success'] is True
    finally:
        resume.set()
        thread.join()
        manager.stop_all()


def test_dropping_a_busy_session_waits_for_its_request():
    manager = SessionManager(spawn, max_sessions=2, max_inflight=2)
    results = []
    thread = threading.Thread(
        target=lambda: results.append(manager.request('a', 'sleep', {'seconds': 0.5}))
    )
    try:
        manager.request('a', 'predict', {})
        thread.start()
        time.sleep(0.2)
        manager.drop('a')
        thread.join()
        assert results[0]['slept'] is True
        assert manager.status()['sessions'] == []
    finally:
        manager.stop_all()


def test_old_events_are_dropped_without_renumbering_the_rest(manager):
    manager.request('a', 'predict', {})
    process = manager._sessions['a'].process
    process.events = type(process.events)(maxlen=2)
    for _ in range(3):
        manager.request('a', 'set_frame', {})
    time.sleep(0.3)
    assert manager.events('a', 0)['next'] == 3
    assert len(manager.events('a', 0)['events']) == 2
    assert len(manager.events('a', 2)['events']) == 1
    assert manager.events('a', 3)['events'] == []


def test_sessions_name_the_broker_run_they_belong_to(manager):
    other = SessionManager(spawn)
    try:
        mine = manager.request('a', 'predict', {})['_session']
        theirs = other.request('a', 'predict', {})['_session']
        assert mine['generation'] == theirs['generation']
        assert mine['boot'] != theirs['boot']
    finally:
        other.stop_all()


def test_the_service_runs_outside_the_broker_venv(monkeypatch):
    from dive_interactive.broker import Launcher

    monkeypatch.setenv('VIRTUAL_ENV', '/opt/dive/local/venv')
    monkeypatch.setenv('PATH', '/opt/dive/local/venv/bin:/usr/bin')
    env = Launcher().spawn({}).env
    assert 'VIRTUAL_ENV' not in env
    assert '/opt/dive/local/venv/bin' not in env['PATH']
