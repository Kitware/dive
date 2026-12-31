"""
The files a job produced for a trained pipeline, identified by content.

The worker lists them when training ends and the server stores the list on the pipeline's folder.
When a user who may not run uploads starts a job, the list goes with it, and the worker uses only
the files that still match.
"""

import hashlib
from pathlib import Path
from typing import Callable, List

from typing_extensions import TypedDict

CHUNK_BYTES = 1024**2


class TrainedFile(TypedDict):
    path: str  # relative to the pipeline's folder, with forward slashes
    size: int
    sha512: str


class ChangedFileError(RuntimeError):
    """A file no longer has the content its training job produced."""


def file_sha512(path: Path) -> str:
    digest = hashlib.sha512()
    with open(path, 'rb') as stream:
        while chunk := stream.read(CHUNK_BYTES):
            digest.update(chunk)
    return digest.hexdigest()


def describe_files(root: Path, rename: Callable[[str], str] = str) -> List[TrainedFile]:
    """
    List every file under a directory.

    ``rename`` is applied to each part of a path. Girder's client replaces some characters when
    it downloads, so the names have to be the ones a later job will see.
    """
    files: List[TrainedFile] = []
    for path in sorted(root.rglob('*')):
        if path.is_file():
            files.append(
                {
                    'path': '/'.join(rename(part) for part in path.relative_to(root).parts),
                    'size': path.stat().st_size,
                    'sha512': file_sha512(path),
                }
            )
    return files


def keep_only_trained_files(root: Path, files: List[TrainedFile]) -> List[str]:
    """
    Remove files that are not in the list, and return their paths.

    A listed file with other content is an error rather than removed: the pipeline was changed.
    """
    expected = {entry['path']: entry['sha512'] for entry in files}
    removed = []
    for path in sorted(root.rglob('*')):
        if not path.is_file() and not path.is_symlink():
            continue
        name = path.relative_to(root).as_posix()
        if name not in expected or path.is_symlink():
            path.unlink()
            removed.append(name)
        elif file_sha512(path) != expected[name]:
            raise ChangedFileError(
                f'"{name}" was changed after training, so this pipeline counts as an upload. '
                'Only members of the uploaded pipelines group can run it.'
            )
    return removed
