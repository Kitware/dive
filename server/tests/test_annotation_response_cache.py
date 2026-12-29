import gzip
import json
from unittest.mock import MagicMock, patch

from dive_server import crud_annotation
from dive_server.annotation_response_cache import ResponseCache, encode_json_gzip


def test_encode_json_gzip_round_trips():
    docs = [{'id': 1, 'confidencePairs': [['fish', 0.5]]}, {'id': 2}]
    assert json.loads(gzip.decompress(encode_json_gzip(iter(docs)))) == docs


def test_cache_reuses_a_body_and_evicts_least_recently_used():
    cache = ResponseCache(max_bytes=10)
    create = MagicMock(side_effect=[b'aaaa', b'bbbb', b'cccc', b'aaaa'])

    assert cache.get_or_create('a', lambda: create()) == b'aaaa'
    assert cache.get_or_create('b', lambda: create()) == b'bbbb'
    # A hit builds nothing and makes 'a' the most recently used.
    assert cache.get_or_create('a', lambda: create()) == b'aaaa'
    assert create.call_count == 2
    # 12 bytes would exceed the limit, so 'b' (least recently used) goes.
    assert cache.get_or_create('c', lambda: create()) == b'cccc'
    assert cache.get_or_create('a', lambda: create()) == b'aaaa'
    assert create.call_count == 3
    assert cache.get_or_create('b', lambda: b'bbbb') == b'bbbb'


def test_cache_does_not_keep_a_body_larger_than_the_limit():
    cache = ResponseCache(max_bytes=3)
    create = MagicMock(return_value=b'too big')
    cache.get_or_create('a', create)
    cache.get_or_create('a', create)
    assert create.call_count == 2


def _model(name, docs_by_revision):
    model = MagicMock()
    model.name = name
    model.list.side_effect = lambda dsFolder, revision, set: iter(docs_by_revision[revision])
    return model


@patch('dive_server.crud_annotation.annotation_response_cache', ResponseCache(1 << 20))
@patch('dive_server.crud_annotation.RevisionLogItem')
def test_list_is_read_at_the_head_entry_and_keyed_on_its_id(revision_log):
    folder = {'_id': 'dataset'}
    model = _model('trackItem', {3: [{'id': 1}], 4: [{'id': 2}]})

    revision_log.return_value.entry.return_value = {'revision': 3, '_id': 'log-3'}
    first = crud_annotation.annotation_list_gzip(model, folder)
    assert json.loads(gzip.decompress(first)) == [{'id': 1}]
    # The list is read at the revision the key names, even if a save lands meanwhile.
    model.list.assert_called_with(folder, revision=3, set=None)
    crud_annotation.annotation_list_gzip(model, folder)
    assert model.list.call_count == 1

    # A rollback can issue revision 3 again under a new log entry: no stale body.
    revision_log.return_value.entry.return_value = {'revision': 3, '_id': 'log-3-again'}
    crud_annotation.annotation_list_gzip(model, folder)
    assert model.list.call_count == 2

    revision_log.return_value.entry.return_value = {'revision': 4, '_id': 'log-4'}
    assert json.loads(gzip.decompress(crud_annotation.annotation_list_gzip(model, folder))) == [
        {'id': 2}
    ]


@patch('dive_server.crud_annotation.annotation_response_cache')
@patch('dive_server.crud_annotation.RevisionLogItem')
def test_the_empty_revision_is_not_cached(revision_log, cache):
    revision_log.return_value.entry.return_value = None
    model = _model('trackItem', {0: []})
    body = crud_annotation.annotation_list_gzip(model, {'_id': 'dataset'})
    assert json.loads(gzip.decompress(body)) == []
    cache.get_or_create.assert_not_called()
