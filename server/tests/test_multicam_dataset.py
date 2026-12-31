from unittest.mock import patch

from girder.constants import AccessType
from girder.exceptions import RestException
import pytest

from dive_server import crud, crud_dataset
from dive_utils import constants
from dive_utils.models import DatasetSourceMedia, GirderMetadataStatic, MediaResource


def _multi_parent_folder():
    return {
        '_id': 'parent-id',
        'name': 'stereo-dataset',
        'created': '2020-01-01T00:00:00',
        'meta': {
            'annotate': True,
            'type': constants.MultiType,
            'fps': 5,
            'subType': 'stereo',
            'multiCam': {
                'defaultDisplay': 'left',
                'cameraOrder': ['left', 'right'],
                'cameras': {
                    'left': {'folderId': 'left-id', 'type': 'image-sequence'},
                    'right': {'folderId': 'right-id', 'type': 'image-sequence'},
                },
            },
        },
    }


def _child_folder(folder_id: str, name: str):
    return {
        '_id': folder_id,
        'name': name,
        'meta': {
            'annotate': True,
            'type': 'image-sequence',
            'fps': 5,
        },
    }


class TestSelectTrainingCameras:
    def test_all_cameras(self):
        assert crud.select_training_cameras(['left', 'right']) == ['left', 'right']
        assert crud.select_training_cameras(['eo', 'ir', 'uv'], 'all') == ['eo', 'ir', 'uv']

    def test_named_left_and_right(self):
        assert crud.select_training_cameras(['right', 'left'], 'left') == ['left']
        assert crud.select_training_cameras(['Cam_Left', 'Cam_Right'], 'right') == ['Cam_Right']

    def test_several_cameras_named_so(self):
        cameras = ['right_eo', 'left_eo', 'left_ir', 'right_ir', 'center']
        assert crud.select_training_cameras(cameras, 'left') == ['left_eo']
        assert crud.select_training_cameras(cameras, 'right') == ['right_ir']

    def test_not_inside_a_longer_word(self):
        assert crud.select_training_cameras(['bright', 'leftover'], 'right') == ['leftover']

    def test_camel_case_numbered_and_joined_names(self):
        cameras = ['center', 'leftCam', 'RightCamera']
        assert crud.select_training_cameras(cameras, 'left') == ['leftCam']
        assert crud.select_training_cameras(cameras[::-1], 'right') == ['RightCamera']
        cameras = ['center', 'left1', 'rightcam', 'aft']
        assert crud.select_training_cameras(cameras, 'left') == ['left1']
        assert crud.select_training_cameras(cameras, 'right') == ['rightcam']

    def test_never_the_camera_named_for_the_other_side(self):
        assert crud.select_training_cameras(['center', 'left'], 'right') == ['center']
        assert crud.select_training_cameras(['right', 'center'], 'left') == ['center']
        assert crud.select_training_cameras(['left'], 'right') == []

    def test_first_and_last_in_display_order(self):
        assert crud.select_training_cameras(['cam1', 'cam2'], 'left') == ['cam1']
        assert crud.select_training_cameras(['eo', 'ir', 'uv'], 'right') == ['uv']

    def test_no_cameras(self):
        assert crud.select_training_cameras([], 'left') == []


class TestTrainingCameraFolders:
    @patch('dive_server.crud.Folder')
    def test_legacy_rig_uses_viewer_display_order(self, folder_cls):
        parent = _multi_parent_folder()
        parent['meta']['multiCam'] = {
            'cameras': {'IR': {'folderId': 'ir'}, 'EO': {'folderId': 'eo'}}
        }
        crud.training_camera_folders({'login': 'tester'}, parent, 'left')
        assert folder_cls.return_value.load.call_args.args == ('eo',)

    @patch('dive_server.crud.Folder')
    def test_single_camera_dataset_trains_as_itself(self, folder_cls):
        folder = _child_folder('solo-id', 'solo')
        assert crud.training_camera_folders({'login': 'tester'}, folder, 'left') == [folder]
        folder_cls.return_value.load.assert_not_called()

    @patch('dive_server.crud.Folder')
    def test_stereo_dataset_trains_as_selected_cameras(self, folder_cls):
        user = {'login': 'tester'}
        children = {
            'left-id': _child_folder('left-id', 'left'),
            'right-id': _child_folder('right-id', 'right'),
        }
        folder_cls.return_value.load.side_effect = lambda folder_id, **kwargs: children[folder_id]
        parent = _multi_parent_folder()

        both = crud.training_camera_folders(user, parent, 'all')
        assert [f['_id'] for f in both] == ['left-id', 'right-id']
        right = crud.training_camera_folders(user, parent, 'right')
        assert [f['_id'] for f in right] == ['right-id']
        folder_cls.return_value.load.assert_called_with(
            'right-id', level=AccessType.READ, user=user
        )

    @patch('dive_server.crud.Folder')
    def test_inaccessible_camera_is_an_error(self, folder_cls):
        folder_cls.return_value.load.return_value = None
        with pytest.raises(RestException, match='Cannot access camera "left"'):
            crud.training_camera_folders({'login': 'tester'}, _multi_parent_folder(), 'left')

    def test_dataset_without_the_selected_camera_is_an_error(self):
        parent = _multi_parent_folder()
        del parent['meta']['multiCam']['cameras']['right']
        with pytest.raises(RestException, match='no right camera to train on'):
            crud.training_camera_folders({'login': 'tester'}, parent, 'right')
        parent['meta']['multiCam'] = {}
        with pytest.raises(RestException, match='no cameras to train on'):
            crud.training_camera_folders({'login': 'tester'}, parent)


