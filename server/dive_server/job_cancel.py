"""
Let users cancel a job in any active state.

Girder's worker plugin only accepts a cancel from INACTIVE, QUEUED or RUNNING. DIVE
jobs also download inputs, wait for the GPU, convert and upload under their own
statuses, and a cancel in one of those was refused without telling the worker.
"""

from girder import events
from girder.plugin import getPlugin
from girder_plugin_worker import event_handlers
from girder_plugin_worker.status import CustomJobStatus

EXTRA_CANCELABLE_STATUSES = [
    CustomJobStatus.FETCHING_INPUT,
    CustomJobStatus.CONVERTING_INPUT,
    CustomJobStatus.CONVERTING_OUTPUT,
    CustomJobStatus.PUSHING_OUTPUT,
]


def valid_transitions(event) -> None:
    """Answer as the worker plugin does, with more states that may move to CANCELING."""
    event_handlers.validTransitions(event)
    if event.info['status'] == CustomJobStatus.CANCELING and event.responses:
        event.addResponse([*event.responses[-1], *EXTRA_CANCELABLE_STATUSES])


def allow_cancel_in_every_active_state(info) -> None:
    # Load the plugin first so its handler exists to be replaced, whatever the load order
    getPlugin('worker').load(info)
    events.unbind('jobs.status.validTransitions', 'worker')
    events.bind('jobs.status.validTransitions', 'dive_server', valid_transitions)
