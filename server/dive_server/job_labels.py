"""Name Girder's own background jobs, and tell site admins who started each job."""

from bson.objectid import ObjectId
from girder.models.user import User
from girder.tasks import copyFolderTask, deleteCollectionTask, deleteFolderTask
from girder_worker.utils import girder_job


def label_girder_tasks():
    """Girder starts these without a title, so they were listed as ``<unnamed job>``."""
    # Deleting a trained pipeline on the Models page is a folder delete
    girder_job(title='Deleting trained pipeline or folder', type='girder')(deleteFolderTask)
    girder_job(title='Copying folder', type='girder')(copyFolderTask)
    girder_job(title='Deleting collection', type='girder')(deleteCollectionTask)


def add_owner_logins(event):
    """Add ``ownerLogin`` to the jobs of a ``GET job/all`` response that include ``userId``."""
    jobs = [job for job in event.info['returnVal'] or [] if job.get('userId')]
    owner_ids = list({ObjectId(job['userId']) for job in jobs})
    owners = User().find({'_id': {'$in': owner_ids}}, fields=['login']) if owner_ids else []
    logins = {str(owner['_id']): owner['login'] for owner in owners}
    for job in jobs:
        job['ownerLogin'] = logins.get(str(job['userId']))
