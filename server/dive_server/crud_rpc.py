from datetime import datetime, timezone
import json
import os
from typing import Dict, List, Literal, NamedTuple, Optional, Set, Tuple, TypedDict, cast

from girder.constants import AccessType
from girder.exceptions import RestException
from girder.models.file import File
from girder.models.folder import Folder
from girder.models.item import Item
from girder.models.setting import Setting
from girder.models.token import Token
from girder.models.user import User
from girder.notification import Notification
from girder_jobs.models.job import Job, JobStatus
from girder_plugin_worker.status import CustomJobStatus
from pydantic import ConfigDict, Field
import pymongo
from typing_extensions import NotRequired

from dive_server import crud, crud_annotation, crud_dataset, trained_pipelines, worker_capabilities
from dive_server.job_liveness import renew_job_tokens
from dive_tasks import tasks
from dive_tasks.multicam_pipeline import (
    build_registration_pairs,
    describe_missing_registration,
    is_stereo_or_multicam_pipeline,
    missing_registrations,
    pipeline_requires_input,
)
from dive_tasks.pipeline_creates_dataset import pipeline_creates_new_dataset
from dive_tasks.utils import choose_annotation_fps
from dive_utils import (
    TRUTHY_META_VALUES,
    asbool,
    constants,
    frame_metadata,
    fromMeta,
    models,
    types,
)
from dive_utils.base_model import DiveModel, LaxInt
from dive_utils.constants import TrainingModelExtensions
from dive_utils.scoring import DEFAULT_SCORING_PARAMS
from dive_utils.serializers import dive, kpf, kwcoco, species, viame
from dive_utils.trained_files import TrainedFile
from dive_utils.type_hierarchy import (
    HierarchyWrite,
    TypeHierarchyError,
    apply_hierarchy_write,
    normalize_type_hierarchy,
    resolve_type_hierarchy,
)


class RunTrainingArgs(DiveModel):
    folderIds: List[str]
    labelText: Optional[str] = None
    fineTuneModel: Optional[types.TrainingModelTuneArgs] = None
    # Cameras of stereo and multicamera datasets to train on
    trainingCameras: Literal['all', 'left', 'right'] = 'all'
    # Training stops and keeps its best model after this many hours
    timeLimitHours: Optional[models.TrainingHours] = None


class ScoringSourceModel(DiveModel):
    datasetId: str
    set: Optional[str] = None
    revision: Optional[LaxInt] = None
    file: Optional[str] = None
    label: Optional[str] = None

    model_config = ConfigDict(extra='ignore')


class ScoringParamsModel(DiveModel):
    iouThreshold: float = DEFAULT_SCORING_PARAMS['iouThreshold']
    confidenceThreshold: float = DEFAULT_SCORING_PARAMS['confidenceThreshold']
    matchMode: Literal['box', 'polygon'] = DEFAULT_SCORING_PARAMS['matchMode']
    perClass: bool = DEFAULT_SCORING_PARAMS['perClass']
    topClass: bool = DEFAULT_SCORING_PARAMS['topClass']
    auxConfidence: bool = DEFAULT_SCORING_PARAMS['auxConfidence']
    tracking: bool = DEFAULT_SCORING_PARAMS['tracking']
    keypointThreshold: float = DEFAULT_SCORING_PARAMS['keypointThreshold']
    sweep: bool = DEFAULT_SCORING_PARAMS['sweep']
    sweepInterval: LaxInt = DEFAULT_SCORING_PARAMS['sweepInterval']
    filterEstimator: Literal['none', 'min', 'avg', 'avg_minus_1p', 'idf1', 'mota'] = (
        DEFAULT_SCORING_PARAMS['filterEstimator']
    )
    defaultLabel: Optional[str] = DEFAULT_SCORING_PARAMS['defaultLabel']
    labelSynonyms: Optional[str] = DEFAULT_SCORING_PARAMS['labelSynonyms']

    model_config = ConfigDict(extra='ignore')


class ScoringPairModel(DiveModel):
    computed: ScoringSourceModel
    truth: ScoringSourceModel

    model_config = ConfigDict(extra='ignore')


class RunScoringArgs(DiveModel):
    pairs: List[ScoringPairModel] = Field(..., min_length=1)
    params: ScoringParamsModel = Field(default_factory=ScoringParamsModel)
    title: Optional[str] = None


def _persist_async_job_metadata(
    async_result,
    *,
    access_source: Optional[types.GirderModel] = None,
    **metadata: object,
) -> types.GirderModel:
    """
    Save DIVE-specific fields on a Celery job without clobbering worker status.

    GirderAsyncResult.job caches the document from first access (typically INACTIVE).
    Job().save() on that dict can race with the worker task_prerun RUNNING update:
    load(INACTIVE) -> worker sets RUNNING -> save(INACTIVE) leaves the job stuck
    INACTIVE, which breaks FETCHING_INPUT / PUSHING_OUTPUT transitions.
    """
    job = Job().load(async_result.job['_id'], force=True)
    other_fields = dict(metadata)
    if access_source is not None:
        Job().copyAccessPolicies(access_source, job)
        other_fields['public'] = job.get('public', False)
        if 'access' in job:
            other_fields['access'] = job['access']
    job = Job().updateJob(job, otherFields=other_fields, notify=False)
    job = Job().load(job['_id'], force=True)
    # Girder gives the job's own token 7 days from now; lease it instead, so a
    # long wait in the queue cannot leave the task unable to report.
    renew_job_tokens(Token(), job, datetime.now(timezone.utc))
    async_result._job = job
    return job


def _check_running_jobs(folder_id_str: str):
    """Find running jobs associated with the given folder"""
    return (
        Job().findOne(
            {
                constants.JOBCONST_DATASET_ID: folder_id_str,
                'status': {
                    '$in': [
                        # All possible states for an incomplete job
                        JobStatus.INACTIVE,
                        JobStatus.QUEUED,
                        JobStatus.RUNNING,
                        CustomJobStatus.CANCELING,
                        CustomJobStatus.CONVERTING_OUTPUT,
                        CustomJobStatus.CONVERTING_INPUT,
                        CustomJobStatus.FETCHING_INPUT,
                        CustomJobStatus.PUSHING_OUTPUT,
                    ],
                },
            }
        )
        is not None
    )


def _load_dynamic_pipelines(user: types.GirderUserModel) -> Dict[str, types.PipelineCategory]:
    """Add any additional dynamic pipelines to the existing pipeline list."""
    pipelines: Dict[str, types.PipelineCategory] = {}
    pipelines[constants.TrainedPipelineCategory] = {"pipes": [], "description": ""}

    trained_pipelines_query = {
        f"meta.{constants.TrainedPipelineMarker}": {'$in': TRUTHY_META_VALUES}
    }
    query = {'$and': [trained_pipelines_query, Folder().permissionClauses(user, AccessType.READ)]}
    models = [
        {'$match': query},
        {
            '$facet': {
                'results': [
                    {
                        '$lookup': {
                            'from': 'user',
                            'localField': 'creatorId',
                            'foreignField': '_id',
                            'as': 'ownerLogin',
                        },
                    },
                    {'$set': {'ownerLogin': {'$first': '$ownerLogin'}}},
                    {'$set': {'ownerLogin': '$ownerLogin.login'}},
                ],
                'totalCount': [{'$count': 'count'}],
            },
        },
    ]
    response = next(Folder().collection.aggregate(models))
    folders = [
        Folder().filter(doc, additionalKeys=['ownerLogin', constants.TrainedFilesField])
        for doc in response['results']
    ]
    can_run_uploads = trained_pipelines.can_run_uploads(user)

    onnx_weight_extensions = ('.weights', '.ckpt', '.pth')
    for folder in folders:
        folder_items = list(Folder().childItems(folder))
        runnable_names = {
            item['name']
            for item in folder_items
            if can_run_uploads or trained_pipelines.is_trained_item(folder, item)
        }
        pipe_items = [
            item
            for item in folder_items
            if item['name'].endswith('.pipe') and not item['name'].startswith('embedded_')
        ]
        onnx_convertible = any(
            item['name'].lower().endswith(ext)
            for item in folder_items
            if item['name'] in runnable_names
            for ext in onnx_weight_extensions
        )
        for item in pipe_items:
            pipename = item['name']
            append_text = ''
            if pipename.endswith('tracker.pipe'):
                append_text = ' tracker'
            elif pipename.endswith('detector.pipe'):
                append_text = ' detector'
            elif len(pipe_items) > 1:
                append_text = f' {pipename[:-5]}'
            pipelines[constants.TrainedPipelineCategory]["pipes"].append(
                {
                    "name": f'{folder["name"]}{append_text}',
                    "type": constants.TrainedPipelineCategory,
                    "pipe": pipename,
                    "folderId": str(folder["_id"]),
                    "ownerLogin": folder["ownerLogin"],
                    "ownerId": folder["creatorId"],
                    "onnxConvertible": onnx_convertible,
                    "requiresInput": asbool(fromMeta(folder, "requires_input")),
                    "runnable": pipename in runnable_names,
                }
            )
    return pipelines


def _load_dynamic_models(user: types.GirderUserModel) -> Dict[str, types.TrainingModelDescription]:
    """Add any additional dynamic models to the existing training models list."""
    training_models: Dict[str, types.TrainingModelDescription] = {}
    can_run_uploads = trained_pipelines.can_run_uploads(user)
    for folder in Folder().findWithPermissions(
        query={f"meta.{constants.TrainedPipelineMarker}": {'$in': TRUTHY_META_VALUES}},
        user=user,
    ):
        for item in Folder().childItems(folder):
            if not can_run_uploads and not trained_pipelines.is_trained_item(folder, item):
                continue
            is_training_model = False
            match = None
            match = next(
                (
                    extension
                    for extension in TrainingModelExtensions
                    if item['name'].endswith(extension)
                ),
                None,
            )
            if match is not None:
                is_training_model = True
            if is_training_model and not item['name'].startswith('embedded_') and match:
                model: types.TrainingModelDescription = {
                    "name": f"{folder['name']} - {item['name']}",
                    "type": match,
                    "folderId": str(folder["_id"]),
                }
                training_models[folder['name']] = model
    return training_models


def load_pipelines(user: types.GirderUserModel) -> Dict[str, types.PipelineCategory]:
    """Load all static and dynamic pipelines"""
    static_job_configs: types.AvailableJobSchema = (
        Setting().get(constants.SETTINGS_CONST_JOBS_CONFIGS) or tasks.EMPTY_JOB_SCHEMA
    )
    static_pipelines = static_job_configs.get('pipelines', {})
    dynamic_pipelines = _load_dynamic_pipelines(user)
    static_pipelines.update(dynamic_pipelines)
    return static_pipelines


