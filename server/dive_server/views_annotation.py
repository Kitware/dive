import gzip
from typing import List, Optional

import cherrypy
from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import Resource, setRawResponse, setResponseHeader
from girder.constants import AccessType, TokenScope
from girder.exceptions import RestException
from girder.models.folder import Folder

from dive_utils import constants, fromMeta, setContentDisposition

from . import crud, crud_annotation, crud_dataset

DatasetModelParam = {
    'description': "dataset id",
    'model': Folder,
    'paramType': 'query',
    'required': True,
}


def annotation_params(summary: str) -> Description:
    """Paging, dataset, revision and set params shared by the annotation list routes"""
    return (
        Description(summary)
        .pagingParams("id", defaultLimit=0)
        .modelParam("folderId", **DatasetModelParam, level=AccessType.READ)
        .param('revision', 'revision', dataType='integer', required=False)
        .param('set', 'set', dataType='string', required=False)
    )


GetAnnotationParams = annotation_params("Get annotations of a dataset")


def _accepts_gzip() -> bool:
    for encoding in cherrypy.request.headers.elements('Accept-Encoding'):
        if encoding.value in ('gzip', '*') and encoding.qvalue > 0:
            return True
    return False


def _annotation_list(model, folder, limit: int, offset: int, sort, revision, set):
    """
    The whole list comes from the revision-keyed cache as gzip-compressed JSON;
    a page or another order is read and encoded per request as before.
    """
    if (
        limit
        or offset
        or [tuple(s) for s in sort] != [tuple(s) for s in crud_annotation.DEFAULT_ANNOTATION_SORT]
    ):
        return model.list(folder, limit=limit, offset=offset, sort=sort, revision=revision, set=set)
    body = crud_annotation.annotation_list_gzip(model, folder, revision=revision, set=set)
    setRawResponse()
    setResponseHeader('Content-Type', 'application/json')
    setResponseHeader('Vary', 'Accept-Encoding')
    if _accepts_gzip():
        setResponseHeader('Content-Encoding', 'gzip')
        return body
    return gzip.decompress(body)