class TestRunTrainingMultiCam:
    def _run(self, folders, folder_ids, **body):
        from dive_server import crud_rpc

        captured = {}

        def apply_async(**kwargs):
            captured.update(kwargs['kwargs']['params'])
            return object()

        def load(folder_id, **kwargs):
            return folders.get(folder_id)

        with (
            patch('dive_server.crud_rpc.Folder') as rpc_folder,
            patch('dive_server.crud.Folder') as crud_folder,
            patch('dive_server.crud_rpc.crud.getCloneRoot'),
            patch('dive_server.crud_rpc.crud_annotation.RevisionLogItem') as revisions,
            patch('dive_server.crud_rpc.training_output_folder', return_value={'_id': 'results'}),
            patch('dive_server.crud_rpc.tasks.train_pipeline.apply_async', side_effect=apply_async),
            patch('dive_server.crud_rpc._persist_async_job_metadata'),
            patch('dive_server.crud_rpc.resolve_training_config', side_effect=lambda name: name),
            patch('dive_server.worker_capabilities.Setting') as setting,
        ):
            setting.return_value.get.return_value = None
            rpc_folder.return_value.load.side_effect = load
            rpc_folder.return_value.findOne.return_value = None
            crud_folder.return_value.load.side_effect = load
            revisions.return_value.latest.return_value = 3
            crud_rpc.run_training(
                {'_id': 'user', 'login': 'tester'},
                {'_id': 'token'},
                crud_rpc.RunTrainingArgs(folderIds=folder_ids, **body),
                'model',
                'train.conf',
                False,
            )
        return captured

    def _folders(self, parent_split=None):
        parent = _multi_parent_folder()
        if parent_split:
            parent['meta']['trainingSplit'] = parent_split
        left = _child_folder('left-id', 'left')
        right = _child_folder('right-id', 'right')
        left['parentId'] = right['parentId'] = 'parent-id'
        solo = _child_folder('solo-id', 'solo')
        return {'parent-id': parent, 'left-id': left, 'right-id': right, 'solo-id': solo}

    def test_single_camera_dataset_unchanged(self):
        params = self._run(self._folders(), ['solo-id'])
        assert params['dataset_input_list'] == [('solo-id', 3)]
        assert params['dataset_splits'] == {}

    def test_stereo_dataset_trains_on_every_camera_by_default(self):
        params = self._run(self._folders(), ['solo-id', 'parent-id'])
        assert params['dataset_input_list'] == [('solo-id', 3), ('left-id', 3), ('right-id', 3)]

    def test_stereo_dataset_left_camera_only(self):
        params = self._run(self._folders(), ['parent-id'], trainingCameras='left')
        assert params['dataset_input_list'] == [('left-id', 3)]

    def test_cameras_take_the_dataset_split(self):
        params = self._run(self._folders('validation'), ['solo-id', 'parent-id'])
        assert params['dataset_splits'] == {'left-id': 'validation', 'right-id': 'validation'}

    def test_camera_folder_picked_directly(self):
        params = self._run(self._folders('test'), ['solo-id', 'right-id'])
        assert params['dataset_input_list'] == [('solo-id', 3), ('right-id', 3)]
        assert params['dataset_splits'] == {'right-id': 'test'}

    def test_rejects_unknown_camera_selection(self):
        import pydantic

        with pytest.raises(pydantic.ValidationError):
            self._run(self._folders(), ['parent-id'], trainingCameras='center')


