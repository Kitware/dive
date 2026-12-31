"""Task messages hold plain data only, whoever wrote them."""

from datetime import datetime
import json

from bson import ObjectId
from girder_worker.app import app, gw_task_prerun
from girder_worker.utils.transform import ResultTransform
import jsonpickle
from kombu.exceptions import ContentDisallowed
from kombu.serialization import dumps, loads, prepare_accept_content
import pytest

from dive_tasks.message_format import PlainUnpickler, UnsafeMessageError, decode


def body(**kwargs):
    """The message body Celery sends for a task."""
    return ((), kwargs, {'callbacks': None, 'errbacks': None, 'chain': None, 'chord': None})


@pytest.fixture
def call(tmp_path):
    """A jsonpickle document that creates a file when it is restored."""
    target = tmp_path / 'called'
    document = {'py/reduce': [{'py/function': 'os.mkdir'}, {'py/tuple': [str(target)]}]}
    return document, target


def test_plain_arguments_round_trip():
    shared = {'pair': (1, 2), 'names': {'a'}}
    message = body(first=shared, second=shared, by_frame={3: 'x'}, folder=ObjectId())
    content_type, encoding, payload = dumps(message, serializer='girder_io')
    accept = prepare_accept_content(app.conf.accept_content)
    assert loads(payload, content_type, encoding, accept=accept) == message


def test_messages_of_an_older_server_still_load():
    message = body(params={'pair': (1, 2)}, folderId=ObjectId())
    assert decode(jsonpickle.encode(message, keys=True)) == message


def test_the_document_would_run_code_in_plain_jsonpickle(call):
    document, target = call
    jsonpickle.decode(json.dumps(document), keys=True)
    assert target.exists()


@pytest.mark.parametrize(
    'wrap',
    [
        lambda document: document,
        lambda document: {'py/tuple': [[], {'params': {'deep': [document]}}]},
        lambda document: {'json://' + json.dumps(document): 1},
        lambda document: {'py/object': 'bson.objectid.ObjectId', 'py/state': document},
    ],
)
def test_a_message_cannot_run_code(call, wrap):
    document, target = call
    accept = prepare_accept_content(app.conf.accept_content)
    with pytest.raises(Exception, match='Task messages cannot contain'):
        loads(json.dumps(wrap(document)), 'application/json', 'utf-8', accept=accept)
    assert not target.exists()


@pytest.mark.parametrize('serializer', ['pickle', 'yaml'])
def test_other_formats_are_refused(serializer):
    # The app as the localworker service runs it, without dive_tasks.celeryconfig
    accept = prepare_accept_content(app.conf.accept_content)
    content_type, encoding, payload = dumps({'a': 1}, serializer=serializer)
    with pytest.raises(ContentDisallowed):
        loads(payload, content_type, encoding, accept=accept)


def test_request_parameters_cannot_carry_tags(call):
    # Depending on its version, jsonpickle leaves these keys out or escapes them
    document, target = call
    message = body(params={'kwiver_params': {**document, 'scale': 2}})
    content_type, encoding, payload = dumps(message, serializer='girder_io')
    restored = loads(payload, content_type, encoding)
    assert restored[1]['params']['kwiver_params']['scale'] == 2
    assert not target.exists()


def test_an_argument_that_no_worker_would_load_is_not_sent():
    with pytest.raises(Exception, match='Task messages cannot contain'):
        dumps(body(when=datetime.now()), serializer='girder_io')


def test_result_hooks_header_cannot_run_code(call):
    document, target = call

    class Request:
        headers: dict = {}
        jobInfoSpec = None
        girder_result_hooks = [document]

    class FakeTask:
        name = 'dive_tasks.fake'
        request = Request()

    with pytest.raises(UnsafeMessageError):
        PlainUnpickler().restore(document)
    try:
        gw_task_prerun(task=FakeTask(), sender=FakeTask())
    except Exception:  # noqa: B902 - how it is refused does not matter, only that it is
        pass
    assert not target.exists()
    assert not isinstance(FakeTask.request.girder_result_hooks[0], ResultTransform)
