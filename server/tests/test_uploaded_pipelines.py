"""Users run what training produced; uploads only run for the group an administrator chose."""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from girder.exceptions import RestException
from girder_jobs.models.job import JobStatus
from girder_plugin_worker.status import CustomJobStatus
import pytest

from dive_server import crud_rpc, trained_pipelines
from dive_tasks import run_training, utils
from dive_utils import constants
from dive_utils.trained_files import ChangedFileError, describe_files
from dive_utils.types import TrainingModelTuneArgs

USER = {'_id': 'user', 'login': 'user', 'groups': ['other']}
MEMBER = {'_id': 'member', 'login': 'member', 'groups': ['uploaders']}
SITE_ADMIN = {'_id': 'admin', 'login': 'admin', 'admin': True, 'groups': []}
SHA = 'a' * 128
PIPE = {'path': 'detector.pipe', 'size': 4, 'sha512': SHA}


@pytest.fixture(autouse=True)
def group():
    with patch('dive_server.trained_pipelines.Setting') as setting:
        setting.return_value.get.return_value = {'groupId': 'uploaders'}
        yield setting.return_value.get


@pytest.fixture
def items():
    """One detector.pipe item, as Girder stores it."""
    item = {'_id': 'item', 'name': 'detector.pipe', 'size': 4}
    file = {'name': 'detector.pipe', 'size': 4, 'sha512': SHA}
    with patch('dive_server.trained_pipelines.Item') as model:
        model.return_value.findOne.return_value = item
        model.return_value.childFiles.return_value = [file]
        yield SimpleNamespace(item=item, file=file, model=model.return_value)


def _folder(files=None, **extra):
    folder = {'_id': 'folder', 'name': 'Fish', 'parentId': 'results', 'creatorId': 'user', **extra}
    return folder if files is None else {**folder, constants.TrainedFilesField: files}


def test_only_group_members_can_run_uploads(group):
    assert trained_pipelines.can_run_uploads(MEMBER)
    assert not trained_pipelines.can_run_uploads(USER)
    assert not trained_pipelines.can_run_uploads(SITE_ADMIN)
    assert not trained_pipelines.can_run_uploads(None)
    for unset in (None, {'groupId': None}):
        group.return_value = unset
        assert not trained_pipelines.can_run_uploads(MEMBER)


def test_trained_pipeline_runs_with_its_file_list(items):
    folder = _folder([PIPE])
    assert trained_pipelines.files_to_enforce(USER, folder, 'detector.pipe') == [PIPE]
    del items.file['sha512']  # S3 assetstores keep no hash; the worker still checks
    assert trained_pipelines.files_to_enforce(USER, folder, 'detector.pipe') == [PIPE]


def test_uploaded_pipeline_is_refused_except_for_the_group(items):
    for files in (None, []):
        with pytest.raises(RestException) as refused:
            trained_pipelines.files_to_enforce(USER, _folder(files), 'detector.pipe')
        assert refused.value.code == 403
        with pytest.raises(RestException):
            trained_pipelines.files_to_enforce(SITE_ADMIN, _folder(files))
        assert trained_pipelines.files_to_enforce(MEMBER, _folder(files), 'detector.pipe') is None


@pytest.mark.parametrize('change', [{'size': 5}, {'sha512': 'b' * 128}, {'name': 'added.pipe'}])
def test_file_changed_or_added_after_training_is_refused(items, change):
    items.item.update({key: value for key, value in change.items() if key != 'sha512'})
    items.file.update(change)
    with pytest.raises(RestException, match='uploaded or changed'):
        trained_pipelines.files_to_enforce(USER, _folder([PIPE]), items.item['name'])


class TestRecordTrainingOutput:
    def _job(self, **extra):
        key, key_hash = trained_pipelines.new_output_key()
        job = {
            'status': CustomJobStatus.PUSHING_OUTPUT,
            constants.JOBCONST_OUTPUT_KEY_HASH: key_hash,
            constants.JOBCONST_PARAMS: {'results_folder_id': 'results', 'pipeline_name': 'Fish'},
            **extra,
        }
        return job, key

    def _record(self, job, key, folder=None):
        with patch('dive_server.trained_pipelines.Folder') as folders:
            folders.return_value.load.return_value = folder or _folder()
            trained_pipelines.record_training_output(
                job, trained_pipelines.TrainingOutputArgs(key=key, folderId='folder', files=[PIPE])
            )
            return folders.return_value.update

    def test_job_records_its_folder(self):
        update = self._record(*self._job())
        update.assert_called_once_with(
            {'_id': 'folder'}, {'$set': {constants.TrainedFilesField: [PIPE]}}
        )

    def test_key_is_required_and_not_readable_from_the_job(self):
        job, key = self._job()
        assert key not in str(job)
        with pytest.raises(RestException) as refused:
            self._record(job, job[constants.JOBCONST_OUTPUT_KEY_HASH])
        assert refused.value.code == 403
        del job[constants.JOBCONST_OUTPUT_KEY_HASH]
        with pytest.raises(RestException):
            self._record(job, key)

    def test_finished_job_cannot_record(self):
        with pytest.raises(RestException, match='already finished'):
            self._record(*self._job(status=JobStatus.SUCCESS))

    def test_other_folders_are_refused(self):
        for folder in (_folder(name='Upload'), _folder(parentId='elsewhere')):
            with pytest.raises(RestException, match='not the output'):
                self._record(*self._job(), folder=folder)


