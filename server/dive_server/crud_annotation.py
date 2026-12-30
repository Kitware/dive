from typing import Callable, Generator, Iterable, List, Optional, Tuple

from girder.constants import AccessType
from girder.models.folder import Folder
from pydantic import ConfigDict, Field
import pymongo
from pymongo.cursor import Cursor

from dive_server import crud, crud_dataset
from dive_server.annotation_response_cache import annotation_response_cache, encode_json_gzip
from dive_utils import constants, fromMeta, models, types
from dive_utils.base_model import DiveModel, LaxInt
from dive_utils.serializers import viame

DATASET = 'dataset'
SET = 'set'
REVISION_DELETED = 'rev_deleted'
REVISION_CREATED = 'rev_created'
REVISION = 'revision'
IDENTIFIER = 'id'

DEFAULT_ANNOTATION_SORT = [[IDENTIFIER, 1]]
DEFAULT_REVISION_SORT = [[REVISION, pymongo.DESCENDING]]


class BaseItem(crud.PydanticModel):
    def list(
        self,
        dsFolder: types.GirderModel,
        limit=0,
        offset=0,
        sort=DEFAULT_ANNOTATION_SORT,
        revision: Optional[int] = None,
        set: Optional[str] = None,
    ) -> Cursor:
        query = self.list_query(dsFolder, revision, set)
        return self.find(
            offset=offset, limit=limit, sort=sort, query=query, fields=self.PROJECT_FIELDS
        )

    def list_query(
        self,
        dsFolder: types.GirderModel,
        revision: Optional[int] = None,
        set: Optional[str] = None,
    ) -> dict:
        """Query for the annotations visible at revision (default latest)"""
        head: int = RevisionLogItem().latest(dsFolder, set) if revision is None else revision
        query = {
            DATASET: dsFolder['_id'],
            REVISION_CREATED: {'$lte': head},
            '$or': [{REVISION_DELETED: {'$gt': head}}, {REVISION_DELETED: {'$exists': False}}],
        }
        if set:
            query[SET] = set
        else:
            query[SET] = None
        return query

    def initialize(self):
        self._indices = [
            # Index for finding tracks in a dataset
            [[(DATASET, 1), (IDENTIFIER, 1)], {}],
            # Index for ensuring uniqueness and dataset consistency
            [[(DATASET, 1), (IDENTIFIER, 1), (REVISION_CREATED, 1)], {'unique': True}],
        ]
        super().initialize(self.NAME, self.MODEL)


class TrackItem(BaseItem):
    PROJECT_FIELDS = {
        **{'_id': 0},
        **{key: 1 for key in models.Track.model_fields.keys()},
    }
    NAME = 'trackItem'
    MODEL = models.TrackItemSchema


class GroupItem(BaseItem):
    PROJECT_FIELDS = {
        **{'_id': 0},
        **{key: 1 for key in models.Group.model_fields.keys()},
    }
    NAME = 'groupItem'
    MODEL = models.GroupItemSchema