class TestVerifyDatasetMulti:
    def test_accepts_valid_multi_dataset(self):
        crud.verify_dataset(_multi_parent_folder())

    def test_rejects_multi_without_fps(self):
        folder = _multi_parent_folder()
        folder['meta'].pop('fps')
        with pytest.raises(ValueError, match='missing numerical fps'):
            crud.verify_dataset(folder)

    def test_rejects_multi_without_multicam_config(self):
        folder = _multi_parent_folder()
        folder['meta'].pop('multiCam')
        with pytest.raises(ValueError, match='multiCam.defaultDisplay'):
            crud.verify_dataset(folder)


@patch('dive_server.crud_dataset.get_media')
@patch('dive_server.crud_dataset.Folder')
@patch('dive_server.crud_dataset.crud.verify_dataset')
def test_get_dataset_includes_multicam_media(_verify, folder_cls, get_media_mock):
    parent = _multi_parent_folder()
    user = {'login': 'tester'}

    def load_folder(folder_id, level=None, user=None):
        if folder_id == 'left-id':
            return _child_folder('left-id', 'left')
        if folder_id == 'right-id':
            return _child_folder('right-id', 'right')
        return None

    folder_cls.return_value.load.side_effect = load_folder

    left_image = MediaResource(
        id='img-left',
        url='/api/v1/.../left.png',
        filename='left_20230615_143022.png',
    )
    right_image = MediaResource(id='img-right', url='/api/v1/.../right.png', filename='right.png')

    def media_for_child(child_folder, child_user):
        if child_folder['_id'] == 'left-id':
            return DatasetSourceMedia(imageData=[left_image], video=None, sourceVideo=None)
        return DatasetSourceMedia(imageData=[right_image], video=None, sourceVideo=None)

    get_media_mock.side_effect = media_for_child

    result = crud_dataset.get_dataset(parent, user)

    assert isinstance(result, GirderMetadataStatic)
    assert result.type == constants.MultiType
    assert result.subType == 'stereo'
    assert result.multiCamMedia is not None
    assert result.multiCamMedia.defaultDisplay == 'left'
    assert result.multiCamMedia.cameraOrder == ['left', 'right']
    assert set(result.multiCamMedia.cameras.keys()) == {'left', 'right'}
    assert result.multiCamMedia.cameras['left'].imageData[0].filename == 'left_20230615_143022.png'
    assert 'multiCam' not in result.model_dump()


@patch('dive_server.crud_dataset.crud.verify_dataset')
def test_get_dataset_includes_metadata_file_markers(_verify):
    """Folder meta metadataFileItemId / OriginalName must survive get_dataset."""
    folder = {
        '_id': 'ds-id',
        'name': 'survey',
        'created': '2020-01-01T00:00:00',
        'meta': {
            'annotate': True,
            'type': constants.ImageSequenceType,
            'fps': 5,
            constants.MetadataFileItemIdMarker: 'md-item-id',
            constants.MetadataFileOriginalNameMarker: 'flight_log.csv',
        },
    }

    result = crud_dataset.get_dataset(folder, {'login': 'tester'})

    assert isinstance(result, GirderMetadataStatic)
    assert result.metadataFileItemId == 'md-item-id'
    assert result.metadataFileOriginalName == 'flight_log.csv'
    as_dict = result.model_dump(exclude_none=True)
    assert as_dict['metadataFileItemId'] == 'md-item-id'
    assert as_dict['metadataFileOriginalName'] == 'flight_log.csv'


@patch('dive_server.crud_dataset.crud.verify_dataset')
def test_get_media_multi_parent_returns_empty(_verify):
    parent = _multi_parent_folder()
    user = {'login': 'tester'}

    result = crud_dataset.get_media(parent, user)

    assert result.imageData == []
    assert result.video is None
    assert result.sourceVideo is None


@patch('dive_server.crud_dataset.get_media')
@patch('dive_server.crud_dataset.Folder')
def test_get_multi_cam_media_missing_child_raises(folder_cls, get_media_mock):
    folder_cls.return_value.load.return_value = None
    parent = _multi_parent_folder()
    user = {'login': 'tester'}

    with pytest.raises(RestException, match='not found'):
        crud_dataset.get_multi_cam_media(parent, user)

    get_media_mock.assert_not_called()
