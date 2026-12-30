from unittest.mock import MagicMock, patch

from bson.objectid import ObjectId
from girder.tasks import deleteFolderTask

from dive_server import job_labels


def test_deleting_a_trained_pipeline_creates_a_named_job():
    job_labels.label_girder_tasks()
    with patch('celery.Task.apply_async') as publish:
        deleteFolderTask.delay(folderId='f1', progress=False, userId='u1')
    headers = publish.call_args.kwargs['headers']
    assert headers['girder_job_title'] == 'Deleting trained pipeline or folder'
    assert headers['girder_job_type'] == 'girder'


def test_owner_logins_use_one_query():
    alice, deleted = ObjectId(), ObjectId()
    jobs = [{'userId': alice}, {'userId': alice}, {'userId': deleted}, {'userId': None}]
    with patch.object(job_labels, 'User') as user_model:
        user_model.return_value.find.return_value = [{'_id': alice, 'login': 'alice'}]
        job_labels.add_owner_logins(MagicMock(info={'returnVal': jobs}))
        assert user_model.return_value.find.call_count == 1
    assert [job.get('ownerLogin') for job in jobs] == ['alice', 'alice', None, None]