class RevisionLogItem(crud.PydanticModel):
    PROJECT_FIELDS = {'_id': 0}

    def initialize(self):
        self._indices = [
            [[(DATASET, 1), (REVISION, 1)], {'unique': True}],
            [[('created', 1)], {}],
        ]
        super().initialize("revisionLogItem", models.RevisionLog)

    def latest(self, dsFolder: types.GirderModel, set: Optional[str] = None) -> int:
        return (self.entry(dsFolder, set=set) or {}).get(
            REVISION, 0
        )  # Revision 0 is always the empty revision

    def entry(
        self,
        dsFolder: types.GirderModel,
        revision: Optional[int] = None,
        set: Optional[str] = None,
    ) -> Optional[dict]:
        """The log entry of a revision (default latest), or None for the empty revision"""
        query: dict = {DATASET: dsFolder['_id']}
        if revision is not None:
            # Revision numbers are unique per dataset across sets.
            query[REVISION] = revision
        elif set:
            query[SET] = set
        return self.findOne(query, sort=[[REVISION, pymongo.DESCENDING]])

    def exec_time(
        self,
        dsFolder: types.GirderModel,
        revision: Optional[int] = None,
        set: Optional[str] = None,
    ) -> Optional[float]:
        """Seconds the pipeline behind a revision (default latest) of a set ran for, if known"""
        # The default set is logged as either None or an empty string.
        query: dict = {DATASET: dsFolder['_id'], SET: set or {'$in': [None, '']}}
        if revision is not None:
            query[REVISION] = {'$lte': revision}
        entry = self.findOne(query, sort=[[REVISION, pymongo.DESCENDING]])
        return (entry or {}).get('execTime')

    def list(
        self,
        dsFolder: types.GirderModel,
        limit=0,
        offset=0,
        sort=DEFAULT_REVISION_SORT,
        before: Optional[int] = None,
        set: Optional[str] = None,
    ) -> Tuple[Cursor, int]:
        query: dict = {DATASET: dsFolder['_id']}
        if before is not None:
            query[REVISION] = {'$lte': before}
        if set:
            query[SET] = set
        cursor = self.find(
            offset=offset,
            limit=limit,
            sort=sort,
            query=query,
            fields=RevisionLogItem.PROJECT_FIELDS,
        )
        total = self.find(query=query).count()
        return cursor, total

    def sets(
        self,
        dsFolder: types.GirderModel,
        limit=0,
        offset=0,
        sort=DEFAULT_REVISION_SORT,
    ) -> Tuple[Cursor, int]:
        query: dict = {DATASET: dsFolder['_id']}
        cursor = self.find(
            offset=offset,
            limit=limit,
            sort=sort,
            query=query,
            fields=RevisionLogItem.PROJECT_FIELDS,
        ).distinct(SET)
        return cursor


def track_authors(
    dsFolder: types.GirderModel,
    limit=0,
    offset=0,
    sort=DEFAULT_ANNOTATION_SORT,
    revision: Optional[int] = None,
    set: Optional[str] = None,
) -> Tuple[List[dict], int]:
    """
    List the visible version of each track with the revision log entry that saved it.

    A save rewrites the whole track, so the author is the last user to change the
    track, not necessarily the user who created each detection.
    """
    track_model = TrackItem()
    query = track_model.list_query(dsFolder, revision, set)
    # Leave out features: they are the bulk of each document and only the count is needed
    fields = {
        '_id': 0,
        IDENTIFIER: 1,
        'begin': 1,
        'end': 1,
        REVISION_CREATED: 1,
        'featureCount': {'$size': {'$ifNull': ['$features', []]}},
    }
    cursor = track_model.find(query=query, offset=offset, limit=limit, sort=sort, fields=fields)
    tracks = list(cursor)
    total = track_model.collection.count_documents(query)

    revisions = {
        entry[REVISION]: entry
        for entry in RevisionLogItem().find(
            query={
                DATASET: dsFolder['_id'],
                REVISION: {'$in': list({track[REVISION_CREATED] for track in tracks})},
            },
            fields={
                '_id': 0,
                REVISION: 1,
                'author_id': 1,
                'author_name': 1,
                'created': 1,
                'description': 1,
            },
        )
    }
    for track in tracks:
        entry = revisions.get(track[REVISION_CREATED], {})
        track['author_id'] = entry.get('author_id')
        track['author_name'] = entry.get('author_name')
        track['created'] = entry.get('created')
        track['description'] = entry.get('description')
    return tracks, total


def annotation_list_gzip(
    model: BaseItem,
    dsFolder: types.GirderModel,
    revision: Optional[int] = None,
    set: Optional[str] = None,
) -> bytes:
    """
    Every annotation of the model visible at a revision (default latest), as a
    gzip-compressed JSON array, cached per revision log entry.
    """
    entry = RevisionLogItem().entry(dsFolder, revision=revision, set=set)
    if entry is None:
        # The empty revision, or one that does not exist: nothing to key a cache on.
        head = 0 if revision is None else revision
        return encode_json_gzip(model.list(dsFolder, revision=head, set=set))
    head = entry[REVISION]
    # The entry's ObjectId changes if a rollback removes this revision and a later
    # save issues the number again, so a cached body can never outlive its data.
    key = (model.name, str(dsFolder['_id']), set or '', head, str(entry['_id']))
    return annotation_response_cache.get_or_create(
        key, lambda: encode_json_gzip(model.list(dsFolder, revision=head, set=set))
    )


