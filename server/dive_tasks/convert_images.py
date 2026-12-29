from contextlib import suppress
import os
from pathlib import Path
import shlex
import tempfile
import zipfile

from PIL import Image
from girder_client import GirderClient, HttpError
from girder_worker.app import app
from girder_worker.task import Task
from girder_worker.utils import JobManager, JobStatus
import numpy as np

from dive_tasks import utils
from dive_tasks.convert_video import resolve_annotation_fps
from dive_tasks.manager import patch_manager
from dive_tasks.viame_config import Config
from dive_utils import asbool, calibration_format, constants, fromMeta, tiff_kind
from dive_utils.types import GirderModel


def raise_if_nested_zip(fileName: str) -> None:
    """Reject nested archives inside a zip being extracted.

    Must stay aligned with postprocess (``constants.zipRegex``, case-insensitive).
    A nested ``.ZIP`` used to slip past ``endswith('.zip')``, get uploaded with
    media, then fail postprocess with "multiple files besides a zip".
    """
    if constants.zipRegex.search(fileName):
        raise Exception("Nested Zip Files are invalid")


@app.task(bind=True, acks_late=True, ignore_result=True)
def convert_calibration(self: Task, itemId: str):
    """
    Convert a calibrationFile item to a JSON camera-rig in a separate Girder item
    marked jsonCalibrationFile for display.
    """
    conf = Config()
    conf.require_viame_install()
    context: dict = {}
    gc: GirderClient = self.girder_client
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    # viame convert (convert.py); older installs ship it as convert_cam.py
    convert_tool = conf.viame_install_path / 'configs' / 'convert.py'
    if not convert_tool.exists():
        convert_tool = conf.viame_install_path / 'configs' / 'convert_cam.py'

    with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
        _working_directory_path = Path(_working_directory)
        item: GirderModel = gc.getItem(itemId)
        folder_id = str(item.get('folderId'))
        folder = gc.getFolder(folder_id)
        multi_cam = (folder.get('meta') or {}).get(constants.MultiCamMarker) or {}
        if str(multi_cam.get(constants.CalibrationItemIdMarker)) != str(itemId):
            manager.write('Calibration source was replaced; skipping stale conversion job.\n')
            return

        files = list(gc.listFile(itemId))
        source_file = next(
            (f for f in files if constants.stereoCalibrationRegex.search(f['name'])),
            None,
        )
        if source_file is None:
            manager.write('No convertible calibration file found in item; skipping.\n')
            return

        manager.updateStatus(JobStatus.FETCHING_INPUT)
        gc.downloadItem(itemId, _working_directory_path, name=item.get('name'))
        input_path = _working_directory_path / source_file['name']
        file_bytes = input_path.read_bytes()
        if source_file['name'].lower().endswith('.json'):
            if calibration_format.calibration_upload_is_final_json(source_file['name'], file_bytes):
                manager.write('Source calibration is already JSON; skipping conversion.\n')
                return
            input_path = calibration_format.prepare_conversion_input_path(
                input_path,
                file_bytes,
                _working_directory_path,
            )
        output_path = input_path.with_suffix('.json')

        manager.updateStatus(JobStatus.RUNNING)
        command = [
            f". {shlex.quote(str(conf.viame_setup_script))} &&",
            "python",
            shlex.quote(str(convert_tool)),
            shlex.quote(str(input_path)),
            shlex.quote(str(output_path)),
        ]
        popen_kwargs = {
            'args': " ".join(command),
            'shell': True,
            'executable': '/bin/bash',
            'cwd': str(_working_directory_path),
            'env': conf.gpu_process_env,
        }
        try:
            utils.stream_subprocess(self, context, manager, popen_kwargs)
        except Exception as exc:
            error_msg = str(exc) or 'Calibration conversion failed'
            updated_multi_cam = dict(multi_cam)
            updated_multi_cam[constants.CalibrationConversionErrorMarker] = error_msg
            gc.addMetadataToFolder(
                folder_id,
                {constants.MultiCamMarker: updated_multi_cam},
            )
            raise

        if not output_path.exists() or not output_path.stat().st_size:
            error_msg = 'Calibration conversion produced no JSON output'
            updated_multi_cam = dict(multi_cam)
            updated_multi_cam[constants.CalibrationConversionErrorMarker] = error_msg
            gc.addMetadataToFolder(
                folder_id,
                {constants.MultiCamMarker: updated_multi_cam},
            )
            raise RuntimeError(error_msg)

        folder = gc.getFolder(folder_id)
        multi_cam = (folder.get('meta') or {}).get(constants.MultiCamMarker) or {}
        if str(multi_cam.get(constants.CalibrationItemIdMarker)) != str(itemId):
            manager.write('Calibration source was replaced during conversion; discarding output.\n')
            return

        manager.updateStatus(JobStatus.PUSHING_OUTPUT)
        json_name = output_path.name
        gc.upload(str(output_path), folder_id)
        json_items = sorted(
            gc.listItem(folder_id, name=json_name),
            key=lambda existing: existing.get('created', ''),
        )
        if not json_items:
            raise RuntimeError('Failed to create calibration JSON item')
        json_item = json_items[-1]
        json_item_id = str(json_item['_id'])
        gc.addMetadataToItem(
            json_item_id,
            {
                constants.JsonCalibrationFileMarker: 'true',
                constants.CalibrationFileMarker: False,
            },
        )

        folder = gc.getFolder(folder_id)
        multi_cam = (folder.get('meta') or {}).get(constants.MultiCamMarker) or {}
        if str(multi_cam.get(constants.CalibrationItemIdMarker)) != str(itemId):
            manager.write(
                'Calibration source was replaced before linking JSON; discarding output.\n'
            )
            gc.delete(f'item/{json_item_id}')
            return

        updated_multi_cam = dict(multi_cam)
        updated_multi_cam.setdefault(constants.CalibrationItemIdMarker, str(itemId))
        updated_multi_cam[constants.JsonCalibrationItemIdMarker] = json_item_id
        updated_multi_cam.setdefault(
            constants.CalibrationOriginalNameMarker,
            source_file['name'],
        )
        updated_multi_cam.pop(constants.CalibrationConversionErrorMarker, None)
        gc.addMetadataToFolder(
            folder_id,
            {constants.MultiCamMarker: updated_multi_cam},
        )

        for existing_item in gc.listItem(folder_id):
            existing_id = str(existing_item['_id'])
            if existing_id in {json_item_id, str(itemId)}:
                continue
            existing_meta = existing_item.get('meta') or {}
            if asbool(existing_meta.get(constants.JsonCalibrationFileMarker)):
                gc.delete(f"item/{existing_id}")


