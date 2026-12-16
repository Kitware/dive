import os
import subprocess
import sys
import time

import pytest

from dive_tasks.run_training import training_result_paths, wait_for_training_monitor
from dive_utils import is_valid_email


def test_training_result_paths_skip_monitor_files(tmp_path):
    for name in ('detector.pipe', 'train.log', 'train.log.old', 'monitor.json', 'monitor.pid'):
        (tmp_path / name).write_text('x')
    (tmp_path / 'monitor_status.log').write_text('x')
    (tmp_path / 'models').mkdir()
    assert [p.name for p in training_result_paths(tmp_path)] == ['detector.pipe', 'models']


def test_wait_returns_without_a_monitor(tmp_path):
    start = time.monotonic()
    wait_for_training_monitor(tmp_path, timeout=5)
    assert time.monotonic() - start < 1


def test_wait_returns_for_a_dead_monitor_pid(tmp_path):
    proc = subprocess.Popen([sys.executable, '-c', 'pass'])
    proc.wait()
    (tmp_path / 'monitor.pid').write_text(f'{proc.pid}\n')
    start = time.monotonic()
    wait_for_training_monitor(tmp_path, timeout=5)
    assert time.monotonic() - start < 1


def test_wait_ends_when_the_monitor_removes_its_pid_file(tmp_path):
    pid_file = tmp_path / 'monitor.pid'
    pid_file.write_text(f'{os.getpid()}\n')
    remover = subprocess.Popen(
        [
            sys.executable,
            '-c',
            'import os, sys, time; time.sleep(1); os.remove(sys.argv[1])',
            pid_file,
        ]
    )
    start = time.monotonic()
    wait_for_training_monitor(tmp_path, timeout=20)
    remover.wait()
    assert 0.5 < time.monotonic() - start < 10


def test_wait_gives_up_on_a_monitor_that_keeps_running(tmp_path):
    (tmp_path / 'monitor.pid').write_text(f'{os.getpid()}\n')
    start = time.monotonic()
    wait_for_training_monitor(tmp_path, timeout=1)
    assert 1 <= time.monotonic() - start < 5


@pytest.mark.parametrize(
    'address,valid',
    [
        ('user@example.org', True),
        ('reports+weekly@example.co.uk', True),
        ('user@example', False),
        ('two words@example.org', False),
        ('-x@example.org', False),
        ('a@b.c\nd@e.f', False),
    ],
)
def test_is_valid_email(address, valid):
    assert is_valid_email(address) is valid
