"""
Keep task messages to plain data.

girder_worker sends task arguments with jsonpickle and, by default, also accepts pickle and
YAML. Loading any of these can run code chosen by whoever wrote the message, so anyone who could
write to the broker could run code in every worker.

``restrict_message_formats`` limits every process that uses the girder_worker app to JSON, and
to the jsonpickle tags that stand for plain data. The format itself is unchanged, so messages
queued by an older server still load.
"""

import json
import sys
from types import SimpleNamespace
from typing import Any

import jsonpickle
from jsonpickle import tags

ACCEPT_CONTENT = ['json', 'girder_io']

PLAIN_TAGS = frozenset({tags.TUPLE, tags.SET, tags.ID, tags.B64})
TAG_PREFIX = 'py/'
OBJECT_ID = 'bson.objectid.ObjectId'


class UnsafeMessageError(ValueError):
    """A task message holds something other than plain data."""


def _is_object_id(value: dict) -> bool:
    """An ObjectId, the one class that DIVE has sent as a task argument."""
    if set(value) != {tags.OBJECT, tags.STATE} or value[tags.OBJECT] != OBJECT_ID:
        return False
    state = value[tags.STATE]
    return isinstance(state, dict) and set(state) == {tags.B64} and isinstance(state[tags.B64], str)


def check_plain(value: Any) -> None:
    """Raise if a jsonpickle document would restore anything but plain data."""
    if isinstance(value, list):
        for item in value:
            check_plain(item)
    elif isinstance(value, dict) and not _is_object_id(value):
        for key, item in value.items():
            if key.startswith(TAG_PREFIX) and key not in PLAIN_TAGS:
                raise UnsafeMessageError(f'Task messages cannot contain {key!r}')
            # A key that is not a string is a jsonpickle document of its own
            if key.startswith(tags.JSON_KEY):
                check_plain(json.loads(key[len(tags.JSON_KEY) :]))
            check_plain(item)


class PlainUnpickler(jsonpickle.unpickler.Unpickler):
    """Used by girder_worker for the ``girder_result_hooks`` message header."""

    def restore(self, obj, *args, **kwargs):
        check_plain(obj)
        return super().restore(obj, *args, **kwargs)


def encode(data: Any, **kwargs) -> str:
    """Fail at the sender, instead of queueing a message that no worker would load."""
    encoded = jsonpickle.encode(data, **kwargs)
    check_plain(json.loads(encoded))
    return encoded


def decode(data: str, keys: bool = True) -> Any:
    # Restore the document that was checked, rather than parsing the text a second time
    return PlainUnpickler(keys=keys).restore(json.loads(data))


def restrict_message_formats() -> None:
    """
    Apply the limits to the girder_worker app.

    Runs while the app loads its plugins, before it reads ``girder_worker.celeryconfig``.
    """
    from girder_worker import celeryconfig

    celeryconfig.accept_content = list(ACCEPT_CONTENT)

    app_module = sys.modules.get('girder_worker.app')
    if app_module is None:
        from girder_worker import app as app_module
    # The only names girder_worker.app uses from jsonpickle
    app_module.jsonpickle = SimpleNamespace(
        encode=encode,
        decode=decode,
        pickler=jsonpickle.pickler,
        unpickler=SimpleNamespace(Unpickler=PlainUnpickler),
    )
