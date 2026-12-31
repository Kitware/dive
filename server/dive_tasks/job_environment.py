"""Keep the worker's credentials away from the programs that jobs run."""

import ctypes
import os
import re
import sys
from typing import Dict, Mapping, Optional

PR_SET_DUMPABLE = 4

_SERVICE_SETTING = re.compile(r'^(GIRDER|RABBITMQ|CELERY|DIVE|WATCHTOWER)_')
_SECRET_NAME = re.compile(r'PASS(WORD|WD)?(_|$)|TOKEN|SECRET|CREDENTIAL|API_?KEY', re.IGNORECASE)
_URL_WITH_PASSWORD = re.compile(r'://[^/@\s]*:[^/@\s]*@')


def job_environment(env: Optional[Mapping[str, str]] = None) -> Dict[str, str]:
    """
    Copy an environment without the settings and credentials of DIVE's own services.

    A pipeline can be a user's upload, and model files can run code when they load.
    """
    return {
        name: value
        for name, value in (os.environ if env is None else env).items()
        if not (
            _SERVICE_SETTING.search(name)
            or _SECRET_NAME.search(name)
            or _URL_WITH_PASSWORD.search(value)
        )
    }


def hide_process_from_jobs() -> None:
    """
    Stop jobs from reading this process's environment and memory through /proc.

    Jobs run as the same user as the worker, so leaving credentials out of their environment is
    not enough. The Celery pool is forked and inherits this; programs that jobs start do not.
    """
    if not sys.platform.startswith('linux'):
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), 'Could not protect the worker process')
