from contextlib import suppress
from pathlib import Path
import shlex
import tempfile
from typing import Dict, List, Optional, Tuple

from girder_client import GirderClient
from girder_worker.app import app
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from dive_tasks import utils
from dive_tasks.gpu_slots import LEASE_LOST_MESSAGE, gpu_memory_slot
from dive_tasks.manager import REQUEST_TIMEOUT_SECONDS, TRANSIENT_HTTP_STATUS, patch_manager
from dive_tasks.viame_config import Config
from dive_utils import constants
from dive_utils.trained_files import describe_files
from dive_utils.types import ExportTrainedPipelineJob, TrainingJob


class TrainingStopRelay:
    """
    Connects a training job to the stop file that VIAME trainers watch.

    Tells the server once the trainer reports that it honours the file, and
    writes the file when the server has a stop request for the job.
    """

    def __init__(self, train_dir: Path, manager: JobManager):
        # The job URL is <api root>/job/<job id>
        api_url, _, job_id = str(manager.url).rstrip('/').rpartition('/job/')
        self.url = f'{api_url}/dive_rpc/train/{job_id}/stop_supported'
        # The job's own token: the server refuses this call from users
        self.headers = dict(manager.headers or {})
        self.stop_file = train_dir / constants.TrainingStopFileName
        self.supported_file = train_dir / constants.TrainingStopSupportedFileName

    def poll(self) -> Optional[str]:
        """Relay both ways, and return a message for the job log once a stop is relayed."""
        if not self.supported_file.exists() or self.stop_file.exists():
            return None
        # A hung server must not hold up the monitor thread for long: it also
        # watches for cancels and a lost GPU lease.
        response = requests.put(self.url, headers=self.headers, timeout=30)
        response.raise_for_status()
        if not response.json().get('stopRequested'):
            return None
        self.stop_file.touch()
        return (
            "Stop requested: training will end after its current step "
            "and keep the best model so far.\n"
        )


def record_training_output(
    request, manager: JobManager, gc: GirderClient, folder_id: str, results_path: Path
):
    """
    Tell the server which files this job is about to upload, so that users may run them.

    By content and before the upload, so nothing can be swapped in between.
    """
    key = getattr(request, constants.OUTPUT_KEY_HEADER, None)
    if not key:
        # Queued by a server from before output keys, which records the files when it restarts
        return
    # The job URL is <api root>/job/<job id>
    api_url, _, job_id = str(manager.url).rstrip('/').rpartition('/job/')
    session = requests.Session()
    retry = Retry(
        total=6,
        backoff_factor=2,
        status_forcelist=sorted(TRANSIENT_HTTP_STATUS),
        allowed_methods=None,
        raise_on_status=False,
    )
    session.mount('http://', HTTPAdapter(max_retries=retry))
    session.mount('https://', HTTPAdapter(max_retries=retry))
    with session:
        response = session.post(
            f'{api_url}/dive_rpc/train/{job_id}/output',
            headers=dict(manager.headers or {}),
            json={
                'key': key,
                'folderId': str(folder_id),
                'files': describe_files(results_path, gc.transformFilename),
            },
            timeout=REQUEST_TIMEOUT_SECONDS,
        )
    response.raise_for_status()


