from girder import events, plugin

from .cancel import revoke_canceled_private_job
from .views import RabbitUserQueue


class GirderPlugin(plugin.GirderPlugin):
    def load(self, info):
        info["apiRoot"].rabbit_user_queues = RabbitUserQueue()
        events.bind(
            'jobs.job.update.after', 'rabbitmq_user_queues_cancel', revoke_canceled_private_job
        )