def load_training_configs(user: types.GirderUserModel) -> Dict[str, types.TrainingModelDescription]:
    static_job_configs: types.AvailableJobSchema = (
        Setting().get(constants.SETTINGS_CONST_JOBS_CONFIGS) or tasks.EMPTY_JOB_SCHEMA
    )
    static_models = static_job_configs.get('models', {})
    dynamic_models = _load_dynamic_models(user)
    static_models.update(dynamic_models)
    return static_models


def verify_pipe(
    user: types.GirderUserModel, pipeline: types.PipelineDescription
) -> types.PipelineDescription:
    """
    Verify a pipeline exists and is runnable, and return the server's own description of it.

    Its metadata names settings that receive the paths of uploaded files, so a job must not use
    the copy that came with the request.
    """
    missing_exception = RestException(
        (
            f'No such pipeline exists for type={pipeline["type"]} pipe={pipeline["pipe"]}. '
            'A pipeline upgrade may be outstanding or somethiung might have gone wrong. '
            'If you think this is an error, contact the server operator.'
        )
    )
    all_pipelines = load_pipelines(user)
    try:
        category_pipes = all_pipelines[pipeline['type']]['pipes']
        matchs = [
            pipe
            for pipe in category_pipes
            if (
                pipe["pipe"] == pipeline["pipe"]
                and pipeline['type'] == pipe['type']
                and pipeline['folderId'] == pipe['folderId']
            )
        ]
        if len(matchs) != 1:
            raise missing_exception
    except KeyError:
        raise missing_exception
    match = matchs[0]
    if match['type'] != constants.TrainedPipelineCategory:
        return match
    if not match['runnable']:
        raise RestException(trained_pipelines.UPLOAD_REFUSED, code=403)
    # Not all of it: a task message holds plain data only
    return {
        'name': match['name'],
        'type': match['type'],
        'pipe': match['pipe'],
        'metadata': None,
        'folderId': match['folderId'],
        'requiresInput': match['requiresInput'],
    }


# Settings of the Auto Register pipelines that DIVE itself fills in
_REGISTER_PARAMS = frozenset({'register:max_frames', 'register:min_inliers'})


def verify_kwiver_params(
    user: types.GirderUserModel,
    pipeline: types.PipelineDescription,
    kwiver_params: Optional[Dict[str, str]],
):
    """
    Refuse overrides of settings that the pipeline does not offer.

    Any other setting could replace the model of an installed pipeline with an uploaded file.
    """
    if not kwiver_params or trained_pipelines.can_run_uploads(user):
        return
    offered = {param['key'] for param in (pipeline.get('metadata') or {}).get('diveParams') or []}
    if 'align_cameras' in pipeline['pipe']:
        offered |= _REGISTER_PARAMS
    refused = sorted(set(kwiver_params) - offered)
    if refused:
        raise RestException(
            f'{pipeline["pipe"]} does not offer these settings: {", ".join(refused)}. '
            'Only members of the uploaded pipelines group can change them.',
            code=403,
        )


def run_pipeline(
    user: types.GirderUserModel,
    folder: types.GirderModel,
    pipeline: types.PipelineDescription,
    force_transcoded=False,
    pipeline_params: Optional[types.PipelineParams] = None,
) -> types.GirderModel:
    """
    Run a pipeline on a dataset.

    :param folder: The girder folder containing the dataset to run on.
    :param pipeline: The pipeline to run the dataset on.
    :param force_transcoded: Force transcoding input.
    :param pipeline_params: Grouped pipeline params for runtime and KWIVER settings.
    """
    pipeline = verify_pipe(user, pipeline)
    verify_kwiver_params(user, pipeline, (pipeline_params or {}).get('kwiverParams'))
    crud.getCloneRoot(user, folder)
    folder_id_str = str(folder["_id"])

    # Single-camera pipelines may target a per-camera child folder. Attribute the
    # job to the multicam parent so the viewer tracks running/complete state.
    multicam_parent = crud.get_multicam_parent_folder(folder, user)
    camera_name: Optional[str] = None
    job_dataset_id = folder_id_str
    if multicam_parent is not None:
        camera_name = crud.get_multicam_camera_name(folder, multicam_parent)
        job_dataset_id = str(multicam_parent["_id"])

    # First, verify that no other outstanding jobs are running on this dataset
    if _check_running_jobs(job_dataset_id) or (
        job_dataset_id != folder_id_str and _check_running_jobs(folder_id_str)
    ):
        raise RestException(
            (
                f"A pipeline for {job_dataset_id} is already running. "
                "Only one outstanding job may be run at a time for "
                "a dataset."
            )
        )

    token = Token().createToken(user=user, days=constants.JOB_TOKEN_LEASE_DAYS)

    dataset_type = fromMeta(folder, "type", required=True)
    stereo_or_multicam = is_stereo_or_multicam_pipeline(pipeline)
    if dataset_type == constants.MultiType and not stereo_or_multicam:
        raise RestException(
            'Single-camera pipelines cannot run on a multicamera parent dataset. '
            'Use a stereo or multicam pipeline, or run on an individual camera folder.',
            code=400,
        )
    if stereo_or_multicam and dataset_type != constants.MultiType:
        raise RestException(
            'Stereo and multicam pipelines require a multicamera dataset',
            code=400,
        )

    input_revision = None  # include CSV input for pipe
    multicam_requires_input = False
    trained_files = None
    if pipeline["type"] == constants.TrainedPipelineCategory:
        # Verify that the user has READ access to the pipe they want to run
        pipeFolder = trained_pipelines.load_model_folder(user, pipeline["folderId"])
        trained_files = trained_pipelines.files_to_enforce(user, pipeFolder, pipeline["pipe"])
        if asbool(fromMeta(pipeFolder, "requires_input")):
            input_revision = crud_annotation.RevisionLogItem().latest(folder)
    elif pipeline_requires_input(pipeline) and dataset_type != constants.MultiType:
        input_revision = crud_annotation.RevisionLogItem().latest(folder)
    elif pipeline_requires_input(pipeline) and dataset_type == constants.MultiType:
        multicam_requires_input = True

    runtime_params = (pipeline_params or {}).get("runtimeParams")
    kwiver_params = (pipeline_params or {}).get("kwiverParams")
    output_dataset_name = (pipeline_params or {}).get("outputDatasetName")
    output_parent_folder_id = (pipeline_params or {}).get("outputParentFolderId")
    if output_parent_folder_id:
        # Fail early if the user cannot write the chosen destination.
        Folder().load(output_parent_folder_id, level=AccessType.WRITE, user=user, exc=True)

    input_type = dataset_type
    multicam_cameras: List[types.MulticamCameraJob] = []
    multicam_default_display = ''
    calibration_item_id: Optional[str] = None
    default_camera_folder: Optional[types.GirderModel] = None
    is_warp_pipeline = False
    reference_camera = ''

    if dataset_type == constants.MultiType:
        multi_cam = fromMeta(folder, constants.MultiCamMarker, required=True)
        multicam_default_display = multi_cam['defaultDisplay']
        camera_order = crud_dataset._multicam_camera_order(multi_cam)
        cameras_meta = multi_cam.get('cameras') or {}
        is_warp_pipeline = pipeline['type'] in constants.MultiCamPipelineMarkers
        if is_warp_pipeline and camera_order:
            # 2-cam/3-cam pipes warp everything onto camera 1; the order the
            # user confirmed in the camera-assignment step is which camera
            # feeds which inputN. Without one, the dataset's stored order.
            confirmed_order = (pipeline_params or {}).get('cameraOrder')
            if confirmed_order:
                if sorted(confirmed_order) != sorted(camera_order):
                    raise RestException(
                        f'Camera assignment [{", ".join(confirmed_order)}] does not match '
                        f'the dataset cameras [{", ".join(camera_order)}]',
                        code=400,
                    )
                camera_order = list(confirmed_order)
            reference_camera = camera_order[0]
        for name in camera_order:
            cam_info = cameras_meta[name]
            folder_id = cam_info.get('folderId')
            child = Folder().load(folder_id, level=AccessType.READ, user=user)
            if child is None:
                raise RestException(f'Camera folder for "{name}" was not found', code=404)
            if name == multicam_default_display:
                default_camera_folder = child
            cam_type = cam_info.get('type') or fromMeta(child, constants.TypeMarker)
            camera_job: types.MulticamCameraJob = {
                'name': name,
                'folder_id': str(child['_id']),
                'media_type': cam_type,
            }
            if multicam_requires_input:
                camera_job['input_revision'] = crud_annotation.RevisionLogItem().latest(child)
            multicam_cameras.append(camera_job)
        default_cam = next(
            (cam for cam in multicam_cameras if cam['name'] == multicam_default_display),
            None,
        )
        if default_cam is None:
            raise RestException(
                f'defaultDisplay "{multicam_default_display}" is not a configured camera',
                code=400,
            )
        input_type = default_cam['media_type']
        calibration_item_id = crud_dataset.resolve_stereo_calibration_item_id(folder, pipeline)
        needs_calibration = crud_dataset.pipeline_requires_calibration(pipeline)
        if needs_calibration and calibration_item_id is None:
            raise RestException(
                'This pipeline requires a calibration file. '
                'Import or attach a calibration file to the dataset.',
                code=404,
            )

    # Resolve the dataset's optional metadata file for pipelines that opt in via a
    # `# Metadata File: <block>:<key>` header. Scope precedence mirrors what the metadata
    # panel resolves: a single-camera run prefers its own camera's attachment and falls
    # back to the multicam parent's shared one, a stereo/multicam run prefers the shared
    # attachment and falls back to the default display camera's. Every lookup goes through
    # the one resolver that owns "what is this scope's attachment", so a run and the panel
    # never disagree.
    metadata_file_key = (pipeline.get("metadata") or {}).get("metadataFileKey")
    metadata_file_item_id: Optional[str] = None
    if metadata_file_key:
        scope_item_ids = (
            crud_dataset.resolve_metadata_attachment_item_id(scope, user)
            for scope in (folder, multicam_parent, default_camera_folder)
            if scope is not None
        )
        metadata_file_item_id = next((item_id for item_id in scope_item_ids if item_id), None)

    params: types.MulticamPipelineJob = {
        "pipeline": pipeline,
        "input_folder": folder_id_str,
        "input_type": input_type,
        "output_folder": folder_id_str,
        "input_revision": input_revision,
        'user_id': str(user.get('_id', 'unknown')),
        'user_login': user.get('login', 'unknown'),
        'force_transcoded': force_transcoded,
        'runtime_params': runtime_params,
        'kwiver_params': kwiver_params,
        'trained_files': trained_files,
    }
    if output_dataset_name:
        params['output_dataset_name'] = output_dataset_name
    if output_parent_folder_id:
        params['output_parent_folder_id'] = output_parent_folder_id
    if camera_name:
        params['camera_name'] = camera_name
        multi_cam_meta = fromMeta(multicam_parent, constants.MultiCamMarker, default={}) or {}
        if not pipeline_creates_new_dataset(pipeline):
            mode = (pipeline_params or {}).get('singleCameraMode', 'separate')
            if mode not in ('associate', 'separate'):
                raise RestException('Invalid single-camera association mode', code=400)
            cameras = []
            for name in crud_dataset._multicam_camera_order(multi_cam_meta):
                child = Folder().load(
                    multi_cam_meta['cameras'][name]['folderId'],
                    level=AccessType.WRITE if mode == 'associate' else AccessType.READ,
                    user=user,
                    exc=True,
                )
                cameras.append({'name': name, 'folder_id': str(child['_id'])})
            association_calibration = None
            if mode == 'associate':
                if (
                    fromMeta(multicam_parent, constants.SubTypeMarker, default=None) != 'stereo'
                    or len(cameras) != 2
                ):
                    raise RestException(
                        'Detection association in multi-camera mode is not implemented yet.',
                        code=400,
                    )
                calibration_pipeline: types.PipelineDescription = {
                    **pipeline,
                    'metadata': {'requiresCalibration': True},
                }
                association_calibration = crud_dataset.resolve_stereo_calibration_item_id(
                    multicam_parent, calibration_pipeline
                )
                if not association_calibration:
                    raise RestException(
                        'Stereo association requires a loaded calibration file.', code=400
                    )
            params['single_camera'] = {
                'mode': mode,
                'camera': camera_name,
                'cameras': cameras,
                'calibration_item_id': association_calibration,
            }
        default_display = multi_cam_meta.get('defaultDisplay')
        if default_display:
            params['multicam_default_display'] = default_display
    if multicam_cameras:
        params['multicam_cameras'] = multicam_cameras
        params['multicam_default_display'] = multicam_default_display
        params['multicam_requires_input'] = multicam_requires_input
        if calibration_item_id:
            params['calibration_item_id'] = calibration_item_id
        if is_warp_pipeline and reference_camera:
            # Refuse up front when a warped camera has no registration onto
            # camera 1, rather than letting the pipe die at configure time.
            fitted_pairs = [
                key
                for key, value in (
                    (folder.get('meta') or {}).get('cameraHomographies') or {}
                ).items()
                if value and (value.get('AtoB') or value.get('BtoA'))
            ]
            missing = missing_registrations(
                camera_order,
                (pipeline.get('metadata') or {}).get('registrationWarps'),
                fitted_pairs,
            )
            if missing:
                raise RestException(
                    ' '.join(
                        describe_missing_registration(*entry, pipeline['name']) for entry in missing
                    ),
                    code=400,
                )
            registration_pairs = build_registration_pairs(folder.get('meta') or {})
            if any(
                pair.get('leftToRight') or pair.get('rightToLeft') for pair in registration_pairs
            ):
                params['multicam_registration'] = {
                    'reference': reference_camera,
                    'pairs': registration_pairs,
                }
    if metadata_file_key and metadata_file_item_id:
        params['metadata_file_key'] = metadata_file_key
        params['metadata_file_item_id'] = metadata_file_item_id
    job_title = f"Running {pipeline['name']} on {str(folder['name'])}"
    if multicam_parent is not None and camera_name:
        job_title = (
            f"Running {pipeline['name']} on {str(multicam_parent['name'])} "
            f"with camera: {camera_name}"
        )

    newjob = tasks.run_pipeline.apply_async(
        queue="pipelines",
        kwargs=dict(
            params=params,
            girder_job_title=job_title,
            girder_client_token=str(token["_id"]),
            girder_job_type="pipelines",
        ),
    )
    job = _persist_async_job_metadata(
        newjob,
        access_source=folder,
        **{
            constants.JOBCONST_DATASET_ID: job_dataset_id,
            constants.JOBCONST_PARAMS: params,
            constants.JOBCONST_CREATOR: str(user['_id']),
        },
    )
    if metadata_file_key and not metadata_file_item_id:
        # Same shape as the missing-calibration notice the task writes: the run continues
        # without the `-s <block>:<key>=<path>` setting, so say so instead of dropping it.
        Job().updateJob(
            job,
            log=(
                f'Warning: {pipeline["pipe"]} declares metadata file key {metadata_file_key} '
                'but this dataset has no metadata attachment; '
                'running without the metadata file setting\n'
            ),
        )
    # Inform Client of new Job added in inactive state
    Notification(
        type='job_status',
        data=job,
        user=user,
    ).flush()
    return job