def rollback(dsFolder: types.GirderModel, revision: int):
    """Reset to previous revision."""
    # TODO implement immutabble forward-rollback (like git revert)
    # Logic: delete everything created after revision
    # And erase deletions for anything deleted after revision
    dsId = dsFolder['_id']
    RevisionLogItem().removeWithQuery({DATASET: dsId, REVISION: {'$gt': revision}})
    removeQuery = {DATASET: dsId, REVISION_CREATED: {'$gt': revision}}
    # Deletion is lazy, so restoring a record means clearing its rev_deleted
    # tombstone.  Those records must be selected by REVISION_DELETED: keying this
    # off REVISION_CREATED only ever matches records removeWithQuery just dropped,
    # leaving live records tombstoned with a revision number that save_annotations
    # will re-issue, silently deleting them again on the next save.
    restoreQuery = {DATASET: dsId, REVISION_DELETED: {'$gt': revision}}
    updateQuery = {'$unset': {REVISION_DELETED: ""}}
    TrackItem().removeWithQuery(removeQuery)
    TrackItem().update(restoreQuery, updateQuery)
    GroupItem().removeWithQuery(removeQuery)
    GroupItem().update(restoreQuery, updateQuery)


def get_annotation_csv_generator(
    folder: types.GirderModel,
    user: types.GirderUserModel,
    excludeBelowThreshold=False,
    typeFilter=None,
    revision=None,
    set: Optional[str] = None,
) -> Tuple[str, Callable[[], Generator[str, None, None]]]:
    """Get the annotation generator for a folder"""
    fps = None
    imageFiles = None

    source_type = fromMeta(folder, constants.TypeMarker)
    if source_type == constants.VideoType:
        fps = fromMeta(folder, constants.FPSMarker)
    elif source_type == constants.ImageSequenceType:
        imageFiles = [img['name'] for img in crud.valid_images(folder, user)]

    thresholds = fromMeta(folder, "confidenceFilters", {})
    datasetInfo = fromMeta(folder, "datasetInfo", {})

    def downloadGenerator():
        datalist = TrackItem().list(folder, revision=revision, set=set)
        for data in viame.export_tracks_as_csv(
            datalist,
            excludeBelowThreshold,
            thresholds=thresholds,
            filenames=imageFiles,
            fps=fps,
            typeFilter=typeFilter,
            revision=revision,
            datasetInfo=datasetInfo,
            execTime=RevisionLogItem().exec_time(folder, revision=revision, set=set),
        ):
            yield data

    filename = folder["name"] + ".csv"
    return filename, downloadGenerator


class TrackUpdateArgs(DiveModel):
    delete: List[LaxInt] = Field(default_factory=list)
    upsert: List[models.Track] = Field(default_factory=list)


class GroupUpdateArgs(DiveModel):
    delete: List[LaxInt] = Field(default_factory=list)
    upsert: List[models.Group] = Field(default_factory=list)


class AnnotationUpdateArgs(DiveModel):
    tracks: TrackUpdateArgs = Field(default_factory=TrackUpdateArgs)
    groups: GroupUpdateArgs = Field(default_factory=GroupUpdateArgs)
    set: Optional[str] = None

    model_config = ConfigDict(extra='ignore')


