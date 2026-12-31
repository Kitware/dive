"""Jobs do not get the worker's credentials."""

import os
import subprocess
import sys

import pytest

from dive_tasks import utils
from dive_tasks.gpu_slots import _largest_input_size, _query_gpu_memory
from dive_tasks.job_environment import job_environment
from dive_tasks.multicam_pipeline import extract_video_frames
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


def _extract_frame(tmp_path):
    # The stand-in ffmpeg writes no image, which is reported after it has run
    with pytest.raises(ValueError, match='Could not extract frame'):
        extract_video_frames('video.mp4', [1], 30, tmp_path / 'frames', 'left')


@pytest.mark.parametrize(
    'program, output, start',
    [
        ('nvidia-smi', '3, GPU-1', lambda _: get_gpu_environment()),
        ('nvidia-smi', 'GPU-1, 8192', lambda _: _query_gpu_memory()),
        ('ffprobe', '{}', lambda _: _largest_input_size([('video.mp4', True)], None)),
        ('ffprobe', '', lambda _: utils.ffprobe_supports_option_from_file.__wrapped__()),
        ('ffmpeg', '', _extract_frame),
    ],
)
def test_helper_programs_get_no_credentials(monkeypatch, tmp_path, program, output, start):
    # A process left behind by a job can read the environment of any program the worker starts
    seen = tmp_path / 'environment'
    stand_in = tmp_path / program
    stand_in.write_text(f"#!/bin/sh\nenv > '{seen}'\necho '{output}'\n")
    stand_in.chmod(0o755)
    monkeypatch.setenv('PATH', f'{tmp_path}{os.pathsep}{os.environ["PATH"]}')
    monkeypatch.setenv('WORKER_GPU_UUID', 'GPU-1')
    for name, value in SECRETS.items():
        monkeypatch.setenv(name, value)
    start(tmp_path)
    names = {line.partition('=')[0] for line in seen.read_text().splitlines()}
    assert 'PATH' in names
    assert not set(SECRETS) & names


@pytest.mark.parametrize(
    'gpu_uuid, expected', [('GPU-1', '3'), ('GPU-10', '4'), ('GPU-missing', None), (None, None)]
)
def test_the_configured_gpu_is_selected_by_index(monkeypatch, tmp_path, gpu_uuid, expected):
    stand_in = tmp_path / 'nvidia-smi'
    stand_in.write_text("#!/bin/sh\nprintf '3, GPU-1\\n4, GPU-10\\n'\n")
    stand_in.chmod(0o755)
    monkeypatch.setenv('PATH', f'{tmp_path}{os.pathsep}{os.environ["PATH"]}')
    monkeypatch.delenv('CUDA_VISIBLE_DEVICES', raising=False)
    monkeypatch.delenv('WORKER_GPU_UUID', raising=False)
    if gpu_uuid:
        monkeypatch.setenv('WORKER_GPU_UUID', gpu_uuid)
    assert get_gpu_environment().get('CUDA_VISIBLE_DEVICES') == expected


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