def export_trained_pipeline(
    user: types.GirderUserModel,
    model_folder: types.GirderModel,
    export_folder: types.GirderModel,
) -> types.GirderModel:
    model_folder_id_str = str(model_folder["_id"])
    export_folder_id_str = str(export_folder['_id'])
    trained_files = trained_pipelines.files_to_enforce(user, model_folder)
    token = Token().createToken(user=user, days=constants.JOB_TOKEN_LEASE_DAYS)

    params: types.PipelineJob = {
        "input_folder": model_folder_id_str,
        "output_folder": export_folder_id_str,
        "output_name": "model.onnx",
        "trained_files": trained_files,
        'user_id': str(user.get('_id', 'unknown')),
        'user_login': user.get('login', 'unknown'),
    }
    newjob = tasks.export_trained_pipeline.apply_async(
        queue="pipelines",
        kwargs=dict(
            params=params,
            girder_job_title=f"Exporting {str(model_folder['name'])} to ONNX",
            girder_client_token=str(token["_id"]),
            girder_job_type="export",
        ),
    )

    job = _persist_async_job_metadata(
        newjob,
        access_source=model_folder,
        **{
            constants.JOBCONST_PARAMS: params,
            constants.JOBCONST_CREATOR: str(user['_id']),
        },
    )
    # Inform Client of new Job added in inactive state
    Notification(
        type='job_status',
        data=job,
        user=user,
    ).flush()
    return job


def training_output_folder(user: types.GirderUserModel) -> types.GirderModel:
    """Ensure that the user has a training results folder."""
    viameFolder = Folder().createFolder(
        user,
        constants.ViameDataFolderName,
        description="VIAME data storage.",
        parentType="user",
        public=False,
        creator=user,
        reuseExisting=True,
    )

    return Folder().createFolder(
        viameFolder,
        constants.TrainingOutputFolderName,
        description="Results from VIAME model training are placed here.",
        public=False,
        creator=user,
        reuseExisting=True,
    )


def resolve_training_time_limit(
    requested_hours: Optional[float], max_hours: Optional[float]
) -> Optional[int]:
    """
    Seconds a training job may run once started, or None for no limit.

    With a server maximum the job always gets a limit: the requested one,
    which may not exceed the maximum, or the maximum itself.
    """
    if requested_hours is not None and max_hours is not None and requested_hours > max_hours:
        raise RestException(
            f'The training time limit cannot exceed {max_hours:g} hours on this server'
        )
    hours = requested_hours if requested_hours is not None else max_hours
    return max(1, int(hours * 3600)) if hours is not None else None


def resolve_training_config(config: str) -> str:
    """Allow only installed configurations: the worker reads the file at this path."""
    static_job_configs = Setting().get(constants.SETTINGS_CONST_JOBS_CONFIGS) or {}
    configs = (static_job_configs.get('training') or {}).get('configs') or []
    # Servers that have not rescanned their pipelines still list bare filenames
    if config not in [entry if isinstance(entry, str) else entry['name'] for entry in configs]:
        raise RestException(f'No such training configuration: {config}')
    return config


def resolve_fine_tune_model(
    user: types.GirderUserModel, model: types.TrainingModelTuneArgs
) -> Tuple[dict, Optional[List[TrainedFile]]]:
    """
    The model to start training from, as the worker needs it, and the files it may use.

    Models in Girder are listed as "<folder name> - <file name>"; the worker needs the file name.
    """
    if model.folderId:
        folder = trained_pipelines.load_model_folder(user, model.folderId)
        filename = model.name.removeprefix(f"{folder['name']} - ")
        files = trained_pipelines.files_to_enforce(user, folder, filename)
        return {**model.model_dump(), 'name': filename, 'path': None}, files
    static_job_configs = Setting().get(constants.SETTINGS_CONST_JOBS_CONFIGS) or {}
    for installed in (static_job_configs.get('models') or {}).values():
        if installed.get('path') == model.path and model.path:
            return model.model_dump(), None
    raise RestException(f'No such model to train from: {model.name}')


def run_training(
    user: types.GirderUserModel,
    token: types.GirderModel,
    bodyParams: RunTrainingArgs,
    pipelineName: str,
    config: str,
    annotatedFramesOnly: bool,
    force_transcoded=False,
) -> types.GirderModel:
    dataset_input_list: List[Tuple[str, int]] = []
    dataset_splits: Dict[str, str] = {}
    if len(bodyParams.folderIds) == 0:
        raise RestException("No folderIds in param")

    for folderId in bodyParams.folderIds:
        folder = Folder().load(folderId, level=AccessType.READ, user=user)
        if folder is None:
            raise RestException(f"Cannot access folder {folderId}")
        # A stereo or multicamera dataset trains as its selected cameras, each
        # a dataset of its own; a camera takes the split labeled on its dataset.
        dataset_split = fromMeta(folder, 'trainingSplit')
        multicam_owner = crud.get_multicam_owner_folder(folder)
        if dataset_split not in constants.TrainingSplits and multicam_owner is not None:
            dataset_split = fromMeta(multicam_owner, 'trainingSplit')
        for dataset in crud.training_camera_folders(user, folder, bodyParams.trainingCameras):
            dataset_id = str(dataset['_id'])
            crud.getCloneRoot(user, dataset)
            dataset_input_list.append(
                (dataset_id, crud_annotation.RevisionLogItem().latest(dataset))
            )
            split = (
                dataset_split
                if dataset_split in constants.TrainingSplits
                else fromMeta(dataset, 'trainingSplit')
            )
            if split in constants.TrainingSplits:
                dataset_splits[dataset_id] = split

    if dataset_input_list and all(
        dataset_splits.get(folderId, 'train') != 'train' for folderId, _ in dataset_input_list
    ):
        raise RestException(
            'Every selected dataset is labeled validation or test; '
            'at least one must be available for training'
        )

    config = resolve_training_config(config)
    # Use a plain dict for model so serialization (Celery/MongoDB) never sees a Pydantic model
    fineTuneModel = None
    trained_files = None
    if bodyParams.fineTuneModel:
        fineTuneModel, trained_files = resolve_fine_tune_model(user, bodyParams.fineTuneModel)

    timeout_seconds = resolve_training_time_limit(
        bodyParams.timeLimitHours, worker_capabilities.get_max_training_hours()
    )

    # Ensure the folder to upload results to exists
    results_folder = training_output_folder(user)
    if Folder().findOne({'parentId': results_folder['_id'], 'name': pipelineName}):
        raise RestException(
            f'Output pipeline "{pipelineName}" already exists, please choose a different name'
        )
    output_key, output_key_hash = trained_pipelines.new_output_key()
    params: types.TrainingJob = {
        'results_folder_id': results_folder['_id'],
        'dataset_input_list': dataset_input_list,
        'dataset_splits': dataset_splits,
        'pipeline_name': pipelineName,
        'config': config,
        'annotated_frames_only': annotatedFramesOnly,
        'label_txt': bodyParams.labelText,
        'model': fineTuneModel,
        'trained_files': trained_files,
        'timeout_seconds': timeout_seconds,
        'user_id': user.get('_id', 'unknown'),
        'user_login': user.get('login', 'unknown'),
        'force_transcoded': force_transcoded,
    }
    newjob = tasks.train_pipeline.apply_async(
        queue="training",
        kwargs=dict(
            params=params,
            girder_client_token=str(token["_id"]),
            girder_job_title=(f"Training to create {pipelineName} pipeline"),
            girder_job_type="training",
            girder_job_other_fields={constants.JOBCONST_OUTPUT_KEY_HASH: output_key_hash},
        ),
        # A header, because task arguments are stored on the job
        headers={constants.OUTPUT_KEY_HEADER: output_key},
    )
    return _persist_async_job_metadata(
        newjob,
        **{
            constants.JOBCONST_PARAMS: params,
            constants.JOBCONST_CREATOR: str(user['_id']),
        },
    )