def save_annotations(
    dsFolder: types.GirderModel,
    user: types.GirderUserModel,
    upsert_tracks: Optional[Iterable[dict]] = None,
    delete_tracks: Optional[Iterable[int]] = None,
    upsert_groups: Optional[Iterable[dict]] = None,
    delete_groups: Optional[Iterable[int]] = None,
    description="save",
    overwrite=False,
    set='',
    exec_time: Optional[float] = None,
):
    """
    Annotations are lazy-deleted by marking their staleness property as true.

    :param exec_time: seconds the pipeline that produced the annotations ran for. An edit
        (``overwrite=False``) that gives none keeps the value of the revision it edits.
    """
    datasetId = dsFolder['_id']
    new_revision = RevisionLogItem().latest(dsFolder) + 1
    delete_annotation_update = {'$set': {REVISION_DELETED: new_revision}}

    if upsert_tracks is None:
        upsert_tracks = []
    if upsert_groups is None:
        upsert_groups = []
    if delete_tracks is None:
        delete_tracks = []
    if delete_groups is None:
        delete_groups = []

    def update_collection(
        collection: crud.PydanticModel,
        upsert_list: Iterable[dict],
        delete_list: Iterable[int],
        set: Optional[str] = None,
    ):
        expire_operations = []  # Mark existing records as deleted
        expire_result = {}
        insert_operations = []  # Insert new records
        insert_result = {}

        if overwrite:
            query = {DATASET: datasetId, REVISION_DELETED: {'$exists': False}}
            if set:
                query[SET] = set
            expire_result = collection.collection.bulk_write(
                [pymongo.UpdateMany(query, delete_annotation_update)]
            ).bulk_api_result

        for id in delete_list:
            filter = {IDENTIFIER: id, DATASET: datasetId, REVISION_DELETED: {'$exists': False}}
            if set:
                filter[SET] = set
            # UpdateMany for safety, UpdateOne would also work
            expire_operations.append(pymongo.UpdateMany(filter, delete_annotation_update))

        for newdict in upsert_list:
            update_dict = {DATASET: datasetId, REVISION_CREATED: new_revision}
            if set:
                update_dict[SET] = set
            newdict.update(update_dict)
            newdict.pop(REVISION_DELETED, None)
            filter = {
                IDENTIFIER: newdict[IDENTIFIER],
                DATASET: datasetId,
                REVISION_DELETED: {'$exists': False},
            }
            if set:
                filter[SET] = set
            if not overwrite:
                # UpdateMany for safety, UpdateOne would also work
                expire_operations.append(pymongo.UpdateMany(filter, delete_annotation_update))
            insert_operations.append(pymongo.InsertOne(newdict))

        # Ordered=false allows fast parallel writes
        if len(expire_operations):
            expire_result = collection.collection.bulk_write(
                expire_operations, ordered=False
            ).bulk_api_result
        if len(insert_operations):
            insert_result = collection.collection.bulk_write(
                insert_operations, ordered=False
            ).bulk_api_result

        additions = insert_result.get('nInserted', 0)
        deletions = expire_result.get('nModified', 0)
        return additions, deletions

    track_additions, track_deletions = update_collection(
        TrackItem(), upsert_tracks, delete_tracks, set
    )
    group_additions, group_deletions = update_collection(
        GroupItem(), upsert_groups, delete_groups, set
    )
    additions = track_additions + group_additions
    deletions = track_deletions + group_deletions

    if additions or deletions:
        if exec_time is None and not overwrite:
            exec_time = RevisionLogItem().exec_time(dsFolder, set=set)
        # Write the revision to the log
        log_entry = models.RevisionLog(
            dataset=datasetId,
            author_name=user['login'],
            author_id=user['_id'],
            revision=new_revision,
            additions=additions,
            deletions=deletions,
            description=description,
            set=set,
            execTime=exec_time,
        )
        RevisionLogItem().create(log_entry)

    return {"updated": additions, "deleted": deletions}


def clone_annotations(
    source: types.GirderModel,
    dest: types.GirderModel,
    user: types.GirderUserModel,
    revision: Optional[int] = None,
):
    track_iter = TrackItem().list(source, revision=revision)
    group_iter = GroupItem().list(source, revision=revision)
    save_annotations(
        dest,
        user,
        upsert_tracks=track_iter,
        upsert_groups=group_iter,
        description="initialize clone",
        exec_time=RevisionLogItem().exec_time(source, revision=revision),
    )


def get_annotations(
    dataset: types.GirderModel, revision: Optional[int] = None, set: Optional[str] = None
):
    """Get the DIVE json annotation file as a dict"""
    tracks = TrackItem().list(dataset, revision=revision)
    groups = GroupItem().list(dataset, revision=revision)
    annotations: types.DIVEAnnotationSchema = {
        'tracks': {},
        'groups': {},
        'version': constants.AnnotationsCurrentVersion,
    }
    for t in tracks:
        serialized = models.Track(**t).model_dump(exclude_none=True)
        annotations['tracks'][serialized['id']] = serialized
    for g in groups:
        serialized = models.Group(**g).model_dump(exclude_none=True)
        annotations['groups'][serialized['id']] = serialized
    return annotations


