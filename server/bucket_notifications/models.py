from dive_server.crud import PydanticAccessControlModel
from dive_utils.base_model import DiveModel


class GCSObjectFinalizeNotification(DiveModel):
    bucketId: str
    objectId: str
    eventType: str


class GCSPushNotificationMessage(DiveModel):
    attributes: GCSObjectFinalizeNotification
    data: str
    messageId: str
    publishTime: str


class GCSPushNotificationPayload(DiveModel):
    """
    https://cloud.google.com/pubsub/docs/push#receiving_messages
    https://cloud.google.com/storage/docs/pubsub-notifications
    https://cloud.google.com/storage/docs/object-change-notification#_Notification_Types
    """

    message: GCSPushNotificationMessage
    subscription: str


class GCSNotificationRecord(PydanticAccessControlModel):
    def initialize(self):
        return super().initialize("gcsnotification", GCSPushNotificationMessage)


class NotificationRouterRule(DiveModel):
    folderId: str
