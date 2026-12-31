from datetime import datetime, timedelta, timezone
import logging
from pathlib import Path
from typing import Dict, List

from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import Resource, setRawResponse, setResponseHeader
from girder.constants import AccessType
from girder.exceptions import RestException, ValidationException
from girder.models.folder import Folder
from girder.models.group import Group
from girder.models.setting import Setting
from girder.models.token import Token
from girder.models.user import User
from girder.utility import setting_utilities
from girder_jobs.models.job import Job
import requests

from dive_server import container_updates, crud, crud_rpc, trained_pipelines, worker_capabilities
from dive_tasks import tasks
from dive_utils import TRUTHY_META_VALUES, addons, constants, models, stereo_models, types

logger = logging.getLogger(__name__)


def _fetch_addon_catalog() -> List[addons.CatalogAddon]:
    response = requests.get(constants.AddonsListURL, timeout=30)
    response.raise_for_status()
    return addons.parse_addon_catalog(response.content.decode('utf-8'))


@setting_utilities.validator({constants.SETTINGS_CONST_JOBS_CONFIGS})
def validateJobConfigs(doc):
    """Handle plugin-specific system settings. Right now we don't do any validation."""
    val = doc['value']
    if val is not None:
        # TODO: replace with real schema validation
        assert 'training' in val, '"training" missing from doc'
        assert 'pipelines' in val, '"piplines" missing from doc'


@setting_utilities.validator({constants.BRAND_DATA_CONFIG})
def validateBrandData(doc):
    val = doc['value']
    if val is not None:
        crud.get_validated_model(models.BrandData, **val)


@setting_utilities.validator({constants.INSTALLED_ADDONS_CONFIGS})
def validateInstalledAddons(doc):
    """Handle plugin-specific system settings. Right now we don't do any validation."""
    val = doc['value']
    if val is not None:
        assert 'downloaded' in val, 'downloaded key not found in doc'
        assert isinstance(val['downloaded'], list), 'downloaded key is not a list'


@setting_utilities.validator({constants.JOBS_DISABLED_CONFIG})
def validateJobsDisabledConfig(doc):
    val = doc['value']
    if val is not None:
        crud.get_validated_model(models.JobsDisabledConfig, **val)


@setting_utilities.validator({constants.MAX_TRAINING_HOURS_CONFIG})
def validateMaxTrainingHoursConfig(doc):
    val = doc['value']
    if val is not None:
        crud.get_validated_model(models.MaxTrainingHoursConfig, **val)


@setting_utilities.validator({constants.UPLOADED_PIPELINES_GROUP_CONFIG})
def validateUploadedPipelinesGroupConfig(doc):
    val = doc['value']
    if val is not None:
        crud.get_validated_model(models.UploadedPipelinesGroupConfig, **val)


@setting_utilities.validator({constants.TRAINED_FILES_START_CONFIG})
def validateTrainedFilesStartConfig(doc):
    try:
        started = datetime.fromisoformat(doc['value'])
    except (TypeError, ValueError):
        started = None
    if started is None or started.tzinfo is None:
        raise ValidationException('The start time must be an ISO 8601 date with a time zone.')


