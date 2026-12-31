import os

from dive_tasks.message_format import ACCEPT_CONTENT

broker_url = os.environ.get('GIRDER_WORKER_BROKER', None)

if broker_url is None:
    raise RuntimeError('GIRDER_WORKER_BROKER must be set')

worker_send_task_events = False

# DIVE and Girder send only these. dive_tasks.message_format limits what they can hold.
accept_content = ACCEPT_CONTENT

# https://docs.celeryproject.org/en/stable/userguide/configuration.html#std-setting-worker_prefetch_multiplier
worker_prefetch_multiplier = 1
# https://docs.celeryproject.org/en/v4.4.6/userguide/configuration.html#broker-connection-timeout
broker_connection_timeout = 6
# Remote control is necessary to handle cancellation
worker_enable_remote_control = True

result_backend = None
task_ignore_result = True

# https://docs.celeryproject.org/en/stable/userguide/configuration.html#std-setting-task_reject_on_worker_lost
# Run tasks at least once, rescheduling them if the worker crashes.
# Late acks require RabbitMQ's consumer_timeout to be off (see docker-compose.yml).
task_reject_on_worker_lost = True
task_acks_late = True