class AnnotationResource(Resource):
    """RESTFul Annotation Resource"""

    def __init__(self, resourceName):
        super(AnnotationResource, self).__init__()
        self.resourceName = resourceName

        self.route("GET", ("track",), self.get_tracks)
        self.route("GET", ("track", "authors"), self.get_track_authors)
        self.route("GET", ("group",), self.get_groups)
        self.route("GET", ("revision",), self.get_revisions)
        self.route("GET", ("export",), self.export)
        self.route("GET", ("labels",), self.get_labels)
        self.route("GET", ("sets",), self.get_sets)
        self.route("PATCH", (), self.save_annotations)
        self.route("POST", ("rollback",), self.rollback)

    @access.user
    @autoDescribeRoute(GetAnnotationParams)
    def get_tracks(self, limit: int, offset: int, sort, folder, revision, set):
        return _annotation_list(
            crud_annotation.TrackItem(), folder, limit, offset, sort, revision, set
        )

    @access.user
    @autoDescribeRoute(
        annotation_params(
            "List the user who last saved each track.  A save rewrites the whole track, "
            "so this is the last user to change the track, not the creator of each detection."
        )
    )
    def get_track_authors(self, limit: int, offset: int, sort, folder, revision, set):
        tracks, total = crud_annotation.track_authors(
            folder, limit=limit, offset=offset, sort=sort, revision=revision, set=set
        )
        cherrypy.response.headers['Girder-Total-Count'] = total
        return tracks

    @access.user
    @autoDescribeRoute(GetAnnotationParams)
    def get_groups(self, limit: int, offset: int, sort, folder, revision, set):
        return _annotation_list(
            crud_annotation.GroupItem(), folder, limit, offset, sort, revision, set
        )

    @access.user
    @autoDescribeRoute(
        Description("Get dataset annotation revision log")
        .pagingParams("revision", defaultLimit=20)
        .modelParam("folderId", **DatasetModelParam, level=AccessType.READ)
        .param(
            "set",
            "Custom set name for any annotations that are loaded",
            paramType="query",
            dataType="string",
            default='',
            required=False,
        )
    )
    def get_revisions(self, limit: int, offset: int, sort, folder, set):
        cursor, total = crud_annotation.RevisionLogItem().list(
            folder, limit, offset, sort, None, set
        )
        cherrypy.response.headers['Girder-Total-Count'] = total
        return cursor

    @access.user
    @autoDescribeRoute(
        Description("Get dataset annotation revision log")
        .pagingParams("revision", defaultLimit=20)
        .modelParam("folderId", **DatasetModelParam, level=AccessType.READ)
    )
    def get_sets(self, limit: int, offset: int, sort, folder):
        cursor = crud_annotation.RevisionLogItem().sets(folder, limit, offset, sort)
        return cursor

    @access.public(scope=TokenScope.DATA_READ, cookie=True)
    @autoDescribeRoute(
        Description("Export annotations of a clip into CSV format.")
        .modelParam("folderId", **DatasetModelParam, level=AccessType.READ)
        .param(
            "excludeBelowThreshold",
            "Exclude tracks with confidencePairs below set threshold.",
            paramType="query",
            dataType="boolean",
            default=False,
        )
        .param(
            "revisionId",
            "Optional revision to export from.  Default is latest.",
            paramType="query",
            dataType="integer",
            default=None,
            required=False,
        )
        .param(
            'format',
            'Optional export format.',
            paramType='query',
            dataType='string',
            default='viame_csv',
            enum=['viame_csv', 'dive_json', 'coco_json'],
            required=False,
        )
        .jsonParam(
            "typeFilter",
            "List of track types to filter by.  Default is no filtering.",
            paramType="query",
            required=False,
            default=None,
            requireArray=True,
        )
        .param(
            "set",
            "Annotation set to export (viame_csv only).  Default is the default set.",
            paramType="query",
            dataType="string",
            default=None,
            required=False,
        )
    )
    def export(
        self,
        folder,
        excludeBelowThreshold: bool,
        revisionId: int,
        format: str,
        typeFilter: Optional[List[str]],
        set: Optional[str],
    ):
        crud.verify_dataset(folder)

        if fromMeta(folder, constants.TypeMarker) == constants.MultiType:
            gen = crud_dataset.export_multicam_annotations_zipstream(
                folder,
                self.getCurrentUser(),
                format,
                excludeBelowThreshold,
                typeFilter,
                revisionId,
            )
            setContentDisposition(f'{folder["name"]}.zip', mime='application/zip')
            return gen

        if format == 'viame_csv':
            filename, gen = crud_annotation.get_annotation_csv_generator(
                folder,
                self.getCurrentUser(),
                excludeBelowThreshold=excludeBelowThreshold,
                typeFilter=typeFilter,
                revision=revisionId,
                set=set or None,
            )
            setContentDisposition(filename, mime='text/csv')
            return gen
        elif format == 'dive_json':
            setContentDisposition(f'{folder["name"]}.dive.json', mime='application/json')
            setRawResponse()
            return crud_dataset._dive_json_export_text(
                folder,
                revisionId,
                excludeBelowThreshold,
                typeFilter,
            ).encode('utf-8')
        elif format == 'coco_json':
            setContentDisposition(f'{folder["name"]}.coco.json', mime='application/json')
            setRawResponse()
            return crud_dataset._coco_json_export_text(
                folder,
                self.getCurrentUser(),
                revisionId,
                excludeBelowThreshold,
                typeFilter,
            ).encode('utf-8')
        else:
            raise RestException(f'Format {format} is not a valid option.')

    @access.user
    @autoDescribeRoute(
        Description("Update annotations")
        .modelParam("folderId", **DatasetModelParam, level=AccessType.WRITE)
        .jsonParam("body", "upsert and delete tracks", paramType="body", requireObject=True)
    )
    def save_annotations(self, folder, body, set=None):
        crud.verify_dataset(folder)
        validated: crud_annotation.AnnotationUpdateArgs = crud.get_validated_model(
            crud_annotation.AnnotationUpdateArgs, **body
        )
        upsert_tracks = [track.model_dump(exclude_none=True) for track in validated.tracks.upsert]
        upsert_groups = [group.model_dump(exclude_none=True) for group in validated.groups.upsert]
        user = self.getCurrentUser()
        return crud_annotation.save_annotations(
            folder,
            user,
            upsert_tracks=upsert_tracks,
            delete_tracks=validated.tracks.delete,
            upsert_groups=upsert_groups,
            delete_groups=validated.groups.delete,
            set=validated.set,
        )

    @access.user
    @autoDescribeRoute(
        Description("Rollback annotation revision to the specified version")
        .modelParam("folderId", **DatasetModelParam, level=AccessType.WRITE)
        .param('revision', 'revision', dataType='integer')
    )
    def rollback(self, folder, revision):
        crud.verify_dataset(folder)
        crud_annotation.rollback(folder, revision)

    @access.user
    @autoDescribeRoute(
        Description("Get all labels visible to a particular user")
        .param(
            constants.PublishedMarker,
            'Return only labels from published data',
            required=False,
            default=True,
            dataType='boolean',
        )
        .param(
            constants.SharedMarker,
            'Return only labels from data shared with me',
            required=False,
            default=True,
            dataType='boolean',
        )
    )
    def get_labels(self, published: bool, shared: bool):
        return crud_annotation.get_labels(self.getCurrentUser(), published=published, shared=shared)