class ConfigurationResource(Resource):
    """Configuration resource handles get/set of global configuration"""

    def __init__(self, resourceName):
        super(ConfigurationResource, self).__init__()
        self.resourceName = resourceName

        self.route("GET", (), self.get_config)
        self.route("GET", ("addons",), self.get_addons)
        self.route("GET", ("brand_data",), self.get_brand_data)
        self.route("GET", ("pipelines",), self.get_pipelines)
        self.route("GET", ("training_configs",), self.get_training_configs)
        self.route("GET", ("stereo_foundation_model",), self.get_stereo_foundation_model)
        self.route(
            "GET", ("stereo_foundation_model", "spec"), self.get_stereo_foundation_model_spec
        )

        self.route("PUT", ("brand_data",), self.update_brand_data)
        self.route("PUT", ("static_pipeline_configs",), self.update_static_pipeline_configs)
        self.route("PUT", ("installed_addons",), self.update_installed_addons)
        self.route("PUT", ("jobs_disabled",), self.update_jobs_disabled)
        self.route("PUT", ("max_training_hours",), self.update_max_training_hours)
        self.route("GET", ("uploaded_pipelines_group",), self.get_uploaded_pipelines_group)
        self.route("PUT", ("uploaded_pipelines_group",), self.update_uploaded_pipelines_group)
        self.route("POST", ("upgrade_pipelines",), self.upgrade_pipelines)
        self.route("GET", ("update_containers",), self.get_container_updates)
        self.route("GET", ("update_containers", "check"), self.check_container_updates)
        self.route("POST", ("update_containers",), self.update_containers)
        self.route("DELETE", ("update_containers",), self.cancel_container_update)
        self.route("GET", ("stats",), self.get_dataset_stats)
        self.route("GET", ("annotation_stats",), self.get_annotation_stats)
        self.route("POST", ("annotation_stats",), self.start_annotation_stats)

    @access.public
    @autoDescribeRoute(Description("Get Configuration Information"))
    def get_config(self):
        capabilities = worker_capabilities.get_worker_capabilities()
        jobs_disabled = worker_capabilities.get_jobs_disabled_config()
        return {
            **capabilities,
            'jobsDisabled': jobs_disabled['disabled'],
            'jobsDisabledMessage': jobs_disabled['message'],
            'updatePending': container_updates.is_pending(),
            'maxTrainingHours': worker_capabilities.get_max_training_hours(),
            'canRunUploadedPipelines': trained_pipelines.can_run_uploads(self.getCurrentUser()),
        }

    @access.public
    @autoDescribeRoute(Description("Get custom brand data"))
    def get_brand_data(self):
        return Setting().get(constants.BRAND_DATA_CONFIG) or {}

    @access.user
    @autoDescribeRoute(Description("Get available pipeline configurations"))
    def get_pipelines(self, params):
        if not worker_capabilities.get_worker_capabilities()['pipelinesEnabled']:
            return {}
        return crud_rpc.load_pipelines(self.getCurrentUser())

    @access.user
    @autoDescribeRoute(Description("Get available training configs"))
    def get_training_configs(self, params):
        capabilities = worker_capabilities.get_worker_capabilities()
        empty_training = {"configs": [], "default": ""}
        if not capabilities['trainingEnabled']:
            return {"training": empty_training, "models": {}}
        static_job_configs: types.AvailableJobSchema = (
            Setting().get(constants.SETTINGS_CONST_JOBS_CONFIGS) or tasks.EMPTY_JOB_SCHEMA
        )
        model_configs = crud_rpc.load_training_configs(self.getCurrentUser())
        training = static_job_configs.get('training') or {}
        # Always return a complete training shape; partial/empty settings
        # previously made the client crash on `.configs.length`.
        return {
            "training": {
                "configs": training.get('configs') or [],
                "default": training.get('default') or "",
            },
            "models": model_configs,
        }

    @staticmethod
    def _stereo_foundation_model(params) -> stereo_models.FoundationModel:
        try:
            return stereo_models.ensure_stereo_foundation_model(
                params.get('height'), params.get('width')
            )
        except stereo_models.ModelUnavailableError as exc:
            raise RestException(str(exc), code=502)

    @access.user
    @autoDescribeRoute(
        Description(
            "Describe the Fast-FoundationStereo ONNX export served by "
            "stereo_foundation_model for imagery of the given size, fetching it from "
            "the VIAME ONNX list on first use"
        )
        .param('height', 'Frame height in pixels', required=False, dataType='integer')
        .param('width', 'Frame width in pixels', required=False, dataType='integer')
    )
    def get_stereo_foundation_model_spec(self, params):
        model = self._stereo_foundation_model(params)
        return {
            'name': model.onnx_path.name,
            'url': model.url,
            'md5': model.md5,
            'height': model.height,
            'width': model.width,
            'size': model.onnx_path.stat().st_size,
        }

    @access.user
    @autoDescribeRoute(
        Description("Download the Fast-FoundationStereo ONNX export for imagery of the given size")
        .param('height', 'Frame height in pixels', required=False, dataType='integer')
        .param('width', 'Frame width in pixels', required=False, dataType='integer')
    )
    def get_stereo_foundation_model(self, params):
        model = self._stereo_foundation_model(params)
        setResponseHeader('Content-Type', 'application/octet-stream')
        setResponseHeader('Content-Length', str(model.onnx_path.stat().st_size))
        setResponseHeader('Content-Disposition', f'attachment; filename="{model.onnx_path.name}"')
        setRawResponse()

        def stream():
            with open(model.onnx_path, 'rb') as handle:
                chunk = handle.read(stereo_models.DOWNLOAD_CHUNK_BYTES)
                while chunk:
                    yield chunk
                    chunk = handle.read(stereo_models.DOWNLOAD_CHUNK_BYTES)

        return stream()

    @access.admin
    @autoDescribeRoute(
        Description("update brand data").jsonParam(
            "data", "Brand Data", paramType='body', requireObject=True, required=True
        )
    )
    def update_brand_data(self, data):
        Setting().set(constants.BRAND_DATA_CONFIG, data)

    @access.admin
    @autoDescribeRoute(
        Description("Persist discovered static pipeline configurations").jsonParam(
            "configs",
            "Replace static pipeline configurations",
            required=True,
            requireObject=True,
            paramType='body',
        )
    )
    def update_static_pipeline_configs(self, configs: types.AvailableJobSchema):
        Setting().set(constants.SETTINGS_CONST_JOBS_CONFIGS, configs)

    @access.admin
    @autoDescribeRoute(
        Description("Update the installed Addons for the system").jsonParam(
            "addons",
            "Update the downloaded addons for the system",
            required=True,
            requireObject=True,
            paramType='body',
        )
    )
    def update_installed_addons(self, addons: Dict):
        Setting().set(constants.INSTALLED_ADDONS_CONFIGS, addons)

    @access.admin
    @autoDescribeRoute(
        Description("Enable or disable job launching with an optional message").jsonParam(
            "data",
            "Jobs disabled configuration",
            paramType='body',
            requireObject=True,
            required=True,
        )
    )
    def update_jobs_disabled(self, data):
        validated = crud.get_validated_model(models.JobsDisabledConfig, **data)
        payload = validated.model_dump()
        if not payload.get('message'):
            payload['message'] = constants.DEFAULT_JOBS_DISABLED_MESSAGE
        Setting().set(constants.JOBS_DISABLED_CONFIG, payload)
        return worker_capabilities.get_jobs_disabled_config()

    @access.admin
    @autoDescribeRoute(
        Description("Set the maximum hours a training job may run")
        .jsonParam(
            "data",
            'JSON object with maxTrainingHours: a positive number, or null for no maximum',
            paramType='body',
            requireObject=True,
            required=True,
        )
        .errorResponse("maxTrainingHours is missing or is not a positive number.")
        .errorResponse("The user is not an administrator.", 403)
    )
    def update_max_training_hours(self, data):
        validated = crud.get_validated_model(models.MaxTrainingHoursConfig, **data)
        Setting().set(constants.MAX_TRAINING_HOURS_CONFIG, validated.model_dump())
        return {'maxTrainingHours': worker_capabilities.get_max_training_hours()}

    @access.admin
    @autoDescribeRoute(
        Description("Get the group whose members may run uploaded pipelines and models")
    )
    def get_uploaded_pipelines_group(self):
        return {'groupId': trained_pipelines.get_uploaders_group_id()}

    @access.admin
    @autoDescribeRoute(
        Description("Set the group whose members may run uploaded pipelines and models")
        .jsonParam(
            "data",
            'JSON object with groupId: a group ID, or null to let nobody run them',
            paramType='body',
            requireObject=True,
            required=True,
        )
        .errorResponse("There is no such group.")
        .errorResponse("The user is not an administrator.", 403)
    )
    def update_uploaded_pipelines_group(self, data):
        validated = crud.get_validated_model(models.UploadedPipelinesGroupConfig, **data)
        if validated.groupId is not None:
            Group().load(validated.groupId, force=True, exc=True)
        Setting().set(constants.UPLOADED_PIPELINES_GROUP_CONFIG, validated.model_dump())
        return {'groupId': trained_pipelines.get_uploaders_group_id()}

    # https://github.com/VIAME/VIAME/raw/main/cmake/download_viame_addons.csv - CSV URL
    @access.admin
    @autoDescribeRoute(Description("Upgrade addon pipelines"))
    def get_addons(self):
        installed = Setting().get(constants.INSTALLED_ADDONS_CONFIGS) or {'downloaded': []}
        rows = []
        for addon in _fetch_addon_catalog():
            zip_name = tasks._addon_zip_path_for_url(addon.url, Path()).name
            rows.append(
                [
                    addon.name,
                    addon.url,
                    addon.description,
                    zip_name in installed['downloaded'],
                    addons.addon_update_available(addon, zip_name, installed),
                ]
            )
        return rows

    @access.admin
    @autoDescribeRoute(
        Description("Upgrade addon pipelines")
        .param(
            "force",
            "Force re-download of all addons.",
            paramType="query",
            dataType="boolean",
            default=False,
            required=False,
        )
        .jsonParam(
            "urls",
            "List of public URLs for addon zipfiles",
            paramType='body',
            requireArray=True,
            required=False,
            default=tasks.UPGRADE_JOB_DEFAULT_URLS,
        )
    )
    def upgrade_pipelines(self, force: bool, urls: List[str]):
        worker_capabilities.require_pipeline_worker()
        try:
            catalog = {
                addon.url: {'name': addon.name, 'md5': addon.md5}
                for addon in _fetch_addon_catalog()
            }
        except requests.RequestException:
            # The worker can still install from the URLs, without checking hashes.
            logger.exception('Could not read the addon catalog')
            catalog = {}
        token = Token().createToken(user=self.getCurrentUser(), days=constants.JOB_TOKEN_LEASE_DAYS)
        Setting().set(constants.SETTINGS_CONST_JOBS_CONFIGS, None)
        tasks.upgrade_pipelines.apply_async(
            queue='pipelines',
            kwargs=dict(
                urls=urls,
                force=force,
                catalog=catalog,
                girder_job_title="Upgrade Pipelines",
                girder_client_token=str(token["_id"]),
            ),
        )

    @access.admin
    @autoDescribeRoute(
        Description("Get the container versions and the progress of a container update")
    )
    def get_container_updates(self):
        return container_updates.get_status()

    @access.admin
    @autoDescribeRoute(
        Description("Check which containers have a newer image, without updating them")
        .notes("Watchtower asks the registry, which takes several seconds.")
        .errorResponse("Watchtower is not available.", 502)
    )
    def check_container_updates(self):
        try:
            return container_updates.check_for_updates()
        except container_updates.WatchtowerError as err:
            raise RestException(str(err), code=502)

    @access.admin
    @autoDescribeRoute(
        Description("Update the DIVE containers through Watchtower once no jobs are running")
        .notes("New jobs are refused, and queued ones held, until the update has finished.")
        .param(
            "force",
            "Do not wait for running jobs. They are interrupted and start over after the update.",
            dataType="boolean",
            default=False,
            required=False,
        )
        .errorResponse("Watchtower is not available.", 502)
    )
    def update_containers(self, force: bool):
        try:
            container_updates.request_update(self.getCurrentUser(), force)
        except container_updates.WatchtowerError as err:
            raise RestException(str(err), code=502)
        return container_updates.get_status()

    @access.admin
    @autoDescribeRoute(
        Description("Cancel a waiting container update, or stop following a started one")
    )
    def cancel_container_update(self):
        container_updates.cancel_update()
        return container_updates.get_status()

    @access.admin
    @autoDescribeRoute(
        Description(
            "Return the latest saved annotation inventory report for the current admin, "
            "loaded from their private Stats/annotation-stats-latest.json file. "
            "Returns null when no report has been generated yet."
        )
    )
    def get_annotation_stats(self):
        from dive_server.crud_annotation_stats import load_latest_annotation_stats_report

        return load_latest_annotation_stats_report(self.getCurrentUser())

    @access.admin
    @autoDescribeRoute(
        Description(
            "Start a background job that builds a global annotation inventory report "
            "(dataset counts, track confidence, curation classes, and label totals). "
            "The finished report is stored on job.meta.annotationStats and saved under "
            "the admin user's private Stats folder."
        )
    )
    def start_annotation_stats(self):
        token = Token().createToken(user=self.getCurrentUser(), days=constants.JOB_TOKEN_LEASE_DAYS)
        from dive_tasks.annotation_stats import run_annotation_stats_job

        # One titled Girder job via girder_job_title (not createLocalJob + .delay(),
        # which left an untitled Celery job in the UI).
        async_result = run_annotation_stats_job.apply_async(
            queue='local',
            kwargs=dict(
                girder_job_title='Annotation Stats Report',
                girder_job_type='Annotation Stats',
                girder_client_token=str(token['_id']),
            ),
        )
        return {'jobId': str(async_result.job['_id'])}

    @access.admin
    @autoDescribeRoute(
        Description("Get dataset and job statistics within a specified time range")
        .param(
            "dateRange",
            "Predefined date range selection",
            required=False,
            dataType="string",
            default="6 months",
            enum=["60 days", "3 months", "6 months", "1 year", "3 years", "5 years"],
        )
        .param(
            "overrideDateTime",
            "Custom start and end timestamps (ISO format, comma-separated)",
            required=False,
            dataType="string",
        )
        .param(
            "groupBy",
            "Group results by either 'user' or 'month'",
            required=False,
            dataType="string",
            enum=["user", "month"],
            default="",
        )
        .param(
            "limit",
            "Limit the number of top users to display (for 'user' groupBy)",
            dataType="integer",
            required=False,
            default=50,
        )
    )
    def get_dataset_stats(self, dateRange=None, overrideDateTime=None, groupBy="month", limit=50):
        # Default to now (end date)
        end_dt = datetime.now(timezone.utc)

        # Date range mappings
        date_map = {
            "60 days": timedelta(days=60),
            "3 months": timedelta(days=90),
            "6 months": timedelta(days=180),
            "1 year": timedelta(days=365),
            "3 years": timedelta(days=3 * 365),
            "5 years": timedelta(days=5 * 365),
        }

        if overrideDateTime:
            try:
                start_str, end_str = overrideDateTime.split(",")
                start_dt = datetime.fromisoformat(start_str.strip())
                end_dt = datetime.fromisoformat(end_str.strip())
            except ValueError:
                raise RestException("Invalid overrideDateTime format. Use ISO format:\
                          'YYYY-MM-DDTHH:MM:SS, YYYY-MM-DDTHH:MM:SS'")
        elif dateRange and dateRange in date_map:
            start_dt = end_dt - date_map[dateRange]
        else:
            # Default to 6 months if no range is provided
            start_dt = end_dt - timedelta(days=180)

        user = self.getCurrentUser()

        # Prepare the month range if needed
        month_range = {}
        temp_dt = start_dt.replace(day=1)
        while temp_dt <= end_dt:
            key = f"{temp_dt.year}-{temp_dt.month:02d}"
            month_range[key] = 0
            temp_dt = (temp_dt.replace(day=28) + timedelta(days=4)).replace(day=1)

        def fill_missing_months(results):
            """Ensure every month in range exists, defaulting to 0 if missing."""
            for month in month_range.keys():
                if month not in results.keys():
                    results[month] = 0
            return results

        # Query for datasets created in the given time range
        dataset_query = {
            '$and': [
                {f'meta.{constants.DatasetMarker}': {'$in': TRUTHY_META_VALUES}},
                Folder().permissionClauses(user=user, level=AccessType.READ),
                {"created": {"$gte": start_dt, "$lte": end_dt}},
            ]
        }

        user_map = {str(user["_id"]): user["login"] for user in User().find({})}

        # Total users is all-time (not date-range filtered); reusing the
        # already-built user_map avoids a second scan of the user collection.
        table_stats = {'datasets': 0, 'jobs': {}, 'newUsers': 0, 'totalUsers': len(user_map)}
        group_by_user = {'datasets': 0, 'jobs': 0}
        group_by_month = {'datasets': {}, 'jobs': {}, 'newUsers': {}}
        # Query logic based on groupBy parameter
        if groupBy == "user":
            dataset_pipeline = [
                {"$match": dataset_query},
                {"$group": {"_id": "$creatorId", "count": {"$sum": 1}}},
                {"$sort": {"count": -1}},  # Sort by count in descending order
                {"$limit": limit},  # Limit to top N users
            ]
            dataset_results = list(Folder().collection.aggregate(dataset_pipeline))
            dataset_stats = {
                user_map.get(str(entry["_id"]), "Unknown"): entry["count"]
                for entry in dataset_results
            }
            group_by_user['datasets'] = dataset_stats
        elif groupBy == "month":
            dataset_pipeline = [
                {"$match": dataset_query},
                {
                    "$group": {
                        "_id": {"year": {"$year": "$created"}, "month": {"$month": "$created"}},
                        "count": {"$sum": 1},
                    }
                },
                {"$sort": {"_id.year": 1, "_id.month": 1}},
            ]
            dataset_results = list(Folder().collection.aggregate(dataset_pipeline))
            dataset_stats = {
                f"{entry['_id']['year']}-{entry['_id']['month']:02d}": entry["count"]
                for entry in dataset_results
            }
            dataset_stats = fill_missing_months(dataset_stats)
            group_by_month['datasets'] = dataset_stats

        table_stats['datasets'] = Folder().find(dataset_query).count()

        # Query for new users created in the given time range
        if groupBy == "month":
            user_pipeline = [
                {"$match": {"created": {"$gte": start_dt, "$lte": end_dt}}},
                {
                    "$group": {
                        "_id": {"year": {"$year": "$created"}, "month": {"$month": "$created"}},
                        "count": {"$sum": 1},
                    }
                },
                {"$sort": {"_id.year": 1, "_id.month": 1}},
            ]
            user_results = list(User().collection.aggregate(user_pipeline))
            new_users_count = {
                f"{entry['_id']['year']}-{entry['_id']['month']:02d}": entry["count"]
                for entry in user_results
            }
            new_users_count = fill_missing_months(new_users_count)
            group_by_month['newUsers'] = new_users_count

        table_stats['newUsers'] = (
            User().find({"created": {"$gte": start_dt, "$lte": end_dt}}).count()
        )

        # Query for jobs created in the given time range
        job_query = {"created": {"$gte": start_dt, "$lte": end_dt}}

        if groupBy == "user":
            job_pipeline = [
                {"$match": job_query},
                {"$group": {"_id": "$userId", "count": {"$sum": 1}}},
                {"$sort": {"count": -1}},  # Sort by count in descending order
                {"$limit": limit},  # Limit to top N users
            ]
            job_results = list(Job().collection.aggregate(job_pipeline))
            job_stats = {
                user_map.get(str(entry["_id"]), "Unknown"): entry["count"] for entry in job_results
            }
            group_by_user["jobs"] = job_stats
        elif groupBy == "month":
            job_pipeline = [
                {"$match": job_query},
                {
                    "$group": {
                        "_id": {"year": {"$year": "$created"}, "month": {"$month": "$created"}},
                        "count": {"$sum": 1},
                    }
                },
                {"$sort": {"_id.year": 1, "_id.month": 1}},
            ]
            job_results = list(Job().collection.aggregate(job_pipeline))
            job_stats = {
                f"{entry['_id']['year']}-{entry['_id']['month']:02d}": entry["count"]
                for entry in job_results
            }
            job_stats = fill_missing_months(job_stats)
            group_by_month['jobs'] = job_stats
        job_pipeline = [
            {"$match": job_query},
            {"$group": {"_id": "$type", "count": {"$sum": 1}}},
        ]
        job_results = list(Job().collection.aggregate(job_pipeline))
        table_stats['jobs'] = {entry["_id"]: entry["count"] for entry in job_results}

        output = {
            "table_stats": table_stats,
        }
        if groupBy == 'user':
            output['groupByUser'] = group_by_user
        if groupBy == 'month':
            output['groupByMonth'] = group_by_month
        return output
