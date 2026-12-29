"""A private worker's RabbitMQ account reaches its own user's queues and nothing else."""

import re
from types import SimpleNamespace
from unittest.mock import MagicMock

from girder_worker.utils import JobStatus
from kombu.pidbox import Mailbox
import pytest

from dive_utils.private_queue import (
    private_control_exchange,
    private_queue_name,
    private_queue_permissions,
)
from rabbitmq_user_queues import cancel, views
from rabbitmq_user_queues.constants import UserQueueMarker


def names(login, host='celery@0123abcdef.local'):
    """Every exchange and queue Celery uses for the login's worker."""
    mailbox = Mailbox(private_control_exchange(login), type='fanout')
    return [
        private_queue_name(login),
        mailbox.exchange.name,
        mailbox.reply_exchange.name,
        mailbox.reply_queue.name,
        mailbox.get_queue(host).name,
    ]


def allowed(login, name):
    return re.search(private_queue_permissions(login), name) is not None


LOGINS = ['abcd', 'a.cd', 'x.abcd', 'abcd.x', 'reply.abcd', 'a-cd', 'control', 'celery']


@pytest.mark.parametrize('login', LOGINS)
def test_a_worker_reaches_all_of_its_own_names(login):
    assert [name for name in names(login) if not allowed(login, name)] == []


@pytest.mark.parametrize('login', LOGINS)
def test_a_user_reaches_no_name_of_another_user(login):
    others = [name for other in LOGINS if other != login for name in names(other)]
    assert [name for name in others if allowed(login, name)] == []


@pytest.mark.parametrize('login', LOGINS)
def test_a_user_reaches_no_shared_name(login):
    shared = ['', 'amq.default', 'celery', 'pipelines', 'training', 'local', 'celeryev']
    mailbox = Mailbox('celery', type='fanout')
    shared += [
        mailbox.exchange.name,
        mailbox.reply_exchange.name,
        mailbox.reply_queue.name,
        mailbox.get_queue('celery@0123abcdef').name,
    ]
    assert [name for name in shared if allowed(login, name)] == []


@pytest.fixture
def rabbit(monkeypatch):
    client = MagicMock()
    monkeypatch.setattr(views, 'get_client', lambda settings: client)
    return client


def test_existing_accounts_get_the_current_permissions(rabbit, monkeypatch):
    users = [
        {'login': 'abcd', UserQueueMarker: {'username': 'g-default-abcd', 'password': 'p'}},
        {'login': 'broken', UserQueueMarker: None},
        {'login': 'x.abcd', UserQueueMarker: {'username': 'g-default-x.abcd', 'password': 'p'}},
    ]
    monkeypatch.setattr(views, 'User', lambda: SimpleNamespace(find=lambda query: users))
    assert views.refresh_all_permissions() == 2
    for login in ('abcd', 'x.abcd'):
        pattern = private_queue_permissions(login)
        rabbit.set_vhost_permissions.assert_any_call(
            'default', f'g-default-{login}', pattern, pattern, pattern
        )


@pytest.fixture
def revoked(monkeypatch):
    calls = []
    monkeypatch.setattr(cancel, 'revoke_private_task', lambda *args: calls.append(args))
    monkeypatch.setattr(
        cancel, 'User', lambda: SimpleNamespace(load=lambda _id, force: {'login': 'abcd'})
    )
    return calls


@pytest.mark.parametrize(
    'job_type,status,expected',
    [
        ('private', JobStatus.CANCELING, [('abcd', 'task')]),
        ('private', JobStatus.CANCELED, [('abcd', 'task')]),
        ('private', JobStatus.RUNNING, []),
        ('pipelines', JobStatus.CANCELING, []),
    ],
)
def test_only_canceled_private_jobs_are_revoked(revoked, job_type, status, expected):
    job = {'_id': 'j', 'type': job_type, 'status': status, 'celeryTaskId': 'task', 'userId': 'u'}
    cancel.revoke_canceled_private_job(SimpleNamespace(info={'job': job}))
    assert revoked == expected
