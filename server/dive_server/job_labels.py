"""
Make jobs identifiable in the job lists.

``girder_worker`` creates a job for every Celery task, titled ``<unnamed job>``
with type ``celery`` unless the caller says otherwise. Girder's own background
folder and collection tasks don't, so their labels are set here.
"""

from bson.objectid import ObjectId
from girder import events
from girder.constants import AccessType
from girder.models.user import User
from girder.tasks import copyFolderTask, deleteCollectionTask, deleteFolderTask
from girder_jobs.models.job import Job
from girder_worker.utils import girder_job

GIRDER_JOB_TYPE = 'girder'

GIRDER_TASK_TITLES = (
    (deleteFolderTask, 'Deleting folder'),
    (copyFolderTask, 'Copying folder'),
    (deleteCollectionTask, 'Deleting collection'),
)


def label_girder_tasks():
    """Set the default job title and type of Girder's own background tasks."""
    for task, title in GIRDER_TASK_TITLES:
        girder_job(title=title, type=GIRDER_JOB_TYPE)(task)


def add_owner_logins(event):
    """
    Add ``ownerLogin`` to each job of a ``GET job/all`` response.

    Only site admins are sent ``userId``, so other users' responses are unchanged.
    """
    jobs = [job for job in event.info['returnVal'] or [] if job.get('userId')]
    if not jobs:
        return
    # One query for the page, not one per job
    owner_ids = list({ObjectId(job['userId']) for job in jobs})
    owners = User().find({'_id': {'$in': owner_ids}}, fields=['login'])
    logins = {str(owner['_id']): owner['login'] for owner in owners}
    for job in jobs:
        login = logins.get(str(job['userId']))
        if login is not None:
            job['ownerLogin'] = login


def setup_job_labels():
    label_girder_tasks()
    Job().exposeFields(AccessType.SITE_ADMIN, 'userId')
    events.bind('rest.get.job/all.after', 'dive_job_owner_logins', add_owner_logins)
