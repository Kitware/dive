import json
from typing import List, Optional

import cherrypy
from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import Resource, rawResponse
from girder.constants import AccessType, SortDir, TokenScope
from girder.exceptions import RestException
from girder.models.file import File
from girder.models.folder import Folder
from girder.models.item import Item

from dive_utils import constants, setContentDisposition
from dive_utils.models import MetadataMutable

from . import crud, crud_dataset, crud_scoring

DatasetModelParam = {
    'description': "dataset id",
    'model': Folder,
    'paramType': 'path',
    'required': True,
}


def _raw_rest_error(resource: Resource, error: RestException) -> str:
    """Return a streaming/download validation error without Girder rewriting its body."""
    resource.setRawResponse()
    cherrypy.response.status = error.code
    cherrypy.response.headers['Content-Type'] = 'text/plain'
    return str(error)


class DatasetResource(Resource):
    """RESTful Dataset resource"""

    def __init__(self, resourceName):
        super(DatasetResource, self).__init__()
        self.resourceName = resourceName

        # Expose clone identifier
        Folder().exposeFields(AccessType.READ, constants.ForeignMediaIdMarker)

        self.route("POST", (), self.create_dataset)
        self.route("POST", ("multicam",), self.create_multicam)
        self.route("POST", ("multicam_finalize",), self.finalize_multicam)
        self.route("GET", (), self.list_datasets)
        self.route("GET", (":id",), self.get_meta)
        self.route("GET", ("calibration",), self.get_dataset_calibration)
        self.route("POST", (":id", "calibration"), self.set_dataset_calibration)
        self.route("POST", (":id", "metadata_file"), self.set_dataset_metadata_file)
        self.route("GET", (":id", "media"), self.get_media)
        self.route("GET", (":id", "frame_metadata_sources"), self.get_frame_metadata_sources)
        self.route("GET", (":id", "scoring"), self.list_scoring_results)
        self.route("GET", (":id", "scoring", ":resultId"), self.get_scoring_result)
        self.route("DELETE", (":id", "scoring", ":resultId"), self.delete_scoring_result)
        self.route("GET", (":id", "scoring_sources"), self.get_scoring_sources)
        self.route("GET", ("export",), self.export)
        self.route("GET", ("resolve_selection",), self.resolve_selection)
        self.route("GET", (":id", "configuration"), self.get_configuration)
        self.route("GET", (":id", "media", ":mediaId", "download"), self.download_media)
        self.route("POST", ("validate_files",), self.validate_files)
        self.route("POST", ("bulk_training_split",), self.bulk_training_split)

        self.route("PATCH", (":id",), self.patch_metadata)

        # do we make this another resource in girder?
        self.route("PATCH", (":id", "attributes"), self.patch_attributes)
        self.route("PATCH", (":id", "attribute_track_filters"), self.patch_attribute_track_filters)

    @access.user
    @autoDescribeRoute(
        Description("Create a new dataset")
        .modelParam(
            "cloneId",
            description="Create dataset from clone source",
            paramType="query",
            destName="cloneSource",
            model=Folder,
            level=AccessType.READ,
            required=True,
        )
        .modelParam(
            "parentFolderId",
            description="Parent folder",
            paramType="query",
            destName="parentFolder",
            model=Folder,
            level=AccessType.WRITE,
            required=True,
        )
        .param(
            "name",
            "Name for new dataset",
            paramType="query",
            dataType="string",
            required=True,
        )
        .param(
            "revision",
            "Revision ID to use for clone source",
            paramType="query",
            dataType="integer",
            default=None,
            required=False,
        )
    )
    def create_dataset(self, cloneSource, parentFolder, name, revision):
        # TODO: make this endpoint do regular creation and clone
        return crud_dataset.createSoftClone(
            self.getCurrentUser(), cloneSource, parentFolder, name, revision
        )

    @access.user
    @autoDescribeRoute(
        Description("Finalize a multicamera dataset from uploaded child folders")
        .modelParam(
            "parentFolderId",
            description="Multicam dataset folder containing the per-camera child folders",
            paramType="query",
            destName="parentFolder",
            model=Folder,
            level=AccessType.WRITE,
            required=True,
        )
        .jsonParam(
            "data",
            description="schema: CreateMulticamArgs",
            requireObject=True,
            paramType="body",
        )
    )
    def create_multicam(self, parentFolder, data):
        folder = crud_dataset.create_multicam(
            self.getCurrentUser(),
            parentFolder,
            data,
        )
        return folder

    @access.user
    @autoDescribeRoute(
        Description(
            "After camera uploads, wait for postprocess jobs then link a multicam parent "
            "(non-blocking; returns the Girder job)."
        )
        .modelParam(
            "parentFolderId",
            description="Parent folder that will become the multicam dataset",
            paramType="query",
            destName="parentFolder",
            model=Folder,
            level=AccessType.WRITE,
            required=True,
        )
        .jsonParam(
            "data",
            description="schema: FinalizeMulticamArgs",
            requireObject=True,
            paramType="body",
        )
    )
    def finalize_multicam(self, parentFolder, data):
        return crud_dataset.schedule_finalize_multicam(
            self.getCurrentUser(),
            parentFolder,
            data,
        )

    @access.public(scope=TokenScope.DATA_READ, cookie=True)
    @autoDescribeRoute(
        Description("Download a media file")
        .modelParam(
            "id",
            level=AccessType.READ,
            **DatasetModelParam,
        )
        .modelParam(
            "mediaId",
            description="media id",
            model=Item,
            paramType='path',
            level=AccessType.READ,
            required=True,
            force=True,
        )
    )
    def download_media(self, folder, item):
        root = crud.getCloneRoot(self.getCurrentUser(), folder)
        if item["folderId"] == root["_id"]:
            files = list(Item().childFiles(item))
            if len(files) != 1:
                raise RestException('Expected one file', code=400)
            file = files[0]
            rangeHeader = cherrypy.lib.httputil.get_ranges(
                cherrypy.request.headers.get('Range'), file.get('size', 0)
            )
            # The HTTP Range header takes precedence over query params
            offset, endByte = (0, None)
            if rangeHeader and len(rangeHeader):
                # Currently we only support a single range.
                offset, endByte = rangeHeader[0]
            return File().download(file, offset, endByte=endByte)
        else:
            raise RestException('Media is not found', code=404)

    @access.user
    @autoDescribeRoute(
        Description("List datasets in the system")
        .pagingParams("created", defaultSortDir=SortDir.DESCENDING)
        .param(
            constants.PublishedMarker,
            'Return only published datasets',
            required=False,
            default=False,
            dataType='boolean',
        )
        .param(
            constants.SharedMarker,
            'Return only datasets shared with me',
            required=False,
            default=False,
            dataType='boolean',
        )
    )
    def list_datasets(
        self,
        limit: int,
        offset: int,
        sort,
        published: bool,
        shared: bool,
    ):
        return crud_dataset.list_datasets(
            self.getCurrentUser(),
            published,
            shared,
            limit,
            offset,
            sort,
        )

    @access.user
    @autoDescribeRoute(
        Description("Get dataset metadata").modelParam(
            "id", level=AccessType.READ, **DatasetModelParam
        )
    )
    def get_meta(self, folder):
        return crud_dataset.get_dataset(folder, self.getCurrentUser()).model_dump(exclude_none=True)

    @access.user
    @autoDescribeRoute(
        Description("Get calibration information of dataset").modelParam(
            "folderId",
            description="Folder id of a video clip",
            model=Folder,
            paramType="query",
            required=True,
            level=AccessType.READ,
        )
    )
    def get_dataset_calibration(
        self,
        folder,
    ):
        return crud_dataset.get_calibration(self.getCurrentUser(), folder)

    @access.user
    @autoDescribeRoute(
        Description("Set the stereoscopic calibration file for a dataset")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .param(
            "fileId",
            "Girder file id of a calibration file already uploaded to the dataset folder",
            required=True,
        )
    )
    def set_dataset_calibration(self, folder, fileId):
        return crud_dataset.set_calibration(self.getCurrentUser(), folder, fileId)

    @access.user
    @autoDescribeRoute(
        Description("Set the optional metadata file for a dataset")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .param(
            "itemId",
            "Girder item id of a metadata file already uploaded to the dataset folder",
            required=True,
        )
    )
    def set_dataset_metadata_file(self, folder, itemId):
        return crud_dataset.set_metadata_file(self.getCurrentUser(), folder, itemId)

    @access.public(scope=TokenScope.DATA_READ, cookie=True)
    @rawResponse
    @autoDescribeRoute(
        Description("Get dataset configuration").modelParam(
            "id", level=AccessType.READ, **DatasetModelParam
        )
    )
    def get_configuration(self, folder):
        # A dataset configuration consists of MetadataMutable properties.
        expose = MetadataMutable.model_fields.keys()
        try:
            hierarchy = crud_dataset.type_hierarchy_for_export(folder, self.getCurrentUser())
        except RestException as error:
            return _raw_rest_error(self, error)
        setContentDisposition(f'{folder["name"]}.config.json')
        configuration = crud_dataset.get_dataset(folder, self.getCurrentUser()).model_dump(
            exclude_none=True, include=expose
        )
        configuration.pop('typeHierarchy', None)
        if hierarchy is not None:
            configuration['typeHierarchy'] = hierarchy
        return json.dumps(configuration, indent=2)

    @access.user
    @autoDescribeRoute(
        Description("Get dataset source media").modelParam(
            "id", level=AccessType.READ, **DatasetModelParam
        )
    )
    def get_media(self, folder):
        return crud_dataset.get_media(folder, self.getCurrentUser()).model_dump(exclude_none=True)

    @access.user
    @autoDescribeRoute(
        Description(
            "Load normalized frame-metadata attachment identities for the panel. "
            "The server classifies sidecars by name only and never parses them; the client "
            "downloads and parses the bytes."
        ).modelParam("id", level=AccessType.READ, **DatasetModelParam)
    )
    def get_frame_metadata_sources(self, folder):
        return crud_dataset.load_frame_metadata_sources(folder, self.getCurrentUser())

    @access.user
    @autoDescribeRoute(
        Description("List scoring results stored on a dataset, newest first").modelParam(
            "id", level=AccessType.READ, **DatasetModelParam
        )
    )
    def list_scoring_results(self, folder):
        return crud_scoring.list_results(folder)

    @access.user
    @autoDescribeRoute(
        Description("Load one scoring result")
        .modelParam("id", level=AccessType.READ, **DatasetModelParam)
        .modelParam(
            "resultId",
            description="scoring result item id",
            model=Item,
            paramType='path',
            level=AccessType.READ,
            required=True,
        )
    )
    def get_scoring_result(self, folder, item):
        return crud_scoring.load_result(folder, item)

    @access.user
    @autoDescribeRoute(
        Description("Delete one scoring result")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .modelParam(
            "resultId",
            description="scoring result item id",
            model=Item,
            paramType='path',
            level=AccessType.WRITE,
            required=True,
        )
    )
    def delete_scoring_result(self, folder, item):
        crud_scoring.delete_result(folder, item)

    @access.user
    @autoDescribeRoute(
        Description("Annotation sets and revisions a scoring source can use").modelParam(
            "id", level=AccessType.READ, **DatasetModelParam
        )
    )
    def get_scoring_sources(self, folder):
        return crud_scoring.source_options(folder)

    @access.public(scope=TokenScope.DATA_READ, cookie=True)
    @autoDescribeRoute(
        Description("Export all selected datasets")
        .jsonParam(
            "folderIds",
            "List of track types to filter by",
            paramType="query",
            required=True,
            default=[],
            requireArray=True,
        )
        .param(
            "includeMedia",
            "Include media content",
            paramType="query",
            dataType="boolean",
            default=True,
        )
        .param(
            "includeDetections",
            "Include annotation content",
            paramType="query",
            dataType="boolean",
            default=True,
        )
        .param(
            "excludeBelowThreshold",
            "Exclude tracks with confidencePairs below set threshold",
            paramType="query",
            dataType="boolean",
            default=False,
        )
        .jsonParam(
            "typeFilter",
            "List of track types to filter by",
            paramType="query",
            required=False,
            default=None,
            requireArray=True,
        )
    )
    def export(
        self,
        folderIds: List[str],
        includeMedia: bool,
        includeDetections: bool,
        excludeBelowThreshold: bool,
        typeFilter: Optional[List[str]],
    ):
        girder_folders = []
        for folder in folderIds:
            girder_folders.append(
                Folder().load(folder, level=AccessType.READ, user=self.getCurrentUser())
            )
        try:
            gen = crud_dataset.export_datasets_zipstream(
                girder_folders,
                self.getCurrentUser(),
                includeMedia=includeMedia,
                includeDetections=includeDetections,
                excludeBelowThreshold=excludeBelowThreshold,
                typeFilter=typeFilter,
            )
        except RestException as error:
            return _raw_rest_error(self, error)
        zip_name = "batch_export.zip"
        if len(girder_folders) == 1:
            zip_name = f"{girder_folders[0]['name']}.zip"
        setContentDisposition(zip_name, mime='application/zip')
        return gen

    @access.user
    @autoDescribeRoute(
        Description("Test whether or not a set of files are safe to upload").jsonParam(
            "files",
            (
                "A list of filenames, or an object {files: [...], tiffs: {name: {kind, reason}},"
                " tiffMode: 'auto' | 'frames' | 'tiled'} where tiffs is what the client read"
                " from each TIFF's header."
            ),
            paramType="body",
        )
    )
    def validate_files(self, files):
        if isinstance(files, list):
            return crud_dataset.validate_files(files)
        if not isinstance(files, dict) or not isinstance(files.get('files'), list):
            raise RestException('Body must be a list of filenames or an object with "files"')
        tiffs = files.get('tiffs') or {}
        if not isinstance(tiffs, dict):
            raise RestException('"tiffs" must be an object')
        return crud_dataset.validate_files(
            files['files'],
            tiffs={str(k): v for k, v in tiffs.items() if isinstance(v, dict)},
            tiff_mode=str(files.get('tiffMode') or 'auto'),
        )

    @access.user
    @autoDescribeRoute(
        Description(
            "Resolve container folders to descendant DIVE datasets. "
            "Annotated folders are returned as-is; their children are not walked."
        ).jsonParam(
            "folderIds",
            "Folder ids to resolve",
            paramType="query",
            required=True,
            default=[],
            requireArray=True,
        )
    )
    def resolve_selection(self, folderIds: List[str]):
        return crud_dataset.resolve_folder_datasets(self.getCurrentUser(), folderIds)

    @access.user
    @autoDescribeRoute(
        Description(
            "Apply a training split to every DIVE dataset under the given root folders "
            "and store the same split on each root folder's metadata."
        ).jsonParam(
            "body",
            description='{"folderIds": ["..."], "trainingSplit": "train"|"validation"|"test"|null}',
            paramType="body",
            requireObject=True,
        )
    )
    def bulk_training_split(self, body):
        folder_ids = body.get('folderIds')
        if not isinstance(folder_ids, list):
            raise RestException('folderIds must be an array', code=400)
        training_split = body.get('trainingSplit', None)
        if training_split is not None and not isinstance(training_split, str):
            raise RestException('trainingSplit must be a string or null', code=400)
        return crud_dataset.bulk_set_training_split_under_folders(
            self.getCurrentUser(),
            folder_ids,
            training_split,
        )

    @access.user
    @autoDescribeRoute(
        Description("Update mutable metadata fields")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .jsonParam(
            "data",
            description="schema: MetadataMutableUpdateArgs",
            requireObject=True,
            paramType="body",
        )
    )
    def patch_metadata(self, folder, data):
        if 'typeHierarchy' not in data:
            return crud_dataset.update_metadata(folder, data)
        parent = crud.get_multicam_parent_folder(folder, self.getCurrentUser())
        if parent is None:
            if crud.get_multicam_owner_folder(folder) is not None:
                raise RestException(
                    'Write access to the multicamera parent is required '
                    'to change its type hierarchy.',
                    code=403,
                )
            return crud_dataset.update_metadata(folder, data)
        camera_data = dict(data)
        hierarchy = camera_data.pop('typeHierarchy')
        hierarchy_data = {'typeHierarchy': hierarchy}
        crud_dataset.validate_type_hierarchy_update(parent, hierarchy_data)
        if camera_data:
            crud_dataset.validate_metadata_shape(camera_data)
        result = crud_dataset.update_metadata(parent, hierarchy_data)
        if camera_data:
            crud_dataset.update_metadata(folder, camera_data)
        crud_dataset.remove_camera_type_hierarchy(folder)
        return result

    @access.user
    @autoDescribeRoute(
        Description("Update set of possible attributes")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .jsonParam(
            "data",
            description="schema: AttributeUpdateArgs",
            requireObject=True,
            paramType="body",
        )
    )
    def patch_attributes(self, folder, data):
        return crud_dataset.update_attributes(folder, data)

    @access.user
    @autoDescribeRoute(
        Description("Update set of possible attributes")
        .modelParam("id", level=AccessType.WRITE, **DatasetModelParam)
        .jsonParam(
            "data",
            description="schema: AttributeTrackFilterUpdateArgs",
            requireObject=True,
            paramType="body",
        )
    )
    def patch_attribute_track_filters(self, folder, data):
        return crud_dataset.update_attribute_track_filters(folder, data)
