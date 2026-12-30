"""Pipeline run time: stored with each annotation revision, written to exported CSVs."""

from unittest.mock import MagicMock, patch

from bson import ObjectId
import pytest

from dive_server import crud_annotation
from dive_server.crud_rpc import process_items
from dive_tasks.run_pipeline import run_pipeline
from dive_utils import constants

DATASET_ID = ObjectId()
FOLDER = {'_id': DATASET_ID, 'name': 'ds', 'meta': {'type': constants.VideoType, 'fps': 5}}
USER = {'_id': ObjectId(), 'login': 'alice'}


def _save(exec_time, overwrite, inherited):
    """Save one deletion and return the revision log entry it writes."""
    with (
        patch('dive_server.crud_annotation.TrackItem') as tracks,
        patch('dive_server.crud_annotation.GroupItem') as groups,
        patch('dive_server.crud_annotation.RevisionLogItem') as log,
    ):
        log.return_value.latest.return_value = 3
        log.return_value.exec_time.return_value = inherited
        for model in (tracks, groups):
            bulk_write = model.return_value.collection.bulk_write
            bulk_write.return_value.bulk_api_result = {'nModified': 1}
        crud_annotation.save_annotations(
            FOLDER, USER, delete_tracks=[1], overwrite=overwrite, exec_time=exec_time
        )
        return log.return_value.create.call_args.args[0]


@pytest.mark.parametrize(
    'exec_time,overwrite,expected',
    [
        (7.5, True, 7.5),  # a pipeline run replaces the annotations
        (None, True, None),  # an import with no run time clears the old one
        (None, False, 42.0),  # a manual edit keeps it
        (7.5, False, 7.5),  # a clone brings its source's
    ],
)
def test_save_annotations_records_exec_time(exec_time, overwrite, expected):
    assert _save(exec_time, overwrite, inherited=42.0).execTime == expected


@pytest.mark.parametrize('annotation_set', [None, '', 'gt'])
def test_exec_time_reads_the_revision_of_its_own_set(annotation_set):
    log = crud_annotation.RevisionLogItem.__new__(crud_annotation.RevisionLogItem)
    with patch.object(log, 'findOne', return_value={'execTime': 9.0}) as find_one:
        assert log.exec_time(FOLDER, revision=4, set=annotation_set) == 9.0
    query = find_one.call_args.args[0]
    assert query['revision'] == {'$lte': 4}
    assert query['set'] == (annotation_set or {'$in': [None, '']})


@pytest.mark.parametrize('entry', [None, {'revision': 1}])
def test_exec_time_unknown_for_empty_or_older_revisions(entry):
    log = crud_annotation.RevisionLogItem.__new__(crud_annotation.RevisionLogItem)
    with patch.object(log, 'findOne', return_value=entry):
        assert log.exec_time(FOLDER) is None


@pytest.mark.parametrize(
    'item_meta,header,additive,expected',
    [
        # The job's own timing wins over the one VIAME wrote for the tracker alone.
        ({'pipeline': {'name': 'p'}, 'exec_time': 12.5}, 'exec_time: 3', False, 12.5),
        ({}, 'exec_time: 3', False, 3.0),
        ({}, 'fps: 5', False, None),
        ({}, 'fps: 5', True, 42.0),
    ],
)
def test_import_passes_exec_time_to_the_revision(item_meta, header, additive, expected):
    item = {'_id': 'item-id', 'name': 'out.csv', 'meta': item_meta}
    file = {'_id': 'file-id', 'name': 'out.csv', 'exts': ['csv']}
    csv_text = f'# metadata, {header}\n0,,0,10,10,50,50,1.0,-1,fish,0.9\n'
    rpc = 'dive_server.crud_rpc'
    with (
        patch(f'{rpc}.Folder') as folders,
        patch(f'{rpc}.Item') as items,
        patch(f'{rpc}.File') as files,
        patch(f'{rpc}.crud.get_or_create_auxiliary_folder'),
        patch(f'{rpc}.crud_dataset.resolve_metadata_attachment_item_id', return_value=None),
        patch(f'{rpc}.crud_dataset.update_metadata'),
        patch(f'{rpc}.crud_annotation.add_annotations', return_value={}),
        patch(f'{rpc}.crud_annotation.RevisionLogItem') as log,
        patch(f'{rpc}.crud_annotation.save_annotations') as save,
    ):
        folders.return_value.childItems.return_value = [item]
        items.return_value.childFiles.side_effect = lambda _item: iter([file])
        files.return_value.download.return_value = lambda: [csv_text.encode()]
        log.return_value.exec_time.return_value = 42.0
        process_items(FOLDER, USER, additive=additive)
    assert save.call_args.kwargs['exec_time'] == expected


def test_pipeline_job_tags_its_output_with_the_run_time(tmp_path):
    """A detector CSV carries no exec_time of its own, so the job must time the run."""
    pipe = tmp_path / 'detector.pipe'
    pipe.write_text('')
    video = tmp_path / 'video.mp4'
    video.write_text('')

    def fake_viame(_task, _context, _manager, popen_kwargs, **_kwargs):
        (popen_kwargs['cwd'] / 'detector_output.csv').write_text('0,,0,1,1,2,2,1,-1,fish,1\n')

    task = MagicMock()
    gc = task.girder_client
    gc.getFolder.return_value = FOLDER
    gc.uploadFileToFolder.return_value = {'itemId': 'item-id'}
    params = {
        'pipeline': {'name': 'detector', 'type': 'detector', 'pipe': 'detector.pipe'},
        'input_folder': 'ds',
        'input_type': constants.VideoType,
        'output_folder': 'ds',
        'input_revision': None,
    }
    job = 'dive_tasks.run_pipeline'
    with (
        patch(f'{job}.Config') as config,
        patch(f'{job}.patch_manager'),
        patch(f'{job}.gpu_memory_slot'),
        patch(f'{job}.utils.check_canceled', return_value=False),
        patch(f'{job}.utils.authenticate_urllib'),
        patch(
            f'{job}.utils.download_source_media', return_value=([str(video)], constants.VideoType)
        ),
        patch(f'{job}.utils.download_cancel_check'),
        patch(f'{job}.utils.stream_subprocess', side_effect=fake_viame),
        patch(f'{job}.time.monotonic', side_effect=[100.0, 112.3456]),
    ):
        config.return_value.kwiver_log_level = 'warn'
        config.return_value.get_extracted_pipeline_path.return_value = tmp_path
        run_pipeline.run.__func__(task, params)
    gc.addMetadataToItem.assert_called_once_with(
        'item-id', {'pipeline': params['pipeline'], 'exec_time': 12.346}
    )