def add_annotations(
    dataset: types.GirderModel,
    new_tracks: dict,
    prepend='',
    revision: Optional[int] = None,
    set: Optional[str] = None,
):
    tracks = TrackItem().list(dataset, revision=revision, set=set)
    annotations: types.DIVEAnnotationSchema = {
        'tracks': {},
        'groups': {},
        'version': constants.AnnotationsCurrentVersion,
    }
    max_track_id = -1
    for t in tracks:
        serialized = models.Track(**t).model_dump(exclude_none=True)
        annotations['tracks'][serialized['id']] = serialized
        max_track_id = max(max_track_id, serialized['id'])
    # Now add in the new tracks while renaming them
    for key in new_tracks.keys():
        new_id = int(key) + max_track_id + 1
        new_id_str = str(new_id)
        annotations['tracks'][new_id_str] = new_tracks[key]
        annotations['tracks'][new_id_str]['id'] = new_id
        if prepend != '':
            track = annotations['tracks'][new_id_str]
            newPairs = []
            for confidencePairs in track['confidencePairs']:
                newPairs.append([f'{prepend}_{confidencePairs[0]}', confidencePairs[1]])
            annotations['tracks'][new_id_str]['confidencePairs'] = newPairs

    return annotations['tracks']


def get_labels(user: types.GirderUserModel, published=False, shared=False):
    """Find raw highest-score confidence-pair labels in datasets visible to ``user``.

    This aggregation intentionally does not resolve type hierarchies.  Resolved display
    types depend on each viewer's checked types and confidence thresholds, neither of
    which the server has.  The aggregation chooses the maximum raw score while keeping
    the first stored pair when scores tie.
    """
    accessLevel = AccessType.WRITE
    if published or shared:
        accessLevel = AccessType.READ
    pipeline = [
        {
            # Begin query by selecting datasets
            '$match': crud_dataset.get_dataset_query(
                user, published=published, shared=shared, level=accessLevel
            )
        },
        {
            # Left join to get annotationItems for all datasets
            '$lookup': {
                'from': 'trackItem',
                # Map the foreign key _id to dataset_id in the query
                'let': {'dataset_id': '$_id'},
                # Create a new field 'label' for each annotation
                'as': 'label',
                'pipeline': [
                    {'$match': {'$expr': {'$eq': ['$dataset', '$$dataset_id']}}},
                    {'$match': {'$expr': {'$eq': [{'$type': "$rev_deleted"}, 'missing']}}},
                    # Select the confidencePairs, which is the only field needed
                    {'$project': {'confidencePairs': 1}},
                    # Preserve the raw highest-score pair.  Do not resolve hierarchy here:
                    # resolved display types are viewer-specific (checked types/thresholds).
                    # A strict comparison keeps the first stored pair when scores tie.
                    {
                        '$set': {
                            'confidencePairs': {
                                '$reduce': {
                                    'input': '$confidencePairs',
                                    'initialValue': [],
                                    'in': {
                                        '$cond': [
                                            {
                                                '$or': [
                                                    {'$eq': [{'$size': '$$value'}, 0]},
                                                    {
                                                        '$gt': [
                                                            {'$arrayElemAt': ['$$this', 1]},
                                                            {'$arrayElemAt': ['$$value', 1]},
                                                        ]
                                                    },
                                                ]
                                            },
                                            '$$this',
                                            '$$value',
                                        ],
                                    },
                                },
                            }
                        }
                    },
                    # Reduce returns the winning [type, score] pair.  Library labels are
                    # strings, so project the pair back to its raw type name before grouping.
                    {'$set': {'confidencePairs': {'$arrayElemAt': ['$confidencePairs', 0]}}},
                    # Imported empty vectors have no raw label and must not create a null
                    # Library row.  The public label API guarantees string identifiers.
                    {'$match': {'$expr': {'$eq': [{'$type': '$confidencePairs'}, 'string']}}},
                ],
            },
        },
        # after the lookup, label will be an array of strings on each dataset.
        # unwind to duplicate N records in the query for N labels.
        {'$unwind': '$label'},
        # Preserve properties of dataset by moving them into a sub-object.
        {'$set': {'dataset': {'id': '$_id', 'name': '$name'}}},
        # Drop unwanted fields.
        {'$project': {'label.confidencePairs': 1, '_id': 1, 'dataset': 1}},
        # Group records by label values
        {
            '$group': {
                '_id': '$label.confidencePairs',
                'count': {'$count': {}},
                'datasets': {'$addToSet': '$dataset'},
            }
        },
        {'$sort': {'_id': 1}},
    ]
    return Folder().collection.aggregate(pipeline)