def stop_training(job: types.GirderModel) -> dict:
    """Ask a running training job to stop and keep the best model it has."""
    if 'pipeline_name' not in (job.get(constants.JOBCONST_PARAMS) or {}):
        raise RestException('Only training jobs can be stopped early')
    if job.get('status') != JobStatus.RUNNING:
        raise RestException('Only a running training job can be stopped early')
    if not job.get(constants.JOBCONST_STOP_SUPPORTED):
        raise RestException(
            'This job cannot be stopped early: its trainer has not started or '
            'does not support stopping and keeping its model'
        )
    # updateJob sets only this field, so a concurrent worker status update survives
    Job().updateJob(job, otherFields={constants.JOBCONST_STOP_TRAINING: True}, notify=False)
    return {'stopRequested': True}


def set_training_stop_supported(job: types.GirderModel) -> dict:
    """
    Record that a training job's trainer honours a stop request, and return
    whether there is one. The worker repeats this call to wait for a request.
    """
    if 'pipeline_name' not in (job.get(constants.JOBCONST_PARAMS) or {}):
        raise RestException('Only training jobs can be stopped early')
    if not job.get(constants.JOBCONST_STOP_SUPPORTED):
        job = Job().updateJob(
            job, otherFields={constants.JOBCONST_STOP_SUPPORTED: True}, notify=False
        )
        # Job lists reload on job_status only, and updateJob sends none for otherFields
        owner = User().load(job['userId'], force=True) if job.get('userId') else None
        if owner is not None:
            filtered = Job().filter(job, owner)
            filtered.pop('kwargs', None)
            filtered.pop('log', None)
            Notification(type='job_status', data=filtered, user=owner).flush()
    return {'stopRequested': bool(job.get(constants.JOBCONST_STOP_TRAINING))}


def _scoring_source_dict(source: ScoringSourceModel) -> types.ScoringSourceJob:
    return cast(
        types.ScoringSourceJob,
        {key: value for key, value in source.model_dump().items() if value is not None},
    )


def _scoring_pair_dict(pair: ScoringPairModel) -> types.ScoringPairJob:
    return {
        'computed': _scoring_source_dict(pair.computed),
        'truth': _scoring_source_dict(pair.truth),
    }


def _load_scoring_dataset(
    user: types.GirderUserModel, dataset_id: str, level: int
) -> types.GirderModel:
    folder = Folder().load(dataset_id, level=level, user=user)
    if folder is None:
        raise RestException(f"Cannot access dataset {dataset_id}", code=404)
    crud.verify_dataset(folder)
    if fromMeta(folder, constants.TypeMarker) == constants.MultiType:
        raise RestException(
            'Scoring runs on one camera at a time; choose a camera of the multicamera dataset',
            code=400,
        )
    return folder


def _describe_scoring_source(folder: types.GirderModel, source: types.ScoringSourceJob) -> str:
    if source.get('label'):
        return str(source['label'])
    parts = [str(folder['name'])]
    if source.get('set'):
        parts.append(f"set {source['set']}")
    if source.get('revision') is not None:
        parts.append(f"rev {source['revision']}")
    return ' · '.join(parts)


def run_scoring(
    user: types.GirderUserModel,
    token: types.GirderModel,
    args: RunScoringArgs,
) -> types.GirderModel:
    """Score every pair together; the result is stored on the first pair's computed dataset."""
    storage_dataset_id = args.pairs[0].computed.datasetId
    storage_folder = _load_scoring_dataset(user, storage_dataset_id, AccessType.WRITE)
    storage_id = str(storage_folder['_id'])
    folders: Dict[str, types.GirderModel] = {storage_dataset_id: storage_folder}
    for pair in args.pairs:
        for source in (pair.computed, pair.truth):
            if source.datasetId not in folders:
                folders[source.datasetId] = _load_scoring_dataset(
                    user, source.datasetId, AccessType.READ
                )

    # Attribute the job the way run_pipeline does so the viewer's running-job
    # state (keyed by the multicam parent for camera folders) sees it.
    multicam_parent = crud.get_multicam_parent_folder(storage_folder, user)
    job_dataset_id = str(multicam_parent['_id']) if multicam_parent is not None else storage_id
    if _check_running_jobs(job_dataset_id) or (
        job_dataset_id != storage_id and _check_running_jobs(storage_id)
    ):
        raise RestException(
            (
                f"A job for {job_dataset_id} is already running. "
                "Only one outstanding job may be run at a time for "
                "a dataset."
            )
        )

    pairs = [_scoring_pair_dict(pair) for pair in args.pairs]
    if args.title:
        title = args.title
    else:
        first = pairs[0]
        computed_name = _describe_scoring_source(
            folders[first['computed']['datasetId']], first['computed']
        )
        truth_name = _describe_scoring_source(folders[first['truth']['datasetId']], first['truth'])
        title = f"{computed_name} vs {truth_name}"
        if len(pairs) > 1:
            title += f" (+{len(pairs) - 1} more)"
    params: types.ScoringJob = {
        'pairs': pairs,
        'params': args.params.model_dump(),
        'title': title,
        'results_folder_id': storage_id,
        'user_id': str(user['_id']),
        'user_login': user.get('login', 'unknown'),
    }
    newjob = tasks.run_scoring.apply_async(
        queue="pipelines",
        kwargs=dict(
            params=params,
            girder_job_title=f"Scoring {title}",
            girder_client_token=str(token["_id"]),
            girder_job_type="scoring",
        ),
    )
    job = _persist_async_job_metadata(
        newjob,
        access_source=storage_folder,
        **{
            constants.JOBCONST_DATASET_ID: job_dataset_id,
            constants.JOBCONST_PARAMS: params,
            constants.JOBCONST_CREATOR: str(user['_id']),
        },
    )
    Notification(
        type='job_status',
        data=job,
        user=user,
    ).flush()
    return job


GetDataReturnType = TypedDict(
    'GetDataReturnType',
    {
        'annotations': Optional[types.DIVEAnnotationSchema],
        'meta': Optional[dict],
        'attributes': Optional[dict],
        'type': crud.FileType,
        'hierarchy': NotRequired[Optional[Dict[str, str]]],
        'species': NotRequired[List[str]],
        'has_rle': NotRequired[bool],
        'exec_time': NotRequired[Optional[float]],
    },
)


def _frame_metadata_kept_warning(name: str) -> str:
    """Notice that a file was kept as a frame-metadata sidecar rather than imported."""
    return f'{name} was stored as frame metadata, not annotations; it stays in the dataset folder.'