@app.task(bind=True, acks_late=True, ignore_results=True)
def export_trained_pipeline(self: Task, params: ExportTrainedPipelineJob):
    conf = Config()
    conf.require_viame_install()
    context: dict = {}
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    gc: GirderClient = self.girder_client
    utils.authenticate_urllib(gc)
    manager.updateStatus(JobStatus.FETCHING_INPUT)

    # Extract params
    input_folder_id = params["input_folder"]
    output_folder_id = params["output_folder"]
    output_name = params["output_name"]

    with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
        _working_directory_path = Path(_working_directory)
        trained_pipeline_path = utils.make_directory(_working_directory_path / 'trained_pipeline')
        output_path = utils.make_directory(_working_directory_path / 'output')
        onnx_path = output_path / output_name
        convert_to_onnx_pipeline_path = conf.viame_pipeline_path / "convert_model_to_onnx.pipe"

        utils.download_trained_pipeline(
            gc, input_folder_id, trained_pipeline_path, params.get('trained_files')
        )
        extensions = ['*.weights', '*.ckpt', '*.pth']
        model_file = None

        for ext in extensions:
            found_files = list(trained_pipeline_path.glob(ext))
            if found_files:
                model_file = found_files[0]
                break

        if not model_file:
            raise FileNotFoundError(f"No weights path ({extensions}) found.")

        # Convert pipeline to ONNX
        command = [
            f". {shlex.quote(str(conf.viame_setup_script))} &&",
            f"KWIVER_DEFAULT_LOG_LEVEL={shlex.quote(conf.kwiver_log_level)}",
            f"viame run {shlex.quote(str(convert_to_onnx_pipeline_path))}",
            f"-s onnx_convert:model_path={shlex.quote(str(model_file))}",
            f"-s onnx_convert:onnx_model_prefix={shlex.quote(str(onnx_path))}",
        ]

        popen_kwargs = {
            'args': " ".join(command),
            'shell': True,
            'executable': '/bin/bash',
            'cwd': output_path,
            'env': conf.gpu_process_env,
        }
        with gpu_memory_slot(
            {},
            reserve_all=True,
            check_canceled=utils.gpu_slot_cancel_check(manager),
            log=manager.write,
        ) as lease_lost:
            manager.updateStatus(JobStatus.RUNNING)
            utils.stream_subprocess(
                self,
                context,
                manager,
                popen_kwargs,
                abort_event=lease_lost,
                abort_message=LEASE_LOST_MESSAGE,
            )

        manager.updateStatus(JobStatus.PUSHING_OUTPUT)
        gc.uploadFileToFolder(output_folder_id, onnx_path)


def write_training_lists(
    input_path: Path, prefix: str, entries: List[Tuple[Path, Path]]
) -> Tuple[Path, Path]:
    """Write matching data and truth lists, one absolute path per line."""
    data_list_path = input_path / f"{prefix}_folder_list.txt"
    truth_list_path = input_path / f"{prefix}_truth_list.txt"
    with open(data_list_path, "w+") as data_list, open(truth_list_path, "w+") as truth_list:
        for folder_path, groundtruth_path in entries:
            data_list.write(f"{folder_path}\n")
            truth_list.write(f"{groundtruth_path}\n")
    return data_list_path, truth_list_path


