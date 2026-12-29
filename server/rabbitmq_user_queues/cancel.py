import logging

from girder.models.user import User
from girder_worker.app import app
from girder_worker.utils import JobStatus

from dive_utils.private_queue import private_control_exchange

logger = logging.getLogger(__name__)


def revoke_private_task(login: str, task_id: str) -> None:
    """Tell a user's own workers to drop a task."""
    mailbox = app.control.Mailbox(private_control_exchange(login), type='fanout', serializer='json')
    with app.connection_for_write() as connection:
        mailbox(connection).cast(None, 'revoke', {'task_id': task_id})


def revoke_canceled_private_job(event) -> None:
    """
    Pass a cancellation on to the owner's standalone workers.

    Girder revokes the task on the shared control channel, which those workers do not
    listen on. A running task also sees the canceled job by polling Girder; this covers a
    task the worker has received but not started.
    """
    job = event.info['job']
    if job.get('type') != 'private' or job.get('status') not in (
        JobStatus.CANCELING,
        JobStatus.CANCELED,
    ):
        return
    task_id = job.get('celeryTaskId')
    owner = User().load(job['userId'], force=True) if job.get('userId') else None
    if not task_id or owner is None:
        return
    try:
        revoke_private_task(owner['login'], task_id)
    except Exception:  # noqa: B902 - the job is canceled in Girder either way
        logger.exception('Could not send the cancellation of job %s to its worker', job['_id'])