class TestEarlierTraining:
    PUSHED = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)

    @pytest.fixture(autouse=True)
    def first_run(self, group):
        group.return_value = (self.PUSHED + timedelta(days=1)).isoformat()
        return group

    def _run(self, job, *files):
        """Record a folder holding one item per (name, minutes after the upload began)."""
        stored = {
            name: {
                'name': name,
                'size': 4,
                'sha512': SHA,
                'created': self.PUSHED + timedelta(minutes=minutes),
            }
            for name, minutes in files
        }
        with (
            patch('dive_server.trained_pipelines.Folder') as folders,
            patch('dive_server.trained_pipelines.Item') as item_model,
            patch('dive_server.trained_pipelines.Job') as jobs,
        ):
            folder = _folder(created=self.PUSHED + timedelta(seconds=1))
            folders.return_value.find.side_effect = [[folder], []]
            folders.return_value.childItems.return_value = [{'name': name} for name in stored]
            item_model.return_value.childFiles.side_effect = lambda item: [stored[item['name']]]
            jobs.return_value.find.return_value = [job] if job else []
            counts = trained_pipelines.record_earlier_training()
            recorded = folders.return_value.update.call_args.args[1]['$set']
        return counts, [entry['path'] for entry in recorded[constants.TrainedFilesField]]

    def _job(self, parent='results'):
        return {
            constants.JOBCONST_PARAMS: {'results_folder_id': parent, 'pipeline_name': 'Fish'},
            'timestamps': [
                {'status': CustomJobStatus.PUSHING_OUTPUT, 'time': self.PUSHED},
                {'status': JobStatus.SUCCESS, 'time': self.PUSHED + timedelta(minutes=5)},
            ],
        }

    def test_only_files_stored_by_the_job_count(self):
        files = [('detector.pipe', 1), ('swapped.pth', 60)]
        assert self._run(self._job(), *files) == ((1, 0, 0), ['detector.pipe'])

    def test_folder_without_its_job_stays_an_upload(self):
        assert self._run(None, ('detector.pipe', 1)) == ((0, 1, 0), [])
        assert self._run(self._job(parent='elsewhere'), ('detector.pipe', 1)) == ((0, 1, 0), [])

    def test_job_that_finished_after_the_first_run_does_not_count(self, first_run):
        # Its owner could have set the status to match an upload
        first_run.return_value = (self.PUSHED + timedelta(minutes=4)).isoformat()
        assert self._run(self._job(), ('detector.pipe', 1)) == ((0, 1, 0), [])

    def test_first_run_is_remembered(self, first_run):
        first_run.return_value = None
        assert self._run(self._job(), ('detector.pipe', 1)) == ((1, 0, 0), ['detector.pipe'])
        key, stored = trained_pipelines.Setting.return_value.set.call_args.args
        assert key == constants.TRAINED_FILES_START_CONFIG
        assert datetime.fromisoformat(stored).tzinfo is not None

    def test_unreadable_pipeline_does_not_stop_the_others(self):
        broken, good = _folder(name='Broken'), {**_folder(name='Good'), '_id': 'good'}

        def files_stored(folder, *window):
            if folder is broken:
                raise OSError('missing from the assetstore')
            return [PIPE]

        with (
            patch('dive_server.trained_pipelines.Folder') as folders,
            patch('dive_server.trained_pipelines._upload_window', return_value=(1, 2)),
            patch('dive_server.trained_pipelines._files_stored_during', side_effect=files_stored),
        ):
            folders.return_value.find.return_value = [broken, good]
            assert trained_pipelines.record_earlier_training() == (1, 0, 1)
        # The broken one keeps no list, so that the next start tries it again
        folders.return_value.update.assert_called_once_with(
            {'_id': 'good'}, {'$set': {constants.TrainedFilesField: [PIPE]}}
        )