def _get_data_by_type(
    file: types.GirderModel,
    image_map: Optional[Dict[str, int]] = None,
    configuration_only: bool = False,
) -> Tuple[Optional[GetDataReturnType], Optional[List[str]]]:
    """
    Given an arbitrary Girder file model, figure out what kind of file it is and
    parse it appropriately.

    Any given file type can result in updates to annotations, metadata, and/or attributes

    :param file: Girder file model
    :param image_map: Mapping of image names to frame numbers
    """
    if file is None:
        return None, None
    file_generator = File().download(file, headers=False)()
    file_string = b"".join(list(file_generator)).decode()
    data_dict = None
    warnings = None

    # Discover the type of the mystery file
    if constants.speciesTextRegex.search(file.get('name', '')):
        # Declared by name: a TXT/CSV species list has no header to tell it from annotations.
        listed = species.load_species_text(file_string, csv=file['exts'][-1].lower() == 'csv')
        return {
            'annotations': None,
            'meta': None,
            'attributes': None,
            'type': crud.FileType.COCO_SPECIES_LIST,
            'hierarchy': listed.hierarchy,
            'species': listed.names,
        }, listed.warnings
    if file['exts'][-1] == 'csv':
        as_type = crud.FileType.VIAME_CSV
    elif file['exts'][-1] == 'json':
        try:
            data_dict = json.loads(file_string)
        except json.JSONDecodeError:
            if configuration_only:
                return None, None
            raise
        if type(data_dict) is list:
            if configuration_only:
                return None, None
            raise RestException('No array-type json objects are supported')
        if configuration_only and not isinstance(data_dict, dict):
            return None, None
        if kwcoco.is_coco_species_list(data_dict):
            # Checked before is_coco_json: a category-only document declares the classes a
            # dataset may use and carries no annotations to import.
            as_type = crud.FileType.COCO_SPECIES_LIST
        elif kwcoco.is_coco_json(data_dict):
            as_type = crud.FileType.COCO_JSON
        elif models.MetadataMutable.is_dive_configuration(data_dict):
            hierarchy_present = 'typeHierarchy' in data_dict
            raw_hierarchy = data_dict.get('typeHierarchy')
            if hierarchy_present:
                normalize_type_hierarchy(raw_hierarchy)
            data_dict = models.MetadataMutable(**data_dict).model_dump(exclude_none=True)
            if hierarchy_present:
                # Pydantic drops explicit null. Preserve the raw instruction so additive
                # import can distinguish an empty no-op from an explicit deletion.
                data_dict['typeHierarchy'] = raw_hierarchy
            as_type = crud.FileType.DIVE_CONF
        else:
            as_type = crud.FileType.DIVE_JSON
    elif file['exts'][-1] in ['yml', 'yaml']:
        as_type = crud.FileType.MEVA_KPF
    else:
        raise RestException('Got file of unknown and unusable type')

    if configuration_only and as_type not in (
        crud.FileType.DIVE_CONF,
        crud.FileType.COCO_JSON,
        crud.FileType.COCO_SPECIES_LIST,
    ):
        return None, None

    # Parse the file as the now known type
    if as_type == crud.FileType.VIAME_CSV:
        rows = file_string.splitlines()
        (
            converted,
            attributes,
            warnings,
            fps,
            datasetInfo,
        ) = viame.load_csv_as_tracks_and_attributes(rows, image_map)
        meta = {
            **({'fps': fps} if fps is not None else {}),
            **({'datasetInfo': datasetInfo} if datasetInfo else {}),
        }
        return {
            'annotations': converted,
            'meta': meta,
            'attributes': attributes,
            'type': as_type,
            'exec_time': viame.load_exec_time(rows),
        }, warnings
    if as_type == crud.FileType.MEVA_KPF:
        converted, attributes = kpf.convert(kpf.load(file_string))
        return {
            'annotations': converted,
            'meta': None,
            'attributes': attributes,
            'type': as_type,
        }, warnings

    # All filetypes below are JSON, so if as_type was specified, it needs to be loaded.
    if data_dict is None:
        data_dict = json.loads(file_string)
    if as_type == crud.FileType.COCO_SPECIES_LIST:
        repeated = kwcoco.repeated_category_names(data_dict)
        if repeated:
            # A species list is imported for its classes. A repeated name is ambiguous, and
            # it would also silently cost the file its hierarchy, so the import fails before
            # anything is written rather than declaring the de-duplicated names.
            raise RestException(species_list_repeats_message(repeated))
        species_hierarchy, species_warnings = kwcoco.type_hierarchy_from_categories(data_dict)
        return {
            'annotations': None,
            'meta': None,
            'attributes': None,
            'type': as_type,
            'hierarchy': species_hierarchy,
            'species': kwcoco.species_list_from_categories(data_dict),
        }, species_warnings or warnings
    if as_type == crud.FileType.COCO_JSON:
        hierarchy, hierarchy_warnings = kwcoco.type_hierarchy_from_categories(data_dict)
        coco_fps = kwcoco.frame_rate_from_coco(data_dict)
        has_rle = kwcoco.coco_contains_rle(data_dict)
        # RLE decode is expensive; configuration staging only needs hierarchy/fps.
        # Full track conversion is deferred to a convert-style job when skipJobs
        # is false, or done below when importing synchronously.
        if configuration_only and has_rle:
            datasetInfo = (data_dict.get('info') or {}).get('dive_dataset_info') or {}
            coco_meta = {
                **({"datasetInfo": datasetInfo} if datasetInfo else {}),
                **({'fps': coco_fps} if coco_fps is not None else {}),
            }
            return {
                'annotations': None,
                'meta': coco_meta or None,
                'attributes': None,
                'type': as_type,
                'hierarchy': hierarchy,
                'has_rle': True,
            }, hierarchy_warnings or warnings
        (
            converted,
            attributes,
            coco_warnings,
            datasetInfo,
        ) = kwcoco.load_coco_as_tracks_and_attributes(data_dict)
        coco_meta = {
            **({"datasetInfo": datasetInfo} if datasetInfo else {}),
            **({'fps': coco_fps} if coco_fps is not None else {}),
        }
        return {
            'annotations': converted,
            'meta': coco_meta or None,
            'attributes': attributes,
            'type': as_type,
            'hierarchy': hierarchy,
            'has_rle': has_rle,
        }, (coco_warnings + hierarchy_warnings) or warnings
    if as_type == crud.FileType.DIVE_CONF:
        return {
            'annotations': None,
            'meta': data_dict,
            'attributes': None,
            'type': as_type,
        }, warnings
    if as_type == crud.FileType.DIVE_JSON:
        migrated = dive.migrate(data_dict)
        annotations, attributes = viame.load_json_as_track_and_attributes(data_dict)
        dive_fps = dive.frame_rate_from_dive(data_dict)
        return {
            'annotations': migrated,
            'meta': {'fps': dive_fps} if dive_fps is not None else None,
            'attributes': attributes,
            'type': as_type,
        }, warnings
    return None, None


def resolve_imported_dataset_info(existing: types.DatasetInfo, meta: dict, additive: bool) -> dict:
    """Return ``meta`` with its ``datasetInfo`` reconciled against the dataset's ``existing`` block.

    datasetInfo follows the import "Overwrite" checkbox, mirroring annotations: Overwrite
    (``additive=False``) replaces the block; additive merges per-key with imported values
    winning, so a re-import never clobbers station metadata the file omits. A file carrying
    no datasetInfo leaves ``existing`` untouched in either mode. Inputs are not mutated.
    """
    imported = meta.get('datasetInfo')
    if not imported:
        return meta
    resolved = {**existing, **imported} if additive else imported
    return {**meta, 'datasetInfo': resolved}


def _attach_swept_sidecar(folder: types.GirderModel, item: types.GirderModel):
    """Record a swept sidecar as the folder's explicit metadata attachment.

    Girder's save is a full-document replace and async jobs (convert_video) write folder
    meta while this sweep runs, so refresh first or their keys (annotate, originalFps,
    ffprobe_info) are replaced with this stale in-memory copy.
    """
    crud.refresh_folder_document(folder)
    folder['meta'][constants.MetadataFileItemIdMarker] = str(item['_id'])
    folder['meta'][constants.MetadataFileOriginalNameMarker] = item['name']
    Folder().save(folder)


def _unprocessed_data_items(folder: types.GirderModel) -> list:
    return list(
        Folder().childItems(
            folder,
            filters={
                "$and": [
                    {
                        "$or": [
                            {"lowerName": {"$regex": constants.csvRegex}},
                            {"lowerName": {"$regex": constants.jsonRegex}},
                            {"lowerName": {"$regex": constants.ymlRegex}},
                            {"lowerName": {"$regex": constants.speciesTextRegex}},
                            # Reserved sidecar names include .txt, which no annotation
                            # extension covers. Sweeping them keeps all six behaving
                            # identically instead of leaving .txt undiscovered.
                            frame_metadata.frame_metadata_source_name_query(),
                        ]
                    },
                    # Frame-metadata sidecars are marked processed but stay in the dataset
                    # folder; excluding them here keeps a left-in-place sidecar from being
                    # re-swept on a later postprocess.
                    {f'meta.{constants.ProcessedMarker}': {'$ne': True}},
                ]
            },
            # Processing order: oldest to newest
            sort=[("created", pymongo.ASCENDING)],
        )
    )


def _has_competing_annotation_imports(
    configuration_plan: dict,
    rle_item_ids: Set[str],
    folder: types.GirderModel,
    user: types.GirderUserModel,
) -> bool:
    """True when the sync sweep would import annotations besides deferred RLE files.

    Deferring RLE always finishes after the sync ``process_items`` pass. With
    ``additive=False``, that follow-up calls ``save_annotations(..., overwrite=True)``
    and would wipe tracks imported moments earlier from co-uploaded CSV/JSON/KPF.
    Keep RLE on the sync path whenever another annotation source shares the batch so
    creation-order overwrite semantics stay intact.
    """
    _, is_declared_sidecar = _declared_sidecar_predicate(folder, user)
    parsed_json_items = configuration_plan['parsed_json_items']
    for item in configuration_plan['unprocessed_items']:
        item_id = str(item['_id'])
        if item_id in rle_item_ids or is_declared_sidecar(item):
            continue
        name = item['name']
        if constants.speciesTextRegex.search(name):
            continue
        if constants.csvRegex.search(name) or constants.ymlRegex.search(name):
            return True
        cached = parsed_json_items.get(item_id)
        if cached is not None:
            _file, results, _warnings = cached
            if results.get('annotations'):
                return True
    return False


def _declared_sidecar_predicate(folder: types.GirderModel, user: types.GirderUserModel):
    """Return the folder's attachment item id and a predicate identifying declared sidecars.

    Configuration staging and the import loop must agree on which items are sidecars, so
    both resolve the attachment through this one helper.
    """
    attachment_item_id = crud_dataset.resolve_metadata_attachment_item_id(folder, user)

    def is_declared_sidecar(item: types.GirderModel) -> bool:
        return str(item['_id']) == attachment_item_id or (
            frame_metadata.is_frame_metadata_source_name(item['name'])
        )

    return attachment_item_id, is_declared_sidecar


def _parse_data_item(
    item: types.GirderModel,
    file: types.GirderModel,
    image_map=None,
    configuration_only=False,
):
    try:
        results, warnings = _get_data_by_type(
            file,
            image_map=image_map,
            configuration_only=configuration_only,
        )
    except TypeHierarchyError as error:
        raise crud.hierarchy_rest_error(error) from error
    except Exception as error:
        Item().remove(item)
        if isinstance(error, (ValueError, KeyError, IndexError)):
            hint = (
                ' If this file is frame metadata rather than annotations, upload it '
                'in the "Metadata File (Optional)" field on the upload page, or rename '
                'it to frame-metadata.csv and re-upload.'
                if constants.csvRegex.search(file['name'])
                and not constants.speciesTextRegex.search(file['name'])
                else ''
            )
            raise RestException(f'Failed to import {file["name"]}: {error}{hint}') from error
        raise RestException(f'{file["name"]} was not a supported file type: {error}') from error
    if results is None and not configuration_only:
        Item().remove(item)
        raise RestException(f'Unknown file type for {file["name"]}')
    return results, warnings


def _fresh_folder_snapshot(folder: types.GirderModel) -> types.GirderModel:
    fresh = Folder().load(folder['_id'], force=True)
    return cast(types.GirderModel, fresh) if isinstance(fresh, dict) else folder


class HierarchyInstruction(NamedTuple):
    present: bool
    hierarchy: object
    soft_warning: Optional[str] = None


def _resolve_configuration_hierarchy(
    existing: object,
    instructions: List[HierarchyInstruction],
    additive: bool,
) -> Tuple[HierarchyWrite, List[str]]:
    candidate = existing
    final_write: HierarchyWrite = {'action': 'none'}
    soft_warnings: List[str] = []
    for instruction in instructions:
        try:
            next_write = resolve_type_hierarchy(
                candidate,
                instruction.present,
                instruction.hierarchy,
                'additive' if additive or instruction.soft_warning is not None else 'overwrite',
            )
        except TypeHierarchyError as error:
            if instruction.soft_warning is None:
                raise
            soft_warnings.append(instruction.soft_warning.format(reason=error.reason))
            continue
        if next_write['action'] == 'set':
            candidate = next_write['hierarchy']
            final_write = next_write
        elif next_write['action'] == 'delete':
            candidate = None
            final_write = next_write
    return final_write, soft_warnings


def species_list_repeats_message(repeated: List[str]) -> str:
    """Mirrors ``speciesListRepeatsMessage`` in the desktop importer."""
    return (
        f"Species list repeats category names: {', '.join(repeated)}. "
        "No configuration was changed."
    )