@app.task(bind=True, acks_late=True)
def convert_images(
    self: Task,
    folderId,
    user_id: str,
    user_login: str,
    import_annotations: bool = False,
    additive: bool = False,
    additivePrepend: str = '',
    set: str = '',
):
    """
    Ensures that all images in a folder are in a web friendly format (png or jpeg).

    If conversions succeeds for an image, it will replace the image with an image
    of the same name, but in a web friendly extension.

    TIFFs in an image-sequence folder are converted to an 8-bit PNG with the same stem, and the
    original TIFF is kept: only png/jpg items are frames (``crud.valid_images``), so it is stored
    and downloadable but not shown. A TIFF that already has its PNG is skipped.

    With ``import_annotations``, postprocess left the folder's annotation files for after the
    conversion, since they refer to frames that only exist once it is done: the job then
    re-enters ``dive_rpc/postprocess`` with ``skipJobs=True`` to import them.
    """
    context: dict = {}
    gc: GirderClient = self.girder_client
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    folder = gc.getFolder(folderId)
    items = list(gc.listItem(folderId))
    with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
        convert_folder_images(self, context, gc, manager, folder, items, Path(_working_directory))
        gc.addMetadataToFolder(
            str(folderId),
            {
                "annotate": True,  # mark the parent folder as able to annotate.
                constants.FPSMarker: resolve_annotation_fps(gc, folderId),
            },
        )
        if import_annotations:
            manager.write('Importing annotations for the converted frames...\n')
            data = {'skipJobs': True, 'additive': additive, 'additivePrepend': additivePrepend}
            if set:
                data['set'] = set
            result = gc.post(f'dive_rpc/postprocess/{folderId}', data=data)
            for warning in (result or {}).get('warnings') or []:
                manager.write(f'Warning: {warning}\n')


