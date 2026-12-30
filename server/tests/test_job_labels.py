from unittest.mock import MagicMock, patch

from bson.objectid import ObjectId
from girder_worker.utils import JobStatus
import pytest

from dive_server import job_labels
from dive_tasks import local_tasks


def _published_headers(task):
    """The headers a plain ``.delay()`` hands girder_worker to build the job from."""
    with patch('celery.Task.apply_async') as publish:
        task.delay(folderId='f1', progress=False, userId='u1')
    return publish.call_args.kwargs['headers']


def test_girder_tasks_are_published_with_a_title_and_type():
    job_labels.label_girder_tasks()
    for task, title in job_labels.GIRDER_TASK_TITLES:
        headers = _published_headers(task)
        assert headers['girder_job_title'] == title
        assert headers['girder_job_type'] == 'girder'


def test_labels_do_not_leak_to_other_tasks():
    job_labels.label_girder_tasks()
    headers = _published_headers(local_tasks.run_batch_postprocess_job)
    assert headers['girder_job_type'] == 'celery'


def _event(jobs):
    return MagicMock(info={'returnVal': jobs})


def test_owner_logins_use_one_query_and_skip_unknown_owners():
    alice, deleted = ObjectId(), ObjectId()
    jobs = [
        {'_id': 'a', 'userId': alice},
        {'_id': 'b', 'userId': alice},
        {'_id': 'c', 'userId': deleted},
        {'_id': 'd', 'userId': None},
    ]
    with patch.object(job_labels, 'User') as user_model:
        user_model.return_value.find.return_value = [{'_id': alice, 'login': 'alice'}]
        job_labels.add_owner_logins(_event(jobs))
        assert user_model.return_value.find.call_count == 1
    assert [job.get('ownerLogin') for job in jobs] == ['alice', 'alice', None, None]


def test_owner_logins_leave_responses_without_owners_alone():
    """Users who are not site admins are never sent userId."""
    jobs = [{'_id': 'a', 'title': 'Job'}]
    with patch.object(job_labels, 'User') as user_model:
        job_labels.add_owner_logins(_event(jobs))
        user_model.assert_not_called()
    assert jobs == [{'_id': 'a', 'title': 'Job'}]


def test_batch_postprocess_failure_is_reported_on_its_job():
    job = {'_id': 'j1'}
    with (
        patch('girder_jobs.models.job.Job') as job_model,
        patch(
            'dive_tasks.dive_batch_postprocess.batch_postprocess_task',
            side_effect=RuntimeError('no such folder'),
        ),
    ):
        job_model.return_value.load.return_value = job
        with pytest.raises(RuntimeError):
            local_tasks.run_batch_postprocess_job('j1')
        update = job_model.return_value.updateJob.call_args
    assert update.args == (job,)
    assert update.kwargs['status'] == JobStatus.ERROR
    assert 'no such folder' in update.kwargs['log']
