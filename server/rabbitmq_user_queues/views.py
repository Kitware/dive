import logging
from typing import Optional
import uuid

from girder.api import access
from girder.api.describe import Description, autoDescribeRoute
from girder.api.rest import Resource
from girder.constants import AccessType
from girder.models.user import User
from pydantic import ValidationError
from pyrabbit2 import Client as PyRabbitClient

from dive_utils.private_queue import private_queue_permissions

from .constants import UserQueueMarker
from .models import Settings, UserQueueModel

logger = logging.getLogger(__name__)


def get_client(settings: Settings) -> PyRabbitClient:
    return PyRabbitClient(
        settings.netloc,
        settings.username,
        settings.password,
        scheme=settings.scheme,
    )


def set_user_permissions(
    client: PyRabbitClient, settings: Settings, username: str, login: str
) -> None:
    """Confine a user's RabbitMQ account to that user's own queues and control channel."""
    pattern = private_queue_permissions(login)
    client.set_vhost_permissions(settings.vhost, username, pattern, pattern, pattern)


def refresh_all_permissions() -> int:
    """
    Apply the current permissions to every account already issued.

    An account keeps the permissions it was created with until they are set again, so a
    change to the pattern does nothing for existing users without this.
    """
    settings = Settings()
    client = get_client(settings)
    refreshed = 0
    for user in User().find({UserQueueMarker: {'$exists': True}}):
        try:
            credentials = UserQueueModel(**(user[UserQueueMarker] or {}))
        except ValidationError:
            continue
        set_user_permissions(client, settings, credentials.username, user['login'])
        refreshed += 1
    return refreshed


class RabbitUserQueue(Resource):
    def __init__(self):
        super(RabbitUserQueue, self).__init__()
        self.resourceName = "rabbit_user_queues"
        self.route("POST", ("user", ":id"), self.upsert_user_queue)
        self.route("GET", ("ping",), self.ping)

    @access.user
    @autoDescribeRoute(
        Description("Get or create user queue")
        .modelParam("id", description="User ID", model=User, level=AccessType.ADMIN)
        .param('force', description='Force refresh', default=False, dataType='boolean')
    )
    def upsert_user_queue(self, user: dict, force):
        existing: Optional[dict] = user.get(UserQueueMarker, None)
        settings = Settings()
        if existing is not None and not force:
            try:
                parsed_credentials = UserQueueModel(**existing)
                # Credentials issued by an older version may carry wider permissions
                set_user_permissions(
                    get_client(settings), settings, parsed_credentials.username, user['login']
                )
                return parsed_credentials.with_broker_url(settings.broker_url_template)
            except ValidationError:
                pass

        # Generate new credentials
        client = get_client(settings)
        newUserQueue = UserQueueModel(
            **{
                # To allow users across multiple environments
                'username': f'g-{settings.vhost}-{user["login"]}',
                'password': str(uuid.uuid4()),
            }
        )
        client.create_user(newUserQueue.username, password=newUserQueue.password)

        set_user_permissions(client, settings, newUserQueue.username, user['login'])
        user[UserQueueMarker] = newUserQueue.model_dump()
        User().save(user)
        logger.info(f"Created new RabbitMQ Creds for {newUserQueue.username}")
        return newUserQueue.with_broker_url(settings.broker_url_template)

    @access.admin
    @autoDescribeRoute(Description("Ping"))
    def ping(self, params):
        settings = Settings()
        return get_client(settings).get_overview()
