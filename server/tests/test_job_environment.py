"""Jobs do not get the worker's credentials."""

import os
import subprocess
import sys

import pytest

from dive_tasks.job_environment import job_environment
from dive_tasks.viame_config import get_gpu_environment

SECRETS = {
    'GIRDER_WORKER_BROKER': 'amqp://dive:hidden@rabbit/default',
    'GIRDER_NOTIFICATION_REDIS_URL': 'redis://:hidden@redis:6379',
    'CELERY_BROKER_URL': 'amqp://dive:hidden@rabbit/default',
    'DIVE_USERNAME': 'someone',
    'DIVE_PASSWORD': 'hidden',
    'REDIS_PASSWORD': 'hidden',
    'AWS_SECRET_ACCESS_KEY': 'hidden',
    'HF_TOKEN': 'hidden',
    'SOME_SERVICE': 'https://user:hidden@example.com/',
}
NEEDED = {
    'PATH': '/usr/bin:/bin',
    'LD_LIBRARY_PATH': '/usr/local/cuda/lib64',
    'CUDA_VISIBLE_DEVICES': '0',
    'NVIDIA_VISIBLE_DEVICES': 'all',
    'KWIVER_DEFAULT_LOG_LEVEL': 'warn',
    'VIAME_INSTALL': '/opt/noaa/viame',
    'OMP_NUM_THREADS': '4',
    'http_proxy': 'http://proxy:3128',
}


def test_only_credentials_are_removed():
    assert job_environment({**SECRETS, **NEEDED}) == NEEDED


def test_gpu_environment_has_no_credentials(monkeypatch):
    for name, value in SECRETS.items():
        monkeypatch.setenv(name, value)
    assert not set(SECRETS) & set(get_gpu_environment())


@pytest.mark.skipif(
    not sys.platform.startswith('linux') or os.geteuid() == 0, reason='Needs /proc, not as root'
)
def test_a_job_cannot_read_the_workers_environment():
    read_parent = 'import os; open(f"/proc/{os.getppid()}/environ").read()'
    worker = (
        'import subprocess, sys\n'
        'from dive_tasks.job_environment import hide_process_from_jobs\n'
        f'job = [sys.executable, "-c", {read_parent!r}]\n'
        'before = subprocess.run(job, stderr=subprocess.DEVNULL).returncode\n'
        'hide_process_from_jobs()\n'
        'after = subprocess.run(job, capture_output=True, text=True)\n'
        'print(before, "PermissionError" in after.stderr)\n'
    )
    result = subprocess.run(
        [sys.executable, '-c', worker], capture_output=True, text=True, timeout=60
    )
    assert result.stdout.split() == ['0', 'True'], result.stderr
