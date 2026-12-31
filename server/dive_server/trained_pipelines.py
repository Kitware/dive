"""
Decides who may run a trained pipeline.

A pipeline can run any code on a worker. Users may run what a training job produced, but files
that a user uploaded or changed only run for members of a group that an administrator chooses.

The ``trained_pipeline`` metadata cannot tell the two apart, because users can set it. The proof is
a list of file hashes in a folder field that Girder's API neither shows nor accepts, written only
by a training job. The job shows a key that exists in its task message and nowhere users can see:
its Girder job token is not enough, since the job's owner can read that from the job.
"""

from datetime import datetime, timezone
import hashlib
import hmac
import logging
import secrets
from typing import Dict, List, Optional, Tuple

from girder.constants import AccessType
from girder.exceptions import RestException
from girder.models.file import File
from girder.models.folder import Folder
from girder.models.item import Item
from girder.models.setting import Setting
from girder_jobs.models.job import Job, JobStatus
from girder_plugin_worker.status import CustomJobStatus
from pydantic import ConfigDict, Field
from typing_extensions import Annotated

from dive_utils import TRUTHY_META_VALUES, constants, types
from dive_utils.base_model import DiveModel
from dive_utils.trained_files import CHUNK_BYTES, TrainedFile

logger = logging.getLogger(__name__)

UPLOAD_REFUSED = (
    'This pipeline was uploaded or changed after training. '
    'Only members of the uploaded pipelines group can run, train from or convert it.'
)
FINISHED = (JobStatus.SUCCESS, JobStatus.ERROR, JobStatus.CANCELED)


class TrainedFileModel(DiveModel):
    path: Annotated[str, Field(min_length=1)]
    size: Annotated[int, Field(ge=0)]
    sha512: Annotated[str, Field(pattern='^[0-9a-f]{128}$')]

    model_config = ConfigDict(extra='forbid')


class TrainingOutputArgs(DiveModel):
    key: str
    folderId: str
    files: List[TrainedFileModel]


def get_uploaders_group_id() -> Optional[str]:
    stored = Setting().get(constants.UPLOADED_PIPELINES_GROUP_CONFIG) or {}
    return stored.get('groupId')


def can_run_uploads(user: Optional[types.GirderUserModel]) -> bool:
    """Site administrators need the group too: they choose it, so it is one step for them."""
    group_id = get_uploaders_group_id()
    if not group_id or not user:
        return False
    return group_id in {str(group) for group in user.get('groups') or []}


def require_can_run_uploads(user: types.GirderUserModel):
    if not can_run_uploads(user):
        raise RestException(
            'Only members of the uploaded pipelines group can import models.', code=403
        )


def trained_files(folder: types.GirderModel) -> Dict[str, TrainedFile]:
    return {entry['path']: entry for entry in folder.get(constants.TrainedFilesField) or []}


def is_trained_item(folder: types.GirderModel, item: types.GirderModel) -> bool:
    """Whether an item looks unchanged. Cheap enough for lists; the worker checks the content."""
    entry = trained_files(folder).get(item['name'])
    return entry is not None and entry['size'] == item.get('size')


def files_to_enforce(
    user: types.GirderUserModel, folder: types.GirderModel, name: Optional[str] = None
) -> Optional[List[TrainedFile]]:
    """
    The only files a job started by this user may use, or None if it may use any.

    Raises if there are none, or if ``name``, the file the job is started for, is not one of them.
    """
    if can_run_uploads(user):
        return None
    files = trained_files(folder)
    if not files:
        raise RestException(UPLOAD_REFUSED, code=403)
    if name is not None:
        item = Item().findOne({'folderId': folder['_id'], 'name': name})
        if item is None or not is_trained_item(folder, item):
            raise RestException(UPLOAD_REFUSED, code=403)
        for file in Item().childFiles(item):
            # Only some assetstores store a hash
            if file.get('sha512', files[name]['sha512']) != files[name]['sha512']:
                raise RestException(UPLOAD_REFUSED, code=403)
    return list(files.values())


def new_output_key() -> Tuple[str, str]:
    """A key for one training job, and the hash of it to keep on the job."""
    key = secrets.token_urlsafe(32)
    return key, _hash_key(key)


