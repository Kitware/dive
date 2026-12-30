import os
import signal
import threading
import time
from unittest.mock import MagicMock, PropertyMock

from girder_worker.utils import JobStatus
import pytest

from dive_tasks import utils
from dive_tasks.utils import CanceledError, describe_exit, stream_subprocess


def run_command(args):
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None
    return stream_subprocess(task, {}, manager, {'args': args})


def test_describe_exit_names_the_signal():
    described = describe_exit(-signal.SIGKILL)
    assert 'SIGKILL' in described
    assert '9' in described


def test_describe_exit_reports_the_status_code():
    assert 'status code 3' in describe_exit(3)


def test_signal_killed_subprocess_raises():
    """
    A pipeline killed by a signal must not be reported as successful.

    Popen surfaces a kill as a negative return code, so an OOM-killed pipeline
    exits -9.  Callers upload and ingest the pipeline's output file on success,
    so treating this as success overwrites annotations with a partial result.
    """
    with pytest.raises(RuntimeError, match='SIGKILL'):
        run_command(['bash', '-c', 'kill -9 $$'])


def test_nonzero_exit_raises():
    with pytest.raises(RuntimeError, match='status code 3'):
        run_command(['bash', '-c', 'exit 3'])


def test_successful_exit_returns_normally():
    assert run_command(['bash', '-c', 'exit 0']) == ""


def test_logs_shell_command_string_not_character_list():
    """Training/pipeline jobs pass a shell string; list(str) must not log chars."""
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None
    cmd = 'exit 0'
    stream_subprocess(
        task,
        {},
        manager,
        {'args': cmd, 'shell': True, 'executable': '/bin/bash'},
    )
    written = ''.join(str(c.args[0]) for c in manager.write.call_args_list)
    assert f'Running command: {cmd}' in written
    assert "['e', 'x', 'i', 't'" not in written


def test_cancel_kills_process_group_and_raises_canceled(monkeypatch):
    """
    Cancel must kill shell descendants, not only the shell PID.

    Long VIAME jobs use shell=True. If only the shell is signaled, children
    keep stdout open and stream_subprocess blocks forever in CANCELING.
    """
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.05)
    monkeypatch.setattr(utils, 'CANCEL_TERM_GRACE_SECONDS', 0.5)

    # Background child keeps writing; shell waits on it. Without process-group
    # kill this hangs on readline after the shell alone is killed.
    script = r"""
python3 -c "
import sys, time
while True:
    print('tick', flush=True)
    time.sleep(0.05)
" &
wait
"""
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None

    def flip_cancel(*_args, **_kwargs):
        return JobStatus.CANCELING

    # First status refresh arms cancel so the monitor notices quickly.
    manager.refreshStatus.side_effect = flip_cancel

    start = time.monotonic()
    with pytest.raises(CanceledError, match='canceled'):
        stream_subprocess(
            task,
            {},
            manager,
            {
                'args': script,
                'shell': True,
                'executable': '/bin/bash',
            },
        )
    elapsed = time.monotonic() - start

    manager.updateStatus.assert_called_with(JobStatus.CANCELED)
    # Must finish promptly; a hang here is the production failure mode.
    assert elapsed < 10


def test_cancel_does_not_need_the_message_broker(monkeypatch):
    """Asking it can block or fail for as long as the broker is unreachable."""
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.05)
    monkeypatch.setattr(utils, 'CANCEL_TERM_GRACE_SECONDS', 0.5)

    task = MagicMock()
    broker = PropertyMock(side_effect=OSError('broker unreachable'))
    type(task).canceled = broker
    manager = MagicMock()
    manager.refreshStatus.return_value = JobStatus.CANCELING

    with pytest.raises(CanceledError, match='canceled'):
        stream_subprocess(
            task,
            {},
            manager,
            {
                'args': 'while true; do echo tick; sleep 0.05; done',
                'shell': True,
                'executable': '/bin/bash',
            },
        )

    manager.updateStatus.assert_called_with(JobStatus.CANCELED)
    broker.assert_not_called()


def test_abort_event_kills_process_and_raises(monkeypatch):
    """External abort (e.g. lost GPU lease) must stop the process group."""
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.05)
    monkeypatch.setattr(utils, 'CANCEL_TERM_GRACE_SECONDS', 0.5)

    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None
    abort_event = threading.Event()

    def arm_abort(*_args, **_kwargs):
        abort_event.set()

    manager.refreshStatus.side_effect = arm_abort

    start = time.monotonic()
    with pytest.raises(RuntimeError, match='GPU memory lease'):
        stream_subprocess(
            task,
            {},
            manager,
            {
                'args': 'while true; do echo tick; sleep 0.05; done',
                'shell': True,
                'executable': '/bin/bash',
            },
            abort_event=abort_event,
            abort_message='GPU memory lease was lost',
        )
    assert time.monotonic() - start < 10
    manager.updateStatus.assert_not_called()