def _items_to_convert(folder: GirderModel, items: list) -> tuple:
    """Split a folder's items into (other formats to replace, TIFFs to convert and keep)."""
    is_sequence = fromMeta(folder, constants.TypeMarker) == constants.ImageSequenceType
    safe_stems = {
        os.path.splitext(item["name"])[0]
        for item in items
        if constants.safeImageRegex.search(item["name"])
    }
    others = [
        item
        for item in items
        if constants.imageRegex.search(item["name"])
        and not constants.safeImageRegex.search(item["name"])
    ]
    tiffs = [
        item
        for item in items
        if is_sequence
        and tiff_kind.is_tiff_name(item["name"])
        and os.path.splitext(item["name"])[0] not in safe_stems
    ]
    return others, tiffs


def convert_folder_images(
    task: Task,
    context: dict,
    gc: GirderClient,
    manager: JobManager,
    folder: GirderModel,
    items: list,
    working_directory_path: Path,
):
    folderId = str(folder["_id"])
    others, tiffs = _items_to_convert(folder, items)
    images_path = utils.make_directory(working_directory_path / 'images')
    total = len(others) + len(tiffs)
    for index, item in enumerate(others + tiffs):
        if utils.check_canceled(task, context, force=False):
            manager.updateStatus(JobStatus.CANCELED)
            raise utils.CanceledError('Conversion canceled')
        manager.updateProgress(total=total, current=index)
        # Assumes 1 file per item
        gc.downloadItem(item["_id"], images_path, item["name"])
        item_path = images_path / item["name"]
        new_item_path = images_path / f"{os.path.splitext(item['name'])[0]}.png"
        is_tiff = index >= len(others)
        converted = False
        if is_tiff:
            try:
                tiff_to_png(item_path, new_item_path)
                converted = True
            except Exception as err:  # Pillow can't read it: let ffmpeg try
                manager.write(f"Pillow could not convert {item['name']} ({err}); trying ffmpeg\n")
        if not converted:
            command = ["ffmpeg", "-y", "-i", str(item_path), str(new_item_path)]
            utils.stream_subprocess(task, context, manager, {'args': command})
        gc.uploadFileToFolder(folderId, new_item_path)
        if is_tiff:
            manager.write(f"Converted {item['name']} to {new_item_path.name}; kept the TIFF\n")
        else:
            gc.delete(f"item/{str(item['_id'])}")
        item_path.unlink(missing_ok=True)
        new_item_path.unlink(missing_ok=True)
    manager.updateProgress(total=total, current=total, forceFlush=True)


