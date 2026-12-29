"""A postprocess job can be attributed only to a dataset the user may write to."""

from girder.constants import AccessType
from girder.exceptions import AccessException
import pytest

from dive_server import views_rpc

LEVELS = {'parent': AccessType.WRITE, 'theirs': AccessType.READ}


@pytest.fixture
def run(monkeypatch):
    """Call the endpoint; returns the dataset ids that jobs were attributed to."""
    attributed = []

    class FakeFolder:
        def load(self, _id, level, user, exc):
            assert exc
            if LEVELS[_id] < level:
                raise AccessException('denied')
            return {'_id': _id}

    monkeypatch.setattr(views_rpc, 'Folder', FakeFolder)
    monkeypatch.setattr(
        views_rpc.crud_rpc, 'postprocess', lambda *args: attributed.append(args[-1])
    )
    resource = views_rpc.RpcResource('dive_rpc')
    monkeypatch.setattr(resource, 'getCurrentUser', lambda: {'_id': 'user'})
    endpoint = views_rpc.RpcResource.postprocess
    while hasattr(endpoint, '__wrapped__'):
        endpoint = endpoint.__wrapped__

    def _run(job_dataset_id):
        endpoint(resource, {'_id': 'camera'}, False, False, False, '', '', '', job_dataset_id)
        return attributed

    _run.attributed = attributed
    return _run


def test_a_writable_parent_is_accepted(run):
    assert run('parent') == ['parent']


@pytest.mark.parametrize('unset', ['', None])
def test_no_dataset_needs_no_check(run, unset):
    assert run(unset) == ['']


def test_a_read_only_dataset_is_refused_before_any_work(run):
    with pytest.raises(AccessException):
        run('theirs')
    assert run.attributed == []
