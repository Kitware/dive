from contextlib import suppress
import glob
import os
from pathlib import Path
import shlex
import tempfile
import time
from typing import Dict, List, Optional, Tuple

from girder_client import GirderClient
from girder_worker.app import app
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import requests

from dive_tasks import utils
from dive_tasks.gpu_slots import LEASE_LOST_MESSAGE, gpu_memory_slot
from dive_tasks.manager import patch_manager
from dive_tasks.viame_config import Config
from dive_utils import constants, model_pack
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

        gc.downloadFolderRecursive(input_folder_id, str(trained_pipeline_path))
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
            check_canceled=utils.gpu_slot_cancel_check(self, context, manager),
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


# Written beside the model by `viame train --monitor-email`
TRAINING_MONITOR_FILES = frozenset(
    {
        'train.log',
        'train.log.old',
        'monitor.json',
        'monitor.pid',
        'monitor.out',
        'monitor.identity.json',
        'monitor_status.log',
    }
)
TRAINING_MONITOR_EXIT_SECONDS = 30.0


def training_result_paths(results_path: Path) -> List[Path]:
    return sorted(p for p in results_path.iterdir() if p.name not in TRAINING_MONITOR_FILES)


def wait_for_training_monitor(
    results_path: Path, timeout: float = TRAINING_MONITOR_EXIT_SECONDS
) -> None:
    """Let the detached monitor read the run's log for its end report."""
    pid_file = results_path / 'monitor.pid'
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        # The monitor removes its pid file on exit
        try:
            pid = int(pid_file.read_text().strip())
        except (OSError, ValueError):
            return
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        except OSError:
            pass
        time.sleep(0.5)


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

        for source_folder_id, revision in dataset_input_list:
            download_path = utils.make_directory(input_path / source_folder_id)
            groundtruth_path = download_path / 'groundtruth.csv'
            # Download groundtruth item
            utils.download_revision_csv(gc, source_folder_id, revision, groundtruth_path)
            # Download input media
            input_media_list, input_type = utils.download_source_media(
                gc, source_folder_id, download_path, force_transcoded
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

        # VIAME starts its training monitor next to the run, which emails
        # progress and completion reports. Mail delivery is configured on the
        # worker through VIAME_SMTP_SERVER (and VIAME_SMTP_USER / _PASSWORD).
        if params.get('monitor_email'):
            command.append("--monitor-email")
            command.append(shlex.quote(str(params['monitor_email'])))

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
                gc.downloadFolderRecursive(model["folderId"], str(trained_pipeline_path))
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
        # The monitor's files stay beside the trainer's output, wherever results end up
        monitor_path = training_results_path
        try:
            with gpu_memory_slot(
                {},
                reserve_all=True,
                check_canceled=utils.gpu_slot_cancel_check(self, context, manager),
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

            # Current VIAME packs the whole output into one zip; older releases and
            # SVM trainers leave a folder (category_models before the rename)
            pack_path = output_path / "trained_model.zip"
            if pack_path.exists():
                # Extraction never overwrites; trained_model may already hold trainer files
                training_results_path = utils.make_directory(output_path / "trained_model_unpacked")
                model_pack.extract_model_pack(pack_path, training_results_path)
            elif not training_result_paths(training_results_path):
                legacy_path = output_path / "category_models"
                if legacy_path.exists() and any(legacy_path.iterdir()):
                    training_results_path = legacy_path

            # Check that there are results in the output path
            result_paths = training_result_paths(training_results_path)
            if not result_paths:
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
            for result_path in result_paths:
                gc.upload(glob.escape(str(result_path)), girder_output_folder["_id"])
        finally:
            if params.get('monitor_email'):
                wait_for_training_monitor(monitor_path)