def _declare_species_types(
    existing: Dict[str, dict],
    names: List[str],
    additive: bool,
) -> Dict[str, dict]:
    """Fold one species list into a dataset's declared type styling.

    DIVE stores the declared type list as the keys of ``customTypeStyling``; a name with no
    style of its own renders in the ordinal palette, so declaring a species costs an empty
    entry. Overwrite makes the file the whole declaration and drops the types it omits,
    keeping the styles of the ones it names. Additive adds what is missing and keeps every
    type already declared. Neither mode can orphan annotations: a type a track uses is
    listed from its confidence pairs whether or not it is declared here.
    """
    declared = {name: existing.get(name, {}) for name in names}
    return {**existing, **declared} if additive else declared


def _prepare_configuration_imports(
    folder: types.GirderModel,
    user: types.GirderUserModel,
    additive: bool,
) -> dict:
    """Resolve and stage every configuration file without changing dataset state."""
    fresh_folder = _fresh_folder_snapshot(folder)
    parent = crud.get_multicam_parent_folder(fresh_folder, user)
    fresh_parent = _fresh_folder_snapshot(parent) if parent is not None else None
    canonical = fresh_parent if fresh_parent is not None else fresh_folder
    config_results = []
    hierarchy_instructions = []
    species_declarations: List[List[str]] = []
    parsed_json_items = {}
    item_files = {}

    _attachment_item_id, is_declared_sidecar = _declared_sidecar_predicate(folder, user)
    unprocessed_items = _unprocessed_data_items(folder)
    for item in unprocessed_items:
        file: Optional[types.GirderModel] = next(Item().childFiles(item), None)
        if file is None:
            raise RestException('Item had no associated files')
        item_files[str(item['_id'])] = file
        # A declared sidecar is frame metadata, never configuration; parsing it here
        # would let a frame-metadata.json contribute a typeHierarchy instruction.
        if is_declared_sidecar(item):
            continue
        is_json = bool(file.get('exts')) and file['exts'][-1] == 'json'
        if not is_json and not constants.speciesTextRegex.search(file.get('name', '')):
            continue
        results, warnings = _parse_data_item(item, file, configuration_only=True)
        if results is None:
            continue
        parsed_json_items[str(item['_id'])] = (file, results, warnings)
        if results['type'] == crud.FileType.COCO_SPECIES_LIST:
            declared_names = results.get('species') or []
            if declared_names:
                species_declarations.append(declared_names)
            # A species list is imported for its classes, so an unusable hierarchy fails the
            # import outright rather than degrading to a flat list the way the category block
            # of an annotation file does. A list that declares no supercategory sends an empty
            # map: Overwrite clears the stored hierarchy along with the types it replaces,
            # while an additive import leaves it alone.
            hierarchy_instructions.append(
                HierarchyInstruction(True, results.get('hierarchy') or {})
            )
            continue
        if results['type'] == crud.FileType.COCO_JSON:
            coco_hierarchy = results.get('hierarchy')
            if coco_hierarchy is not None:
                hierarchy_instructions.append(
                    HierarchyInstruction(
                        True,
                        coco_hierarchy,
                        kwcoco.SUPERCATEGORY_INVALID_WARNING,
                    )
                )
            continue
        if results['type'] != crud.FileType.DIVE_CONF:
            continue
        meta = results['meta'] or {}
        hierarchy_instructions.append(
            HierarchyInstruction('typeHierarchy' in meta, meta.get('typeHierarchy'))
        )
        config_results.append(results)

    if (
        hierarchy_instructions
        and parent is None
        and crud.get_multicam_owner_folder(fresh_folder) is not None
    ):
        raise RestException(
            'Write access to the multicamera parent is required ' 'to change its type hierarchy.',
            code=403,
        )

    try:
        hierarchy_write, _ = _resolve_configuration_hierarchy(
            fromMeta(canonical, 'typeHierarchy'),
            hierarchy_instructions,
            additive,
        )
    except TypeHierarchyError as error:
        raise crud.hierarchy_rest_error(error) from error

    staged_meta = {}
    staged_parent_meta = {}
    working_dataset_info = fromMeta(fresh_folder, 'datasetInfo', {})
    working_parent_dataset_info = (
        fromMeta(fresh_parent, 'datasetInfo', {}) if fresh_parent is not None else {}
    )
    for results in config_results:
        meta = dict(results['meta'] or {})
        meta.pop('typeHierarchy', None)
        meta = resolve_imported_dataset_info(working_dataset_info, meta, additive)
        if 'datasetInfo' in meta:
            working_dataset_info = meta['datasetInfo']
        staged_meta.update(meta)
        if parent is not None:
            shared_meta = crud.pick_multicam_shared_mutable(results['meta'] or {})
            shared_meta.pop('typeHierarchy', None)
            shared_meta = resolve_imported_dataset_info(
                working_parent_dataset_info, shared_meta, additive
            )
            if 'datasetInfo' in shared_meta:
                working_parent_dataset_info = shared_meta['datasetInfo']
            staged_parent_meta.update(shared_meta)

    # Species lists are folded in after the DIVE configuration files so a list always
    # declares against the styling those files staged, never the other way around.
    if species_declarations:

        def declare(styles: dict) -> dict:
            for names in species_declarations:
                styles = _declare_species_types(styles, names, additive)
            return styles

        staged_meta['customTypeStyling'] = declare(
            dict(
                staged_meta.get('customTypeStyling')
                or fromMeta(fresh_folder, 'customTypeStyling', {})
            )
        )
        if fresh_parent is not None:
            staged_parent_meta['customTypeStyling'] = declare(
                dict(
                    staged_parent_meta.get('customTypeStyling')
                    or fromMeta(fresh_parent, 'customTypeStyling', {})
                )
            )

    preflight_meta = apply_hierarchy_write(staged_meta, hierarchy_write)
    preflight_parent_meta = (
        apply_hierarchy_write(staged_parent_meta, hierarchy_write) if parent is not None else {}
    )
    if preflight_meta:
        models.MetadataMutable(**preflight_meta)
    if preflight_parent_meta:
        models.MetadataMutable(**preflight_parent_meta)

    return {
        'parent': parent,
        'unprocessed_items': unprocessed_items,
        'item_files': item_files,
        'parsed_json_items': parsed_json_items,
        'hierarchy_instructions': hierarchy_instructions,
        'additive': additive,
        'staged_meta': staged_meta,
        'staged_parent_meta': staged_parent_meta,
        'applied': False,
    }


def _apply_configuration_imports(
    folder: types.GirderModel,
    configuration_plan: dict,
) -> HierarchyWrite:
    if configuration_plan['applied']:
        return configuration_plan['hierarchy_write']
    parent = configuration_plan['parent']
    canonical = parent if parent is not None else folder
    fresh_canonical = _fresh_folder_snapshot(canonical)
    promoted_write: HierarchyWrite = {'action': 'none'}
    existing_hierarchy = fromMeta(fresh_canonical, 'typeHierarchy')
    if parent is not None:
        fresh_camera = _fresh_folder_snapshot(folder)
        camera_hierarchy = fromMeta(fresh_camera, 'typeHierarchy')
        if camera_hierarchy is not None:
            try:
                promoted_write = resolve_type_hierarchy(
                    existing_hierarchy,
                    True,
                    camera_hierarchy,
                    'additive',
                )
            except TypeHierarchyError as error:
                configuration_plan.setdefault('warnings', []).append(
                    f'Camera "{folder["name"]}" type hierarchy was skipped: {error.reason}'
                )
            else:
                if promoted_write['action'] == 'set':
                    existing_hierarchy = promoted_write['hierarchy']
    try:
        hierarchy_write, soft_warnings = _resolve_configuration_hierarchy(
            existing_hierarchy,
            configuration_plan['hierarchy_instructions'],
            configuration_plan['additive'],
        )
    except TypeHierarchyError as error:
        raise crud.hierarchy_rest_error(error) from error
    if soft_warnings:
        configuration_plan.setdefault('warnings', []).extend(soft_warnings)
    if hierarchy_write['action'] == 'none':
        hierarchy_write = promoted_write

    additive = configuration_plan['additive']
    staged_meta = dict(configuration_plan['staged_meta'])
    staged_parent_meta = (
        apply_hierarchy_write(configuration_plan['staged_parent_meta'], hierarchy_write)
        if parent is not None
        else {}
    )
    if parent is None:
        staged_meta = apply_hierarchy_write(staged_meta, hierarchy_write)
    hierarchy_mode: Literal['save', 'additive'] = 'additive' if additive else 'save'
    if staged_meta:
        crud_dataset.update_metadata(folder, staged_meta, False, hierarchy_mode=hierarchy_mode)
    if parent is not None:
        if staged_parent_meta:
            crud_dataset.update_metadata(
                parent, staged_parent_meta, False, hierarchy_mode=hierarchy_mode
            )
        if crud_dataset.remove_camera_type_hierarchy(folder):
            configuration_plan.setdefault('warnings', []).append(
                f'Removed a type hierarchy stored on camera {folder["name"]}; '
                'the type hierarchy for a multicamera dataset is stored on the parent.'
            )
    configuration_plan['hierarchy_write'] = hierarchy_write
    configuration_plan['applied'] = True
    return hierarchy_write