def _hash_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def record_training_output(job: types.GirderModel, output: TrainingOutputArgs):
    """Store the files of a running training job on the folder it made for them."""
    key_hash = job.get(constants.JOBCONST_OUTPUT_KEY_HASH)
    if not key_hash or not hmac.compare_digest(key_hash, _hash_key(output.key)):
        raise RestException('Only the training job itself can record its output.', code=403)
    if job.get('status') in FINISHED:
        raise RestException('This job has already finished.', code=403)
    params = job.get(constants.JOBCONST_PARAMS) or {}
    folder = Folder().load(output.folderId, force=True)
    if (
        folder is None
        or str(folder['parentId']) != str(params.get('results_folder_id'))
        or folder['name'] != str(params.get('pipeline_name')).strip()
    ):
        raise RestException('This folder is not the output of this job.', code=400)
    _store_files(folder, [entry.model_dump() for entry in output.files])


def _store_files(folder: types.GirderModel, files: List[TrainedFile]):
    Folder().update({'_id': folder['_id']}, {'$set': {constants.TrainedFilesField: files}})


def record_earlier_training() -> Tuple[int, int, int]:
    """
    Record the files of pipelines trained before DIVE kept lists. Safe to run repeatedly.

    A file counts if Girder stored it while its successful training job was uploading results.
    Replacing a file's content also renews that date. Users can change the status of their own
    jobs, and so could time an upload to match one. Only jobs that finished before the first run
    count, which is before anyone had a reason to. Later jobs record their own files.

    This runs while the server starts, so a pipeline that cannot be read must not stop it. It
    counts as an upload until a later start can read it.

    Returns how many pipelines were recorded, were left as uploads, and could not be read.
    """
    before = _first_run()
    recorded = skipped = failed = 0
    query = {
        f'meta.{constants.TrainedPipelineMarker}': {'$in': TRUTHY_META_VALUES},
        constants.TrainedFilesField: {'$exists': False},
    }
    for folder in list(Folder().find(query)):
        try:
            window = _upload_window(folder, before)
            files = _files_stored_during(folder, *window) if window else []
        except Exception:
            logger.exception(
                'Could not read trained pipeline %s (%s)', folder['name'], folder['_id']
            )
            failed += 1
            continue
        _store_files(folder, files)
        if files:
            recorded += 1
        else:
            skipped += 1
    return recorded, skipped, failed


def _first_run() -> datetime:
    """When this server first recorded earlier training, which is now if it has not yet."""
    stored = Setting().get(constants.TRAINED_FILES_START_CONFIG)
    if stored:
        return datetime.fromisoformat(stored)
    now = datetime.now(timezone.utc)
    Setting().set(constants.TRAINED_FILES_START_CONFIG, now.isoformat())
    return now


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _upload_window(
    folder: types.GirderModel, before: datetime
) -> Optional[Tuple[datetime, datetime]]:
    """When the job that made this folder uploaded its results, if it finished in time."""
    created = _utc(folder['created'])
    for job in Job().find(
        {
            'userId': folder.get('creatorId'),
            'status': JobStatus.SUCCESS,
            f'{constants.JOBCONST_PARAMS}.pipeline_name': folder['name'],
            constants.JOBCONST_OUTPUT_KEY_HASH: {'$exists': False},
        }
    ):
        if str(job[constants.JOBCONST_PARAMS].get('results_folder_id')) != str(folder['parentId']):
            continue
        times = {entry['status']: _utc(entry['time']) for entry in job.get('timestamps') or []}
        start = times.get(CustomJobStatus.PUSHING_OUTPUT)
        end = times.get(JobStatus.SUCCESS)
        if start and end and start <= created <= end <= before:
            return start, end
    return None


def _files_stored_during(
    folder: types.GirderModel, start: datetime, end: datetime, prefix: str = ''
) -> List[TrainedFile]:
    files: List[TrainedFile] = []
    for item in Folder().childItems(folder):
        children = list(Item().childFiles(item))
        # Training uploads each file as an item of the same name
        if len(children) != 1 or children[0]['name'] != item['name']:
            continue
        file = children[0]
        if start <= _utc(file['created']) <= end:
            files.append(
                {
                    'path': f'{prefix}{item["name"]}',
                    'size': file['size'],
                    'sha512': file.get('sha512') or _stored_sha512(file),
                }
            )
    for child in Folder().find({'parentId': folder['_id'], 'parentCollection': 'folder'}):
        files.extend(_files_stored_during(child, start, end, f'{prefix}{child["name"]}/'))
    return files


def _stored_sha512(file: types.GirderModel) -> str:
    digest = hashlib.sha512()
    with File().open(file) as handle:
        while chunk := handle.read(CHUNK_BYTES):
            digest.update(chunk)
    return digest.hexdigest()


def load_model_folder(user: types.GirderUserModel, folder_id: str) -> types.GirderModel:
    folder = Folder().load(folder_id, level=AccessType.READ, user=user)
    if folder is None:
        raise RestException(f'Cannot access model folder {folder_id}', code=404)
    return folder