@app.task(bind=True, acks_late=True, ignore_result=True)
def train_pipeline(self: Task, params: TrainingJob):
    """Train a pipeline by making a call to viame train"""
    conf = Config()
    conf.require_viame_install()
    context: dict = {}
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    gc: GirderClient = self.girder_client
    utils.authenticate_urllib(gc)
    manager.updateStatus(JobStatus.FETCHING_INPUT)

    # Extract params
    results_folder_id = params['results_folder_id']
    dataset_input_list = params['dataset_input_list']
    dataset_splits: Dict[str, str] = params.get('dataset_splits') or {}
    pipeline_name = params['pipeline_name']
    config = params['config']
    annotated_frames_only = params['annotated_frames_only']
    label_text = params['label_txt']
    model = params.get('model', None)
    # Normalize: model can arrive as a list of [key, value] pairs from some serialization paths
    if model is not None and isinstance(model, list):
        model = dict(model)
    force_transcoded = params.get('force_transcoded', False)

    pipeline_base_path = Path(conf.get_extracted_pipeline_path())
    config_file = pipeline_base_path / config
    # (input folder, ground truth file) pairs per training split
    split_inputs: Dict[str, List[Tuple[Path, Path]]] = {
        split: [] for split in constants.TrainingSplits
    }
    # root_data_dir is the directory passed to `viame train`
    with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
        _working_directory_path = Path(_working_directory)
        input_path = utils.make_directory(_working_directory_path / 'input')
        output_path = utils.make_directory(_working_directory_path / 'output')

        check_canceled = utils.download_cancel_check(manager)
        for source_folder_id, revision in dataset_input_list:
            download_path = utils.make_directory(input_path / source_folder_id)
            groundtruth_path = download_path / 'groundtruth.csv'
            # Download groundtruth item
            utils.download_revision_csv(gc, source_folder_id, revision, groundtruth_path)
            # Download input media
            input_media_list, input_type = utils.download_source_media(
                gc, source_folder_id, download_path, force_transcoded, check_canceled
            )
            if input_type == constants.VideoType:
                download_path = Path(input_media_list[0])
            # Set media source location
            split = dataset_splits.get(source_folder_id, 'train')
            if split not in split_inputs:
                split = 'train'
            split_inputs[split].append((download_path, groundtruth_path))

        if not split_inputs['train']:
            raise RuntimeError(
                'Every selected dataset is labeled validation or test; '
                'at least one must be available for training'
            )
        input_folder_file_list, ground_truth_file_list = write_training_lists(
            input_path, 'input', split_inputs['train']
        )

        training_results_path = utils.make_directory(output_path / "trained_model")

        command = [
            f". {shlex.quote(str(conf.viame_setup_script))} &&",
            f"KWIVER_DEFAULT_LOG_LEVEL={shlex.quote(conf.kwiver_log_level)}",
            f"{shlex.quote(str(conf.viame_executable))} train",
            "--input-list",
            shlex.quote(str(input_folder_file_list)),
            "--input-truth",
            shlex.quote(str(ground_truth_file_list)),
            "--config",
            shlex.quote(str(config_file)),
            "--no-query",
            "--skip-packaging",
        ]

        for split in ('validation', 'test'):
            if split_inputs[split]:
                data_list_path, truth_list_path = write_training_lists(
                    input_path, split, split_inputs[split]
                )
                command.append(f"--{split}-list")
                command.append(shlex.quote(str(data_list_path)))
                command.append(f"--{split}-truth")
                command.append(shlex.quote(str(truth_list_path)))

        if annotated_frames_only:
            command.append("--gt-frames-only")

        if label_text:
            labels_path = input_path / "labels.txt"
            with open(labels_path, "w+") as labels_file:
                labels_file.write(label_text)
            command.append("--labels")
            command.append(shlex.quote(str(labels_path)))

        if model:
            model_path = None
            if model.get('folderId', False):
                trained_pipeline_path = utils.make_directory(
                    _working_directory_path / 'trained_pipeline'
                )
                utils.download_trained_pipeline(
                    gc, model["folderId"], trained_pipeline_path, params.get('trained_files')
                )
                model_path = trained_pipeline_path / model["name"]
            elif model.get('path', False):
                model_path = model['path']
            if model_path:
                command.append("--init-weights")
                command.append(shlex.quote(str(model_path)))

        timeout_seconds = params.get('timeout_seconds')
        if timeout_seconds:
            command.append("--timeout")
            command.append(str(int(timeout_seconds)))

        stop_relay = TrainingStopRelay(output_path / constants.TrainingDirectoryName, manager)

        popen_kwargs = {
            'args': " ".join(command),
            'shell': True,
            'executable': '/bin/bash',
            'cwd': output_path,
            'env': conf.gpu_process_env,
        }
        with gpu_memory_slot(
            {},
            reserve_all=True,
            check_canceled=utils.gpu_slot_cancel_check(manager),
            log=manager.write,
        ) as lease_lost:
            manager.updateStatus(JobStatus.RUNNING)
            utils.stream_subprocess(
                self,
                context,
                manager,
                popen_kwargs,
                abort_event=lease_lost,
                abort_message=LEASE_LOST_MESSAGE,
                poll_callback=stop_relay.poll,
            )

        # Check that there are results in the output path
        if len(list(training_results_path.glob("*"))) == 0:
            raise RuntimeError("Training output didn't produce results, discarding...")

        manager.updateStatus(JobStatus.PUSHING_OUTPUT)
        # This is the name of the folder that is uploaded to the
        # "Training Results" girder folder
        girder_output_folder = gc.createFolder(
            results_folder_id,
            pipeline_name,
            metadata={
                constants.TrainedPipelineMarker: True,
                "trained_on": dataset_input_list,
            },
        )
        record_training_output(
            self.request, manager, gc, girder_output_folder['_id'], training_results_path
        )
        gc.upload(f"{training_results_path}/*", girder_output_folder["_id"])