def process_items(
    folder: types.GirderModel,
    user: types.GirderUserModel,
    additive=False,
    additivePrepend='',
    annotation_set='',
    configuration_plan=None,
):
    """
    Discover unprocessed items in a dataset and process them by type in order of creation
    """
    if configuration_plan is None:
        configuration_plan = _prepare_configuration_imports(folder, user, additive)
    _apply_configuration_imports(folder, configuration_plan)
    unprocessed_items = configuration_plan['unprocessed_items']
    item_files = configuration_plan['item_files']
    parent = configuration_plan['parent']
    parsed_json_items = configuration_plan['parsed_json_items']

    attachment_item_id, is_declared_sidecar = _declared_sidecar_predicate(folder, user)
    aggregate_warnings: List[str] = list(configuration_plan.get('warnings', []))

    # This sweep is also the convergence point for headless writers (assetstore/S3 import),
    # where nobody picked these files and nothing can be corrected pre-upload. Attachment
    # ambiguity degrades to a warning rather than raising: a raise strips the folder's retry
    # marker and leaves fps at -1, so the folder would never converge.
    reserved_items = [
        item
        for item in unprocessed_items
        if frame_metadata.is_frame_metadata_source_name(item['name'])
    ]
    if attachment_item_id is None and len(reserved_items) > 1:
        # The extras stay in the folder, so the remedy is to delete all but one and
        # re-import; nothing is marked, so there is nothing to undo.
        reserved_names = ', '.join(item['name'] for item in reserved_items)
        aggregate_warnings.append(
            f'More than one metadata file was found in the dataset folder: {reserved_names}. '
            'None was attached; keep one and re-import.'
        )

    # Import the oldest annotation CSV and name the rest in a warning rather than failing.
    annotation_csv_items = [
        item
        for item in unprocessed_items
        if constants.csvRegex.search(item['name'])
        and not constants.speciesTextRegex.search(item['name'])
        and not is_declared_sidecar(item)
    ]
    skipped_csv_items = annotation_csv_items[1:]
    if skipped_csv_items:
        skipped_names = ', '.join(item['name'] for item in skipped_csv_items)
        aggregate_warnings.append(
            f'Imported annotations from {annotation_csv_items[0]["name"]} only; '
            f'skipped {skipped_names}. A dataset imports one annotation CSV at a time.'
        )
        skipped_ids = {str(item['_id']) for item in skipped_csv_items}
        unprocessed_items = [
            item for item in unprocessed_items if str(item['_id']) not in skipped_ids
        ]

    # image_map (extension-stripped media stems) feeds the VIAME parser and only exists for
    # image-sequence folders. Skip the media walk entirely when only sidecars are present:
    # a declared sidecar is classified by name and never joined here.
    image_map = None
    if fromMeta(folder, constants.TypeMarker) == constants.ImageSequenceType and any(
        not is_declared_sidecar(item) for item in unprocessed_items
    ):
        image_map = crud.valid_image_names_dict(crud.valid_images(folder, user))

    auxiliary = None
    for item in unprocessed_items:
        file = item_files[str(item['_id'])]

        # The single classification point: a declared sidecar is identified by attachment
        # identity or reserved name and never reaches the annotation classifier. Keep it in
        # the dataset folder for read-time discovery and mark it processed so it is not
        # re-swept, but never import it as annotations, move it, or remove it.
        if is_declared_sidecar(item):
            if str(item['_id']) == attachment_item_id and not fromMeta(
                folder, constants.MetadataFileItemIdMarker
            ):
                _attach_swept_sidecar(folder, item)
            # Tag for Girder UI; folder locator alone is not visible on the item.
            item['meta'][constants.FrameMetadataFileMarker] = 'true'
            item['meta'][constants.ProcessedMarker] = True
            Item().save(item)
            aggregate_warnings.append(_frame_metadata_kept_warning(file['name']))
            continue

        # Configuration staging already parsed and validated every JSON item; reuse that
        # result so an import is not parsed twice and cannot disagree with the plan.
        # RLE-bearing COCO is staged without annotations so the request thread stays
        # light; re-parse fully when this sync import path actually consumes the file.
        cached = parsed_json_items.get(str(item['_id']))
        if cached is not None:
            _cached_file, results, warnings = cached
            if results.get('has_rle') and results.get('annotations') is None:
                results, warnings = _parse_data_item(item, file, image_map)
        else:
            results, warnings = _parse_data_item(item, file, image_map)
        if warnings:
            aggregate_warnings += warnings

        if auxiliary is None:
            auxiliary = crud.get_or_create_auxiliary_folder(folder, user)
        item['meta'][constants.ProcessedMarker] = True
        Item().move(item, auxiliary)
        if results['annotations']:
            updated_tracks = results['annotations']['tracks'].values()
            if additive:  # get annotations and add them to the end
                tracks = crud_annotation.add_annotations(
                    folder, results['annotations']['tracks'], additivePrepend
                )
                updated_tracks = tracks.values()
            pipeline = item['meta'].get('pipeline')
            if isinstance(pipeline, dict):  # set by the pipeline job on the output it uploads
                description = f'Pipeline {pipeline.get("name", "")} wrote {file["name"]}'
            else:
                description = f'Import {results["type"].name} from {file["name"]}'
            # The pipeline job times every run; VIAME itself only reports it for trackers.
            exec_time = viame.valid_exec_time(item['meta'].get('exec_time')) or results.get(
                'exec_time'
            )
            if exec_time is None and additive:
                exec_time = crud_annotation.RevisionLogItem().exec_time(folder, set=annotation_set)
            crud_annotation.save_annotations(
                folder,
                user,
                upsert_tracks=updated_tracks,
                upsert_groups=results['annotations']['groups'].values(),
                overwrite=True,
                description=description,
                set=annotation_set,
                exec_time=exec_time,
            )
        if results['attributes']:
            crud.saveImportAttributes(folder, results['attributes'], user)
        if results['meta'] and results['type'] != crud.FileType.DIVE_CONF:
            meta = resolve_imported_dataset_info(
                fromMeta(folder, 'datasetInfo', {}), results['meta'], additive
            )
            crud_dataset.update_metadata(folder, meta, False)
        # Mutable config (styling, thresholds, attributes, ...) is loaded by the
        # viewer from the multicam parent's metadata, so an import targeted at
        # one camera must update the parent too (mirrors desktop dataFileImport).
        if parent is not None:
            if results['attributes']:
                crud.saveImportAttributes(parent, results['attributes'], user)
            shared_meta = (
                crud.pick_multicam_shared_mutable(results['meta'] or {})
                if results['type'] != crud.FileType.DIVE_CONF
                else {}
            )
            if shared_meta:
                parent_meta = resolve_imported_dataset_info(
                    fromMeta(parent, 'datasetInfo', {}), shared_meta, additive
                )
                crud_dataset.update_metadata(parent, parent_meta, False)
    return aggregate_warnings


def postprocess(
    user: types.GirderUserModel,
    dsFolder: types.GirderModel,
    skipJobs: bool,
    skipTranscoding=False,
    additive=False,
    additivePrepend='',
    annotation_set='',
    stitchedSide='',
    jobDatasetId='',
) -> dict:
    return _postprocess(
        user,
        dsFolder,
        skipJobs,
        skipTranscoding,
        additive,
        additivePrepend,
        annotation_set,
        stitchedSide,
        jobDatasetId,
    )


