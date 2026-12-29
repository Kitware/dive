import json
from unittest.mock import patch

from dive_server.crud_rpc import convert_large_image
from dive_utils import constants

USER = {'_id': 'user-id', 'login': 'tester'}


def test_convert_large_image_notifies_user_of_new_job():
    # Only redis is faked: mocking Notification itself would accept calls it does not support.
    with (
        patch('dive_server.crud_rpc.Token'),
        patch('dive_server.crud_rpc.tasks') as tasks_module,
        patch('dive_server.crud_rpc._persist_async_job_metadata') as persist_job,
        patch('girder.notification._redis_client_sync') as redis_client,
    ):
        persist_job.return_value = {'_id': 'job-id'}
        convert_large_image(USER, {'_id': 'folder-id', 'name': 'large images'})

    tasks_module.convert_large_images.apply_async.assert_called_once()
    redis_client.return_value.publish.assert_called_once()
    channel, message = redis_client.return_value.publish.call_args.args
    assert channel == 'user_user-id'
    payload = json.loads(message)
    assert payload['type'] == 'job_status'
    assert payload['data'] == {'_id': 'job-id'}


def test_convert_large_image_skips_clones():
    folder = {'_id': 'folder-id', 'name': 'clone', constants.ForeignMediaIdMarker: 'source-id'}
    with (
        patch('dive_server.crud_rpc.tasks') as tasks_module,
        patch('girder.notification._redis_client_sync') as redis_client,
    ):
        convert_large_image(USER, folder)

    tasks_module.convert_large_images.apply_async.assert_not_called()
    redis_client.return_value.publish.assert_not_called()