class TestWorker:
    def _download(self, tmp_path, contents, files):
        gc = MagicMock()

        def download(folder_id, dest):
            for name, content in contents.items():
                path = tmp_path / 'job' / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(content)

        gc.downloadFolderRecursive.side_effect = download
        utils.download_trained_pipeline(gc, 'folder', tmp_path / 'job', files)
        return {entry['path'] for entry in describe_files(tmp_path / 'job')}

    def _trained(self, tmp_path):
        root = tmp_path / 'trained'
        (root / 'models').mkdir(parents=True)
        (root / 'detector.pipe').write_bytes(b'pipe')
        (root / 'models' / 'fish.pth').write_bytes(b'weights')
        return describe_files(root)

    def test_added_files_are_left_out(self, tmp_path):
        contents = {'detector.pipe': b'pipe', 'models/fish.pth': b'weights', 'evil.py': b'evil'}
        kept = self._download(tmp_path, contents, self._trained(tmp_path))
        assert kept == {'detector.pipe', 'models/fish.pth'}

    def test_file_swapped_while_queued_stops_the_job(self, tmp_path):
        contents = {'detector.pipe': b'pipe', 'models/fish.pth': b'evil'}
        with pytest.raises(ChangedFileError, match='models/fish.pth'):
            self._download(tmp_path, contents, self._trained(tmp_path))

    def test_group_members_get_every_file(self, tmp_path):
        assert self._download(tmp_path, {'custom.pipe': b'x'}, None) == {'custom.pipe'}

    def test_training_sends_its_key_and_files(self, tmp_path):
        (tmp_path / 'detector.pipe').write_bytes(b'pipe')
        manager = SimpleNamespace(url='http://girder/api/v1/job/abc', headers={'Girder-Token': 't'})
        gc = SimpleNamespace(transformFilename=lambda name: name)
        request = SimpleNamespace(**{constants.OUTPUT_KEY_HEADER: 'key'})
        with patch('dive_tasks.run_training.requests.Session.post') as post:
            run_training.record_training_output(request, manager, gc, 'folder', tmp_path)
            assert post.call_args.args == ('http://girder/api/v1/dive_rpc/train/abc/output',)
            assert post.call_args.kwargs['json'] == {
                'key': 'key',
                'folderId': 'folder',
                'files': describe_files(tmp_path),
            }
            post.reset_mock()
            run_training.record_training_output(SimpleNamespace(), manager, gc, 'f', tmp_path)
            post.assert_not_called()


class TestLaunch:
    STATIC = {
        'name': 'fish',
        'type': 'detector',
        'pipe': 'detector_fish.pipe',
        'folderId': None,
        'metadata': {'diveParams': [{'key': 'detector:threshold'}]},
    }

    def _trained(self, runnable):
        return {
            'name': 'Fish',
            'type': 'trained',
            'pipe': 'detector.pipe',
            'folderId': 'folder',
            'requiresInput': False,
            'runnable': runnable,
        }

    def _verify(self, listed, requested):
        listing = {listed['type']: {'pipes': [listed]}}
        with patch('dive_server.crud_rpc.load_pipelines', return_value=listing):
            return crud_rpc.verify_pipe(USER, requested)

    def test_request_cannot_supply_pipeline_metadata(self):
        forged = {**self.STATIC, 'metadata': {'metadataFileKey': 'detector:weights'}}
        assert self._verify(self.STATIC, forged) == self.STATIC
        assert self._verify(self._trained(True), self._trained(True))['metadata'] is None

    def test_upload_cannot_be_started(self):
        with pytest.raises(RestException) as refused:
            self._verify(self._trained(False), self._trained(True))
        assert refused.value.code == 403

    def test_only_offered_settings_can_be_overridden(self):
        verify = crud_rpc.verify_kwiver_params
        verify(USER, self.STATIC, None)
        verify(USER, self.STATIC, {'detector:threshold': '0.5'})
        verify(MEMBER, self.STATIC, {'detector:weights': '../input/x'})
        with pytest.raises(RestException, match='detector:weights'):
            verify(USER, self.STATIC, {'detector:weights': '../input/x'})
        register = {'pipe': 'utility_align_cameras.pipe', 'metadata': None}
        verify(USER, register, {'register:max_frames': '5'})

    def test_training_only_uses_installed_configs_and_models(self):
        installed = {
            'training': {'configs': [{'name': 'train.conf'}, 'bare.conf']},
            'models': {'seed': {'name': 'seed', 'type': '.pth', 'path': '/viame/seed.pth'}},
        }
        with patch('dive_server.crud_rpc.Setting') as setting:
            setting.return_value.get.return_value = installed
            assert crud_rpc.resolve_training_config('train.conf') == 'train.conf'
            assert crud_rpc.resolve_training_config('bare.conf') == 'bare.conf'
            with pytest.raises(RestException, match='No such training configuration'):
                crud_rpc.resolve_training_config('/tmp/evil.conf')
            seed = TrainingModelTuneArgs(name='seed', type='.pth', path='/viame/seed.pth')
            assert crud_rpc.resolve_fine_tune_model(USER, seed)[0]['path'] == '/viame/seed.pth'
            for path in ('/tmp/evil.pth', None):
                evil = TrainingModelTuneArgs(name='seed', type='.pth', path=path)
                with pytest.raises(RestException, match='No such model'):
                    crud_rpc.resolve_fine_tune_model(USER, evil)

    def test_fine_tuning_uses_the_listed_file(self, items):
        items.item['name'] = items.file['name'] = 'fish.pth'
        entry = {**PIPE, 'path': 'fish.pth'}
        model = TrainingModelTuneArgs(name='Fish - fish.pth', type='.pth', folderId='folder')
        with patch('dive_server.trained_pipelines.Folder') as folders:
            folders.return_value.load.return_value = _folder([entry])
            resolved, files = crud_rpc.resolve_fine_tune_model(USER, model)
            assert resolved['name'] == 'fish.pth'
            assert files == [entry]
            folders.return_value.load.return_value = _folder()
            with pytest.raises(RestException, match='uploaded or changed'):
                crud_rpc.resolve_fine_tune_model(USER, model)
