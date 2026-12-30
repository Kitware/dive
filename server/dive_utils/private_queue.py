"""
RabbitMQ names a user's standalone worker uses, and the permissions that confine it to them.

Every private worker shares one vhost with the DIVE workers, so the permission patterns
are what keep each user to their own queues and Celery control channel.
"""

import re


def private_queue_name(login: str) -> str:
    return f'{login}@private'


def private_control_exchange(login: str) -> str:
    """
    Celery ``control_exchange`` of a user's own workers.

    Celery puts host names and ids in front of this name, separated by a dot, and a login
    may contain dots too. A login cannot contain ``@``, so the leading one marks where the
    login starts: ``x.abcd`` never gets a name that matches ``abcd``.
    """
    return f'@{login}@control'


def private_queue_permissions(login: str) -> str:
    """
    Pattern for the exchanges and queues a user may configure, read and write.

    Covers the ``<login>@<name>`` queues, and for the control channel ``<control>.pidbox``,
    ``reply.<control>.pidbox``, ``<id>.reply.<control>.pidbox`` and
    ``celery@<host>.<control>.pidbox``.
    """
    queue = f'{re.escape(login)}@[a-zA-Z0-9]+'
    control = rf'(.+\.)?{re.escape(private_control_exchange(login))}\.pidbox'
    return f'^({queue}|{control})$'