def _postprocess(
    user: types.GirderUserModel,
    dsFolder: types.GirderModel,
    skipJobs: bool,
    skipTranscoding=False,
    additive=False,
    additivePrepend='',
    annotation_set='',
    stitchedSide='',
    jobDatasetId='',
) -> dict:
    """
    Post-processing to be run after media/annotation import

    When skipJobs=False, the following may run as jobs:
        Transcoding of Video
        Transcoding of Images
        Tile creation for large images (TIFF, NITF, ...)
        Splitting of stitched stereo media (stitchedSide), in place of transcoding
        Conversion of KPF annotations into track JSON
        Extraction and upload of zip files
        Import of COCO annotations that include RLE masks (decoded to outlines)

    In either case, the following may run synchronously:
        Conversion of CSV annotations into track JSON
        Import of non-RLE COCO / DIVE JSON annotations
    Returns:
        dict: Contains 'folder' (the processed folder) and 'job_ids' (list of created job IDs)
    """
    isClone = dsFolder.get(constants.ForeignMediaIdMarker, None) is not None
    # Track job IDs for batch processing
    created_job_ids = []
    # When set (e.g. multicam parent), associate convert/split jobs with that
    # folder so the data browser spinner tracks the parent rather than each camera.
    job_dataset_id = str(jobDatasetId) if jobDatasetId else str(dsFolder["_id"])

    # Validate user-supplied metadata fields are present
    if fromMeta(dsFolder, constants.FPSMarker) is None:
        raise RestException(f'{constants.FPSMarker} missing from metadata')
    if fromMeta(dsFolder, constants.TypeMarker) is None:
        raise RestException(f'{constants.TypeMarker} missing from metadata')
    if stitchedSide and stitchedSide not in ('left', 'right'):
        raise RestException('stitchedSide must be "left" or "right"')

    configuration_plan = _prepare_configuration_imports(dsFolder, user, additive)

    # Folder-shape validation runs before any configuration write so a rejected
    # postprocess leaves the dataset untouched.
    zipItems: list = []
    if not skipJobs and not isClone:
        zipItems = list(
            Folder().childItems(
                dsFolder,
                filters={"lowerName": {"$regex": constants.zipRegex}},
            )
        )
        if len(zipItems) > 1:
            raise RestException('There are multiple zip files in the folder.')
        if zipItems and len(list(Folder().childItems(dsFolder))) > 1:
            raise RestException('There are multiple files besides a zip, cannot continue')

    configuration_hierarchy_write = _apply_configuration_imports(dsFolder, configuration_plan)

    # Persist default confidence filter without a full stale meta write. Async
    # convert_video (esp. skipTranscoding) can finish during CSV import and set
    # annotate / originalFps / ffprobe_info; a later Folder().save of an old
    # in-memory doc would wipe those keys.
    crud.refresh_folder_document(dsFolder)
    if constants.ConfidenceFiltersMarker not in dsFolder.setdefault('meta', {}):
        dsFolder['meta'][constants.ConfidenceFiltersMarker] = {'default': 0.1}
        Folder().save(dsFolder)

    # RLE COCO is deferred to a convert-style job. Collect ids here (and strip them
    # from the sync sweep) but enqueue only after process_items finishes so a fast
    # worker cannot re-enter postprocess while CSV/JSON are still being imported.
    rle_item_ids: Set[str] = set()
    rle_names: List[str] = []
    rle_job_token = None

    if not skipJobs and not isClone:
        token = Token().createToken(user=user, days=constants.JOB_TOKEN_LEASE_DAYS)

        # extract ZIP Files if not already completed
        for item in zipItems:
            convert_params = {
                'user_id': str(user["_id"]),
                'user_login': str(user["login"]),
                'input_folder': str(dsFolder["_id"]),
            }
            newjob = tasks.extract_zip.apply_async(
                queue="celery",
                kwargs=dict(
                    folderId=str(item["folderId"]),
                    itemId=str(item["_id"]),
                    user_id=str(user["_id"]),
                    user_login=str(user["login"]),
                    additive=additive,
                    girder_job_title=(f"Extracting {item['name']} to folder {dsFolder['name']}"),
                    girder_client_token=str(token["_id"]),
                    girder_job_type="convert",
                ),
            )
            job = _persist_async_job_metadata(
                newjob,
                **{
                    constants.JOBCONST_DATASET_ID: job_dataset_id,
                    constants.JOBCONST_PARAMS: convert_params,
                    constants.JOBCONST_CREATOR: str(user['_id']),
                },
            )
            created_job_ids.append(job['_id'])
            return {
                'folder': dsFolder,
                'job_ids': created_job_ids,
                'configurationHierarchyWrite': configuration_hierarchy_write,
            }

        if stitchedSide:
            # The split job transcodes as it crops and marks the folder ready,
            # so it replaces the conversions below.
            split_params = {
                'user_id': str(user["_id"]),
                'user_login': str(user["login"]),
                'input_folder': str(dsFolder["_id"]),
                'stitched_side': stitchedSide,
            }
            newjob = tasks.split_stitched_media.apply_async(
                queue="celery",
                kwargs=dict(
                    folderId=str(dsFolder["_id"]),
                    side=stitchedSide,
                    user_id=str(user["_id"]),
                    user_login=str(user["login"]),
                    girder_client_token=str(token["_id"]),
                    girder_job_title=(
                        f"Splitting stitched stereo {dsFolder['name']} ({stitchedSide})"
                    ),
                    girder_job_type="convert",
                ),
            )
            job = _persist_async_job_metadata(
                newjob,
                **{
                    constants.JOBCONST_DATASET_ID: job_dataset_id,
                    constants.JOBCONST_PARAMS: split_params,
                    constants.JOBCONST_CREATOR: str(user['_id']),
                },
            )
            created_job_ids.append(job['_id'])

        # transcode VIDEO if necessary
        videoItems = (
            []
            if stitchedSide
            else Folder().childItems(
                dsFolder, filters={"lowerName": {"$regex": constants.videoRegex}}
            )
        )

        for item in videoItems:
            convert_params = {
                'user_id': str(user["_id"]),
                'user_login': str(user["login"]),
                'input_folder': str(dsFolder["_id"]),
            }
            newjob = tasks.convert_video.apply_async(
                queue="celery",
                kwargs=dict(
                    folderId=str(item["folderId"]),
                    itemId=str(item["_id"]),
                    user_id=str(user["_id"]),
                    user_login=str(user["login"]),
                    skip_transcoding=skipTranscoding,
                    girder_job_title=(f"Converting {dsFolder['name']} to a web friendly format"),
                    girder_client_token=str(token["_id"]),
                    girder_job_type="convert",
                ),
            )
            job = _persist_async_job_metadata(
                newjob,
                **{
                    constants.JOBCONST_DATASET_ID: job_dataset_id,
                    constants.JOBCONST_PARAMS: convert_params,
                    constants.JOBCONST_CREATOR: str(user['_id']),
                },
            )
            created_job_ids.append(job['_id'])

        # transcode IMAGERY if necessary
        imageItems = Folder().childItems(
            dsFolder, filters={"lowerName": {"$regex": constants.imageRegex}}
        )
        safeImageItems = Folder().childItems(
            dsFolder, filters={"lowerName": {"$regex": constants.safeImageRegex}}
        )
        largeImageItems = Folder().childItems(
            dsFolder, filters={"lowerName": {"$regex": constants.largeImageRegEx}}
        )
        untiledLargeImageItems = Folder().childItems(
            dsFolder,
            filters={
                "lowerName": {"$regex": constants.largeImageRegEx},
                "largeImage": {"$exists": False},
            },
        )

        # In an image sequence, TIFFs are frames: each converts to a PNG of the same stem (the
        # TIFF is kept), so one still needs converting while it has no such PNG.
        is_image_sequence = fromMeta(dsFolder, constants.TypeMarker) == constants.ImageSequenceType
        if is_image_sequence and not stitchedSide:
            safe_stems = {
                os.path.splitext(item['name'])[0]
                for item in Item().find(
                    {
                        'folderId': dsFolder['_id'],
                        'lowerName': {'$regex': constants.safeImageRegex},
                    },
                    fields=['name'],
                )
            }
            tiffs_to_convert = any(
                os.path.splitext(item['name'])[0] not in safe_stems
                for item in Item().find(
                    {
                        'folderId': dsFolder['_id'],
                        'lowerName': {'$regex': constants.tiffSequenceRegex},
                    },
                    fields=['name'],
                )
            )
        else:
            tiffs_to_convert = False

        defer_annotation_import = False
        if stitchedSide:
            pass
        elif imageItems.count() > safeImageItems.count() or tiffs_to_convert:
            convert_params = {
                'user_id': str(user["_id"]),
                'user_login': str(user["login"]),
                'input_folder': str(dsFolder["_id"]),
            }
            # Annotations name and order frames, and the converted frames don't exist yet
            # (nor is the folder marked a dataset), so import them once conversion is done:
            # leave them unprocessed and let the job re-enter postprocess.
            defer_annotation_import = bool(configuration_plan['unprocessed_items'])
            if defer_annotation_import:
                configuration_plan['unprocessed_items'] = []
            newjob = tasks.convert_images.apply_async(
                queue="celery",
                kwargs=dict(
                    folderId=str(dsFolder["_id"]),
                    user_id=str(user["_id"]),
                    user_login=str(user["login"]),
                    import_annotations=defer_annotation_import,
                    additive=additive,
                    additivePrepend=additivePrepend,
                    set=annotation_set,
                    girder_client_token=str(token["_id"]),
                    girder_job_title=(f"Converting {dsFolder['name']} to a web friendly format"),
                    girder_job_type="convert",
                ),
            )
            job = _persist_async_job_metadata(
                newjob,
                **{
                    constants.JOBCONST_DATASET_ID: job_dataset_id,
                    constants.JOBCONST_PARAMS: convert_params,
                    constants.JOBCONST_CREATOR: str(user['_id']),
                },
            )
            created_job_ids.append(job['_id'])

        elif not is_image_sequence and untiledLargeImageItems.count() > 0:
            # auto_set is off, so large images get their tiles here.
            tiles_params = {
                'user_id': str(user["_id"]),
                'user_login': str(user["login"]),
                'input_folder': str(dsFolder["_id"]),
            }
            newjob = tasks.create_large_image_tiles.apply_async(
                queue="celery",
                kwargs=dict(
                    folderId=str(dsFolder["_id"]),
                    user_id=str(user["_id"]),
                    user_login=str(user["login"]),
                    girder_client_token=str(token["_id"]),
                    girder_job_title=f"Preparing {dsFolder['name']} large images for viewing",
                    girder_job_type="convert",
                ),
            )
            job = _persist_async_job_metadata(
                newjob,
                **{
                    constants.JOBCONST_DATASET_ID: job_dataset_id,
                    constants.JOBCONST_PARAMS: tiles_params,
                    constants.JOBCONST_CREATOR: str(user['_id']),
                },
            )
            created_job_ids.append(job['_id'])

        elif imageItems.count() > 0 or largeImageItems.count() > 0:
            # Safe/web images need annotate now; convert_images sets it when it runs.
            crud.refresh_folder_document(dsFolder)
            dsFolder.setdefault('meta', {})[constants.DatasetMarker] = True
            Folder().save(dsFolder)

        # COCO files with RLE masks decode off-thread like media convert jobs so the
        # postprocess request stays responsive. Hierarchy/fps were already staged;
        # the job re-enters postprocess with skipJobs=True to finish the import.
        # Only defer when RLE is the sole annotation source in this batch: a later
        # overwrite import would otherwise wipe sync CSV/JSON/KPF tracks.
        rle_item_ids = {
            item_id
            for item_id, (_file, results, _warnings) in configuration_plan[
                'parsed_json_items'
            ].items()
            if results.get('has_rle')
        }
        if defer_annotation_import or (
            rle_item_ids
            and _has_competing_annotation_imports(configuration_plan, rle_item_ids, dsFolder, user)
        ):
            # A deferred import (image conversion) handles the RLE files when it re-enters.
            rle_item_ids = set()
        if rle_item_ids:
            rle_names = [
                item['name']
                for item in configuration_plan['unprocessed_items']
                if str(item['_id']) in rle_item_ids
            ]
            rle_job_token = token
            configuration_plan['unprocessed_items'] = [
                item
                for item in configuration_plan['unprocessed_items']
                if str(item['_id']) not in rle_item_ids
            ]

    aggregate_warnings = process_items(
        dsFolder,
        user,
        additive,
        additivePrepend,
        annotation_set,
        configuration_plan=configuration_plan,
    )
    # Image sequences start at fps=-1 (auto). CSV import may have set a value;
    # otherwise default to 1. convert_images also resolves, but safe-image folders
    # skip that job and need this finalize step.
    crud.refresh_folder_document(dsFolder)
    media_type = fromMeta(dsFolder, constants.TypeMarker)
    if media_type in (constants.ImageSequenceType, constants.LargeImageType):
        requested_fps = fromMeta(dsFolder, constants.FPSMarker)
        new_fps = choose_annotation_fps(requested_fps)
        if requested_fps != new_fps:
            dsFolder['meta'][constants.FPSMarker] = new_fps
            Folder().save(dsFolder)

    if rle_item_ids and rle_job_token is not None:
        convert_params = {
            'user_id': str(user["_id"]),
            'user_login': str(user["login"]),
            'input_folder': str(dsFolder["_id"]),
            'rle_items': sorted(rle_item_ids),
        }
        newjob = tasks.import_coco_annotations.apply_async(
            queue="celery",
            kwargs=dict(
                folderId=str(dsFolder["_id"]),
                user_id=str(user["_id"]),
                user_login=str(user["login"]),
                additive=additive,
                additivePrepend=additivePrepend,
                set=annotation_set,
                girder_client_token=str(rle_job_token["_id"]),
                girder_job_title=(
                    f"Importing COCO RLE masks for {dsFolder['name']}"
                    + (f" ({', '.join(rle_names)})" if rle_names else '')
                ),
                girder_job_type="convert",
            ),
        )
        job = _persist_async_job_metadata(
            newjob,
            **{
                constants.JOBCONST_DATASET_ID: job_dataset_id,
                constants.JOBCONST_PARAMS: convert_params,
                constants.JOBCONST_CREATOR: str(user['_id']),
            },
        )
        created_job_ids.append(job['_id'])

    return {
        'folder': dsFolder,
        'warnings': aggregate_warnings,
        'job_ids': created_job_ids,
        'configurationHierarchyWrite': configuration_hierarchy_write,
    }


def convert_large_image(
    user: types.GirderUserModel,
    dsFolder: types.GirderModel,
):
    isClone = dsFolder.get(constants.ForeignMediaIdMarker, None) is not None

    if not isClone:
        token = Token().createToken(user=user, days=constants.JOB_TOKEN_LEASE_DAYS)
        convert_params = {
            'user_id': str(user["_id"]),
            'user_login': str(user["login"]),
            'input_folder': str(dsFolder["_id"]),
        }
        newjob = tasks.convert_large_images.apply_async(
            queue="celery",
            kwargs=dict(
                folderId=str(dsFolder["_id"]),
                user_id=str(user["_id"]),
                user_login=str(user["login"]),
                girder_client_token=str(token["_id"]),
                girder_job_title=(f"Converting {dsFolder['name']} to a web friendly format"),
                girder_job_type="convert",
            ),
        )
        job = _persist_async_job_metadata(
            newjob,
            **{
                constants.JOBCONST_DATASET_ID: dsFolder["_id"],
                constants.JOBCONST_PARAMS: convert_params,
                constants.JOBCONST_CREATOR: str(user['_id']),
            },
        )
        Notification(
            type='job_status',
            data=job,
            user=user,
        ).flush()
