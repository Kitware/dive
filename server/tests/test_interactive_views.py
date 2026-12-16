from unittest.mock import patch

from girder.exceptions import RestException
import pytest

from dive_server import views_interactive
from dive_server.views_interactive import InteractiveClient, InteractiveResource

FOLDER = {'_id': 'dataset'}
USER = {'_id': 'user'}
FRAME = {'left_image_path': '/l.png', 'right_image_path': '/r.png'}


class FakeBroker:
    """One session whose process must be enabled before stereo commands work."""

    def __init__(self):
        self.boot = 'first'
        self.generation = 1
        self.enabled = False
        self.frame = None
        self.commands = []

    def restart(self, boot=None):
        self.boot = boot or self.boot
        self.generation = 1 if boot else self.generation + 1
        self.enabled = False
        self.frame = None

    def request(self, key, command, params, session=None):
        self.commands.append(command)
        response = {'success': True}
        if command == 'enable':
            self.enabled = True
        elif not self.enabled:
            response = {'success': False, 'error': 'Service not enabled. Call enable first.'}
        elif command == 'set_frame':
            self.frame = params['left_image_path']
        elif self.frame != params.get('left_image_path'):
            response = {'success': False, 'error': 'Disparity computation timed out'}
        response['_session'] = {'generation': self.generation, 'boot': self.boot}
        return response


@pytest.fixture
def broker():
    broker = FakeBroker()
    client = InteractiveClient()
    client.request = broker.request
    with (
        patch.object(views_interactive, 'client', client),
        patch.object(
            views_interactive.interactive_media, 'calibration_path', return_value='/cal.json'
        ),
    ):
        yield broker


def transfer():
    resource = InteractiveResource.__new__(InteractiveResource)
    return resource._stereo_request(
        FOLDER, USER, 'ncc', 'transfer_points', {**FRAME, 'points': [[1, 2]]}, frame=FRAME
    )


def test_a_transfer_sets_its_frame_first(broker):
    assert transfer()['success'] is True
    assert broker.commands == ['enable', 'set_frame', 'transfer_points']
    transfer()
    assert broker.commands[3:] == ['set_frame', 'transfer_points']


@pytest.mark.parametrize('boot', [None, 'second'])
def test_stereo_is_enabled_again_on_a_replaced_process(broker, boot):
    transfer()
    broker.restart(boot)
    del broker.commands[:]
    assert transfer()['success'] is True
    assert broker.commands == ['set_frame', 'enable', 'set_frame', 'transfer_points']
    del broker.commands[:]
    transfer()
    assert broker.commands == ['set_frame', 'transfer_points']


def test_a_failed_enable_is_reported(broker):
    broker.request = lambda *a, **k: {'success': False, 'error': 'no calibration'}
    views_interactive.client.request = broker.request
    with pytest.raises(RestException, match='no calibration'):
        transfer()


def test_missing_fields_are_a_bad_request():
    with pytest.raises(RestException) as err:
        views_interactive._required({}, 'datasetId')
    assert err.value.code == 400
    with pytest.raises(RestException) as err:
        views_interactive._frame({'frame': 'x'})
    assert err.value.code == 400
    assert views_interactive._frame({'frame': '4'}) == 4
