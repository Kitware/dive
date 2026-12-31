"""adds functionality to existing girder views"""

from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import Resource, boundHandler
from girder.constants import AccessType, SortDir
from girder.models.folder import Folder
from girder_jobs.models import job
from girder_worker.utils import JobStatus

from . import crud_override


@access.user
@boundHandler
@autoDescribeRoute(Description('Get number of outstanding jobs'))
def countJobs(self):
    outstanding = (
        job.Job()
        .find(
            {
                "status": {
                    "$in": [
                        JobStatus.INACTIVE,
                        JobStatus.QUEUED,
                        JobStatus.RUNNING,
                        JobStatus.CANCELING,
                        JobStatus.CONVERTING_INPUT,
                        JobStatus.CONVERTING_OUTPUT,
                        JobStatus.FETCHING_INPUT,
                        JobStatus.PUSHING_OUTPUT,
                    ]
                }
            }
        )
        .count()
    )

    return {
        'outstanding': outstanding,
    }


@access.user
@autoDescribeRoute(
    Description("List shared folders to the user.")
    .pagingParams("created", defaultSortDir=SortDir.DESCENDING)
    .param(
        "onlyNonAccessibles",
        "Returns only folder that are shared with the user but are under a private directory",
        paramType="query",
        dataType="boolean",
        default=True,
        required=False,
    )
)
def list_shared_folders(limit: int, offset: int, sort, onlyNonAccessibles: bool):
    return crud_override.list_shared_folders(
        Resource().getCurrentUser(), limit, offset, sort, onlyNonAccessibles
    )


@access.user
@autoDescribeRoute(
    Description("Get the path to the root, or closest shared parent, of the folder's hierarchy.")
    .modelParam("id", model=Folder, level=AccessType.READ)
    .errorResponse('ID was invalid.')
    .errorResponse('Read access was denied for the folder.', 403)
)
def get_root_path_or_relative(folder):
    return crud_override.get_root_path_or_relative(Resource().getCurrentUser(), folder)
