"""Batch postprocess changes only the marked folders the user may write to."""

from girder.constants import AccessType
import pytest

from dive_server import views_rpc
from dive_utils.constants import MarkForPostProcess

USER = {'_id': 'user'}


def folder(name, level, marked=True, children=()):
    return {
        '_id': name,
        'level': level,
        'meta': {MarkForPostProcess: marked},
        'children': list(children),
    }


@pytest.fixture
def run(monkeypatch):
    """Run the endpoint on a folder tree; returns the saved and the postprocessed folders."""

    def _run(root, limit=100):
        saved, processed = [], []

        class FakeFolder:
            def childFolders(self, parent, parentType, user):
                return [c for c in parent['children'] if c['level'] >= AccessType.READ]

            def hasAccess(self, doc, user, level):
                return doc['level'] >= level

            def save(self, doc):
                saved.append(doc['_id'])

        monkeypatch.setattr(views_rpc, 'Folder', FakeFolder)
        monkeypatch.setattr(
            views_rpc.crud_rpc, 'postprocess', lambda user, doc, *args: processed.append(doc['_id'])
        )
        resource = views_rpc.RpcResource('dive_rpc')
        monkeypatch.setattr(resource, 'getCurrentUser', lambda: USER)
        endpoint = views_rpc.RpcResource.batch_postprocess
        while hasattr(endpoint, '__wrapped__'):
            endpoint = endpoint.__wrapped__
        endpoint(resource, root, False, False, limit)
        assert saved == processed
        return processed

    return _run


def test_read_only_folders_are_left_alone(run):
    root = folder(
        'root',
        AccessType.WRITE,
        children=[folder('mine', AccessType.WRITE), folder('theirs', AccessType.READ)],
    )
    assert run(root) == ['mine']


def test_writable_folders_below_a_read_only_one_are_processed(run):
    theirs = folder('theirs', AccessType.READ, children=[folder('mine', AccessType.ADMIN)])
    assert run(folder('root', AccessType.WRITE, children=[theirs])) == ['mine']


def test_read_only_folders_do_not_use_up_the_limit(run):
    children = [folder('theirs', AccessType.READ), folder('mine', AccessType.WRITE)]
    assert run(folder('root', AccessType.WRITE, children=children), limit=1) == ['mine']
