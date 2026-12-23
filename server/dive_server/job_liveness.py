"""
Detect jobs whose worker died without reporting a final status.

A running DIVE task sends a heartbeat every ``WORKER_HEARTBEAT_SECONDS``. A job
with no heartbeat for ``STALE_HEARTBEAT_SECONDS`` lost its worker (OOM kill,
container restart, host loss) and is moved to ERROR, or to CANCELED when it was
already being canceled. Jobs that never sent a heartbeat (queued, or run by an
older worker image) are left alone, so there is no limit on how long a job runs.

The tokens a task reports and uploads with are leased: each heartbeat pushes
their expiry ``JOB_TOKEN_LEASE_DAYS`` past now. Girder gives a job token 7 days
and DIVE's user tokens 14, counted from scheduling, so without the lease a job
running longer than that loses its credentials mid-run, its heartbeats are
refused, and it is reaped here as dead although its worker is still running.
"""

import datetime
import logging
import threading
from typing import List, Optional

import cherrypy
from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import boundHandler
from girder.constants import AccessType
from girder.models.token import Token
from girder_jobs.models.job import Job
from girder_worker.utils import JobStatus

from dive_utils import constants

logger = logging.getLogger(__name__)

STALE_HEARTBEAT_SECONDS = 15 * 60
REAP_INTERVAL_SECONDS = 2 * 60
# Renew a token only when it has less than this left on its lease, so a
# heartbeat a minute writes a token about once a day rather than every minute.
TOKEN_RENEW_SLACK = datetime.timedelta(days=1)

LIVE_STATUSES = [
    JobStatus.RUNNING,
    JobStatus.FETCHING_INPUT,
    JobStatus.CONVERTING_INPUT,
    JobStatus.CONVERTING_OUTPUT,
    JobStatus.PUSHING_OUTPUT,
    JobStatus.CANCELING,
]


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def record_heartbeat(job_model, job: dict, start: bool) -> dict:
    """Stamp the heartbeat; ``start`` also counts a delivery and forgets stop requests."""
    update: dict = {'$set': {constants.JOBCONST_HEARTBEAT: _now()}}
    if start:
        update['$inc'] = {constants.JOBCONST_ATTEMPTS: 1}
        # A redelivered training job starts over, so a stop request made to the
        # lost run would end the new one at its first step.
        update['$unset'] = {
            constants.JOBCONST_STOP_TRAINING: '',
            constants.JOBCONST_STOP_SUPPORTED: '',
        }
    job_model.update({'_id': job['_id']}, update, multi=False)
    current = job_model.load(job['_id'], force=True, includeLog=False)
    return {
        'status': current['status'],
        'attempts': current.get(constants.JOBCONST_ATTEMPTS, 0),
    }


def renew_job_tokens(
    token_model,
    job: dict,
    now: datetime.datetime,
    client_token: Optional[str] = None,
) -> None:
    """
    Push the expiry of a job's tokens to ``JOB_TOKEN_LEASE_DAYS`` from ``now``.

    Renews every token scoped to this job, which Girder creates for status and
    log updates, and ``client_token``, the user token the task downloads and
    uploads with, when it belongs to the job's owner. Never shortens a token.
    """
    expires = now + datetime.timedelta(days=constants.JOB_TOKEN_LEASE_DAYS)
    due = {'expires': {'$lt': expires - TOKEN_RENEW_SLACK}}
    renew = {'$set': {'expires': expires}}
    token_model.update({'scope': 'jobs.job_' + str(job['_id']), **due}, renew, multi=True)
    if client_token and job.get('userId') is not None:
        token_model.update(
            {'_id': client_token, 'userId': job['userId'], **due}, renew, multi=False
        )


def require_heartbeat_access(resource, job_model, job: dict) -> None:
    """Same rule as Girder's job update: write access, or this job's own token."""
    user = resource.getCurrentUser()
    if user:
        job_model.requireAccess(job, user, level=AccessType.WRITE)
    else:
        Token().requireScope(resource.getCurrentToken(), 'jobs.job_' + str(job['_id']))


@access.token
@boundHandler
@autoDescribeRoute(
    Description('Record that the worker running this job is alive.')
    .notes('Requires write access to the job, or the "jobs.job_<id>" token scope.')
    .modelParam('id', 'The ID of the job.', model=Job, force=True, includeLog=False)
    .param(
        'start',
        'Set when the task starts, to count deliveries of the task.',
        dataType='boolean',
        required=False,
        default=False,
    )
)
def job_heartbeat(self, job, start):
    require_heartbeat_access(self, Job(), job)
    renew_job_tokens(
        Token(),
        job,
        _now(),
        cherrypy.request.headers.get(constants.JOB_CLIENT_TOKEN_HEADER),
    )
    return record_heartbeat(Job(), job, start)


def reap_stale_jobs(job_model, now: datetime.datetime) -> List[str]:
    cutoff = now - datetime.timedelta(seconds=STALE_HEARTBEAT_SECONDS)
    # A server can die after acquiring the claim and before publishing the
    # terminal status. Another sweep may take over after one sweep interval.
    expired_claim = now - datetime.timedelta(seconds=REAP_INTERVAL_SECONDS)
    claimable = {
        '$or': [
            {constants.JOBCONST_REAPED: {'$exists': False}},
            {constants.JOBCONST_REAPED: {'$lt': expired_claim}},
        ]
    }
    stale = job_model.find(
        {
            'status': {'$in': LIVE_STATUSES},
            constants.JOBCONST_HEARTBEAT: {'$lt': cutoff},
            **claimable,
        },
        includeLog=False,
    )
    reaped = []
    for job in stale:
        # Claim the job so concurrent server processes reap it only once, and
        # skip it if a heartbeat or status update landed since the query.
        claim = job_model.update(
            {
                '_id': job['_id'],
                'status': job['status'],
                constants.JOBCONST_HEARTBEAT: job[constants.JOBCONST_HEARTBEAT],
                **claimable,
            },
            {'$set': {constants.JOBCONST_REAPED: now}},
            multi=False,
        )
        if claim.modified_count != 1:
            continue
        last_seen = job[constants.JOBCONST_HEARTBEAT]
        canceling = job['status'] == JobStatus.CANCELING
        message = (
            f'\nThe worker running this job stopped responding (last heartbeat {last_seen} UTC), '
            'or can no longer reach or authenticate with this server. '
            f'Marking the job {"canceled" if canceling else "failed"}.\n'
        )
        try:
            job_model.updateJob(
                job,
                log=message,
                status=JobStatus.CANCELED if canceling else JobStatus.ERROR,
            )
        except Exception:  # noqa: B902 - one bad job must not stop the sweep
            logger.exception('Could not mark stale job %s', job['_id'])
            continue
        reaped.append(str(job['_id']))
    return reaped


def _reap_forever(stop: threading.Event) -> None:
    while not stop.wait(REAP_INTERVAL_SECONDS):
        try:
            reaped = reap_stale_jobs(Job(), _now())
        except Exception:  # noqa: B902 - keep sweeping through transient DB errors
            logger.exception('Stale job sweep failed')
            continue
        if reaped:
            logger.warning(
                'Marked %d job(s) with a dead worker as finished: %s', len(reaped), reaped
            )


def start_reaper() -> threading.Event:
    stop = threading.Event()
    threading.Thread(
        target=_reap_forever, args=(stop,), name='dive-job-reaper', daemon=True
    ).start()
    return stop