def test_normal_exit_with_abort_event_returns_promptly(monkeypatch):
    """An unset abort_event must not delay return after the process exits."""
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 30)
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None

    start = time.monotonic()
    stream_subprocess(
        task,
        {},
        manager,
        {'args': 'echo done', 'shell': True, 'executable': '/bin/bash'},
        abort_event=threading.Event(),
    )
    assert time.monotonic() - start < 3


def test_gpu_slot_cancel_check_sees_canceling_status(monkeypatch):
    manager = MagicMock()
    manager.refreshStatus.return_value = JobStatus.CANCELING
    check = utils.gpu_slot_cancel_check(manager)
    assert check() is True
    manager.updateStatus.assert_called_with(JobStatus.CANCELED)


def _written(manager) -> str:
    """Logged text after the 'Running command' line."""
    return ''.join(str(c.args[0]) for c in manager.write.call_args_list[1:])


def _quiet_manager():
    manager = MagicMock()
    manager.status = None
    manager._buf = b''
    return manager


def test_stderr_is_streamed_into_the_job_log():
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False
    stream_subprocess(task, {}, manager, {'args': ['bash', '-c', 'echo out; echo err >&2']})
    written = _written(manager)
    assert 'out\n' in written
    assert 'err\n' in written


def test_log_stderr_false_keeps_stderr_out_of_the_log():
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False
    stdout, stderr = stream_subprocess(
        task,
        {},
        manager,
        {'args': ['bash', '-c', 'echo out; echo err >&2']},
        keep_stdout=True,
        keep_stderr=True,
        log_stderr=False,
    )
    assert stdout == 'out\n'
    assert stderr == 'err\n'
    assert 'err' not in _written(manager)


def test_failure_message_carries_only_the_stderr_tail(monkeypatch):
    monkeypatch.setattr(utils, 'ERROR_STDERR_TAIL_LINES', 2)
    with pytest.raises(RuntimeError) as info:
        run_command(['bash', '-c', 'for i in 1 2 3 4 5; do echo line$i >&2; done; exit 1'])
    assert 'line4' in str(info.value)
    assert 'line5' in str(info.value)
    assert 'line1' not in str(info.value)


def test_carriage_return_progress_is_throttled(monkeypatch):
    monkeypatch.setattr(utils, 'PROGRESS_LOG_INTERVAL_SECONDS', 3600)
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False
    stream_subprocess(
        task,
        {},
        manager,
        {'args': ['bash', '-c', r'printf "a 1%%\rb 50%%\rc 99%%\rd 100%%\n" >&2']},
    )
    written = _written(manager)
    assert 'a 1%\n' in written
    assert 'b 50%' not in written
    assert 'c 99%' not in written
    assert 'd 100%\n' in written


def test_crlf_split_across_reads_is_one_line():
    lines = utils._OutputLines()
    emitted = [
        text
        for chunk in (b'one\r', b'\ntwo\n', b'')
        for text, held in lines.feed(chunk)
        if not held
    ]
    assert emitted == ['one\n', 'two\n']


def test_quiet_subprocess_output_is_flushed_without_more_writes():
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False

    def write(message, forceFlush=False):
        manager._buf += message.encode() if isinstance(message, str) else message

    def flush():
        manager._buf = b''

    manager.write.side_effect = write
    manager._flush.side_effect = flush
    stream_subprocess(task, {}, manager, {'args': ['bash', '-c', 'echo early; sleep 2.5']})
    assert manager._flush.call_count >= 2


def test_subprocess_gets_unbuffered_python():
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False
    stdout = stream_subprocess(
        task,
        {},
        manager,
        {'args': ['bash', '-c', 'echo "$PYTHONUNBUFFERED"'], 'env': {'PATH': '/usr/bin:/bin'}},
        keep_stdout=True,
    )
    assert stdout == '1\n'


def test_log_failure_kills_the_subprocess(tmp_path):
    marker = tmp_path / 'still-running'
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False

    def write(message, forceFlush=False):
        if 'tick' in message:
            raise ConnectionError('girder unreachable')

    manager.write.side_effect = write
    with pytest.raises(ConnectionError):
        stream_subprocess(
            task,
            {},
            manager,
            {
                'args': f'echo tick; sleep 2; touch {marker}',
                'shell': True,
                'executable': '/bin/bash',
            },
        )
    time.sleep(3)
    assert not marker.exists()