def _scale_to_uint8(arr: np.ndarray) -> np.ndarray:
    """Scale a deeper image to 8 bits with the same rule for every frame of a sequence.

    Integers are scaled by the smallest power-of-two range that holds the image (so 12-bit data
    in a 16-bit container uses 0-4095, not 0-65535) and frames of one camera stay comparable.
    Floats are stretched between their own min and max.
    """
    if arr.dtype == np.uint8:
        return arr
    if arr.dtype == bool:
        return arr.astype(np.uint8) * 255
    if np.issubdtype(arr.dtype, np.floating):
        lo, hi = float(np.nanmin(arr)), float(np.nanmax(arr))
        scaled = (np.nan_to_num(arr, nan=lo) - lo) / ((hi - lo) or 1.0)
        return np.clip(scaled * 255.0 + 0.5, 0, 255).astype(np.uint8)
    arr = arr.astype(np.int64)
    arr = arr - min(int(arr.min()), 0)
    top = int(arr.max())
    bits = max(8, top.bit_length())
    return np.clip((arr * 255 + (1 << bits) // 2) // ((1 << bits) - 1), 0, 255).astype(np.uint8)


def tiff_to_png(src: Path, dst: Path) -> None:
    """Write the first page of a TIFF as an 8-bit PNG (gray, RGB or RGBA)."""
    with Image.open(src) as img:
        img.seek(0)
        if img.mode in ('P', 'CMYK', 'YCbCr', 'LAB', 'HSV'):
            img = img.convert('RGBA' if 'transparency' in img.info else 'RGB')
        arr = np.asarray(img)
    if arr.ndim == 3 and arr.shape[2] == 2:  # gray + alpha
        arr = arr[:, :, 0]
    elif arr.ndim == 3 and arr.shape[2] > 4:
        arr = arr[:, :, :3]
    Image.fromarray(_scale_to_uint8(arr)).save(dst, format='PNG')


def _ensure_large_image(gc: GirderClient, manager: JobManager, item: GirderModel) -> None:
    """Create the item's large-image tile metadata unless it already has it."""
    try:
        gc.get(f'item/{item["_id"]}/tiles')
        manager.write(f'Skipping {item["name"]}, already a large image\n')
        return
    except HttpError as e:
        # Safely parse JSON if possible
        message = ""
        try:
            message = e.response.json().get("message", "")
        except Exception:
            pass  # non-JSON response, leave message empty
        # This is the Girder message when no large image exists
        if e.status == 400 and message == "No large image file in this item.":
            manager.write(f'Converting {item["name"]} to large image\n')
            gc.post(f'item/{item["_id"]}/tiles')
        else:
            # Re-raise unexpected errors to fail the job
            raise


@app.task(bind=True, acks_late=True)
def convert_large_images(self: Task, folderId, user_id: str, user_login: str):
    """
    Converts all images in the folder to large images

    This is typically done if the images are >8k W or L resolution

    Returns the number of images successfully converted.
    """
    context: dict = {}
    gc: GirderClient = self.girder_client
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    items_to_convert = [
        item for item in gc.listItem(folderId) if (constants.safeImageRegex.search(item["name"]))
    ]
    for item in items_to_convert:
        # Assumes 1 file per item
        _ensure_large_image(gc, manager, item)
    gc.addMetadataToFolder(
        str(folderId),
        {"type": constants.LargeImageType},  # mark the parent folder as able to annotate.
    )


@app.task(bind=True, acks_late=True, ignore_result=True)
def create_large_image_tiles(self: Task, folderId, user_id: str, user_login: str):
    """Create tiles for every large-image file in the folder, then mark it a dataset."""
    context: dict = {}
    gc: GirderClient = self.girder_client
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    folder = gc.getFolder(folderId)
    all_items = list(gc.listItem(folderId))
    items = [item for item in all_items if constants.largeImageRegEx.search(item["name"])]
    if fromMeta(folder, constants.AssetstoreSourcePathMarker):
        # Bucket/no-copy imports are typed by extension when each item arrives, without reading
        # the file. Check a few TIFF headers here instead: plain 8-bit TIFFs become frames.
        with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
            working_directory_path = Path(_working_directory)
            if _sampled_tiffs_are_frames(gc, manager, items, working_directory_path):
                manager.write('The sampled TIFFs are plain 8-bit images: importing as frames\n')
                gc.addMetadataToFolder(
                    str(folderId), {constants.TypeMarker: constants.ImageSequenceType}
                )
                folder = gc.getFolder(folderId)
                convert_folder_images(
                    self, context, gc, manager, folder, all_items, working_directory_path
                )
                fps = fromMeta(folder, constants.FPSMarker, -1)
                gc.addMetadataToFolder(
                    str(folderId),
                    {
                        constants.DatasetMarker: True,
                        constants.FPSMarker: 1 if fps in (-1, None) else fps,
                    },
                )
                return
    for index, item in enumerate(items):
        if utils.check_canceled(self, context, force=False):
            manager.updateStatus(JobStatus.CANCELED)
            return
        manager.updateProgress(total=len(items), current=index)
        # Assumes 1 file per item
        _ensure_large_image(gc, manager, item)
    manager.updateProgress(total=len(items), current=len(items), forceFlush=True)
    gc.addMetadataToFolder(str(folderId), {constants.DatasetMarker: True})


TIFF_SAMPLE_SIZE = 3


def _sampled_tiffs_are_frames(
    gc: GirderClient, manager: JobManager, items: list, working_directory_path: Path
) -> bool:
    """True when every item is a TIFF and the first, middle and last are plain 8-bit frames."""
    if not items or not all(tiff_kind.is_tiff_name(item["name"]) for item in items):
        return False
    ordered = sorted(items, key=lambda item: item["name"])
    picks = {0, len(ordered) // 2, len(ordered) - 1}
    sample_path = utils.make_directory(working_directory_path / 'tiff_sample')
    for index in sorted(picks)[:TIFF_SAMPLE_SIZE]:
        item = ordered[index]
        gc.downloadItem(item["_id"], sample_path, item["name"])
        result = tiff_kind.classify_tiff(str(sample_path / item["name"]))
        (sample_path / item["name"]).unlink(missing_ok=True)
        manager.write(f"{item['name']}: {tiff_kind.REASON_TEXT[result.reason]}\n")
        if result.kind != 'frame':
            return False
    return True


@app.task(bind=True, acks_late=True, ignore_result=True)
def extract_zip(
    self: Task,
    folderId: str,
    itemId: str,
    user_id: str,
    user_login: str,
    additive: bool = False,
):
    """
    Discovery logic:
    * Find all folders that have at least one child file (potential datasets)
    * Exclude folders which are sub-folders of previously discovered folders
      because datasets cannot be nested in other datasets
    """
    context: dict = {}
    gc: GirderClient = self.girder_client
    manager: JobManager = patch_manager(self.job_manager)
    if utils.check_canceled(self, context):
        manager.updateStatus(JobStatus.CANCELED)
        return

    with tempfile.TemporaryDirectory() as _working_directory, suppress(utils.CanceledError):
        _working_directory_path = Path(_working_directory)
        item: GirderModel = gc.getItem(itemId)
        file_name = str(_working_directory_path / item['name'])
        manager.write(f'Fetching input from {itemId} to {file_name}...\n')
        gc.downloadItem(itemId, _working_directory, item["name"])
        discovered_folders = {}
        with zipfile.ZipFile(file_name, 'r') as zipObj:
            listOfFileNames = zipObj.namelist()
            sum_file_size = sum([data.file_size for data in zipObj.filelist])
            sum_compress_size = sum([data.compress_size for data in zipObj.filelist])
            ratio = sum_file_size / sum_compress_size
            if ratio > 600:
                manager.write(f"Compression ratio is exceedingly high at {ratio}\n\
                    Please contact an admin at viame-web@kitware.com if this is a valid zip file")
                raise Exception("High Compression Ratio for Zip File")

            multicam_export_roots = {
                os.path.dirname(fileName)
                for fileName in listOfFileNames
                if os.path.basename(fileName) == constants.MultiCamJsonFileName
                and not fileName.endswith(os.path.sep)
            }

            for fileName in listOfFileNames:
                folderName = os.path.dirname(fileName)
                parentName = os.path.dirname(folderName)
                if parentName in discovered_folders and folderName != '':
                    discovered_folders[folderName] = 'ignored'
                    # Nested single-camera exports stay skipped; multicam camera trees must extract.
                    if not utils.is_path_under_multicam_export(folderName, multicam_export_roots):
                        continue
                if fileName.endswith(os.path.sep):
                    continue
                if folderName not in discovered_folders:
                    discovered_folders[folderName] = 'unstructured'
                if constants.metaRegex.search(os.path.basename(fileName)):
                    if folderName in multicam_export_roots:
                        discovered_folders[folderName] = 'multicam'
                    else:
                        discovered_folders[folderName] = 'dataset'
                raise_if_nested_zip(fileName)
                manager.write(f"Extracting: {fileName}\n")
                zipObj.extract(fileName, f'{_working_directory}')

        # remove the zip file so it isn't uploaded back to the folder
        os.remove(file_name)
        # Create source folder and move zip file there
        created_folder = gc.createFolder(
            folderId,
            constants.SourceFolderName,
            reuseExisting=True,
        )
        gc.sendRestRequest(
            "PUT",
            f"/item/{str(item['_id'])}?folderId={str(created_folder['_id'])}",
        )
        # Only make subfolders if more than 1 discovered folder exists
        make_subfolders = (
            len(discovered_folders) - list(discovered_folders.values()).count('ignored')
        ) > 1
        for folderName, folderType in discovered_folders.items():
            subFolderName = folderName if make_subfolders else ''
            try:
                if folderType == 'unstructured':
                    utils.upload_zipped_flat_media_files(
                        gc,
                        manager,
                        folderId,
                        _working_directory_path / folderName,
                        subFolderName,
                        additive,
                    )
                elif folderType == 'multicam':
                    utils.upload_exported_multicam_zipped_dataset(
                        gc,
                        manager,
                        folderId,
                        _working_directory_path / folderName,
                        subFolderName,
                        additive,
                    )
                elif folderType == 'dataset':
                    utils.upload_exported_zipped_dataset(
                        gc,
                        manager,
                        folderId,
                        _working_directory_path / folderName,
                        subFolderName,
                        additive,
                    )
                else:
                    manager.write(f'Ignoring {folderName}\n')
            except utils.MalformedExportedConfigurationError:
                gc.delete(f'item/{itemId}')
                raise

        if make_subfolders:
            gc.sendRestRequest(
                "DELETE",
                f"folder/{folderId}/metadata",
                json=[constants.TypeMarker, constants.FPSMarker, constants.DatasetMarker],
            )