def test_cancel_monitor_survives_status_poll_errors(monkeypatch):
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.05)
    monkeypatch.setattr(utils, 'CANCEL_TERM_GRACE_SECONDS', 0.5)
    task = MagicMock()
    task.canceled = False
    manager = _quiet_manager()
    calls = {'n': 0}

    def refresh(*_args, **_kwargs):
        calls['n'] += 1
        if calls['n'] < 3:
            raise ValueError('bad gateway')
        return JobStatus.CANCELING

    manager.refreshStatus.side_effect = refresh
    with pytest.raises(CanceledError):
        stream_subprocess(
            task,
            {},
            manager,
            {'args': 'while true; do sleep 0.05; done', 'shell': True, 'executable': '/bin/bash'},
        )


def test_orphan_holding_the_pipes_does_not_hang_and_is_killed(monkeypatch, tmp_path):
    monkeypatch.setattr(utils, 'POST_EXIT_DRAIN_SECONDS', 0.5)
    pid_file = tmp_path / 'orphan.pid'
    start = time.monotonic()
    run_command(['bash', '-c', f'sleep 30 & echo $! > {pid_file}; exit 0'])
    assert time.monotonic() - start < 10
    time.sleep(0.2)
    with pytest.raises(ProcessLookupError):
        os.kill(int(pid_file.read_text()), 0)


def test_descendant_in_another_session_does_not_hang(monkeypatch, tmp_path):
    monkeypatch.setattr(utils, 'POST_EXIT_DRAIN_SECONDS', 0.5)
    pid_file = tmp_path / 'escaped.pid'
    start = time.monotonic()
    run_command(['bash', '-c', f'setsid sleep 30 & echo $! > {pid_file}; exit 0'])
    assert time.monotonic() - start < 10
    os.kill(int(pid_file.read_text()), signal.SIGKILL)


def test_last_progress_redraw_is_logged_when_output_goes_quiet(monkeypatch):
    monkeypatch.setattr(utils, 'PROGRESS_LOG_INTERVAL_SECONDS', 3600)
    monkeypatch.setattr(utils, 'IDLE_LOG_FLUSH_SECONDS', 0.2)
    manager = _quiet_manager()
    task = MagicMock()
    task.canceled = False
    stream_subprocess(
        task,
        {},
        manager,
        {'args': ['bash', '-c', r'printf "a 1%%\rb 50%%\rc 99%%\r" >&2; sleep 1; echo end']},
    )
    written = _written(manager)
    assert 'b 50%' not in written
    assert written.index('c 99%\n') < written.index('end\n')
    assert written.count('c 99%') == 1


def test_noisy_orphan_cannot_extend_drain_deadline(monkeypatch):
    monkeypatch.setattr(utils, 'POST_EXIT_DRAIN_SECONDS', 0.15)
    monkeypatch.setattr(utils, 'IDLE_LOG_FLUSH_SECONDS', 0.05)
    start = time.monotonic()
    run_command(['bash', '-c', '(for i in {1..150}; do echo tick; sleep .02; done) & exit 0'])
    assert time.monotonic() - start < 2


def test_poll_callback_can_end_the_subprocess_cleanly(monkeypatch, tmp_path):
    """
    Training relays a stop request by writing a file the trainer watches for.

    The callback runs on the cancel poll; the process then exits by itself and
    the run counts as a success, so its output is still collected.
    """
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.1)
    stop_file = tmp_path / 'stop_training'
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None
    stream_subprocess(
        task,
        {},
        manager,
        {'args': ['bash', '-c', f'until [ -e {stop_file} ]; do sleep 0.1; done']},
        poll_callback=stop_file.touch,
    )
    assert stop_file.exists()


def _run_with_poll(monkeypatch, poll, seconds):
    """Run a sleeping process and return what was written to the job log, by thread."""
    monkeypatch.setattr(utils, 'CANCEL_MONITOR_INTERVAL', 0.1)
    task = MagicMock()
    task.canceled = False
    manager = MagicMock()
    manager.status = None
    written = []
    manager.write.side_effect = lambda text, **_kwargs: written.append(
        (threading.current_thread(), text)
    )
    stream_subprocess(
        task, {}, manager, {'args': ['bash', '-c', f'sleep {seconds}']}, poll_callback=poll
    )
    return written


def test_poll_callback_failures_are_logged_once_and_do_not_stop_the_run(monkeypatch):
    calls = []

    def poll():
        calls.append(1)
        if len(calls) <= 3:
            raise RuntimeError('server unreachable')

    text = ''.join(line for _thread, line in _run_with_poll(monkeypatch, poll, 1))
    assert len(calls) > 3
    assert text.count('server unreachable') == 1
    assert text.count('working again') == 1


def test_poll_callback_messages_are_logged_by_the_main_thread(monkeypatch):
    """The job manager's log buffer is not thread safe."""
    messages = ['Stop requested\n']
    written = _run_with_poll(monkeypatch, lambda: messages.pop() if messages else None, 0.5)
    assert [t for t, line in written if line == 'Stop requested\n'] == [threading.current_thread()]
