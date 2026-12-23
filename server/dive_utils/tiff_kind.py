"""
Decide whether a TIFF is a plain image frame or needs the tiled (large-image) viewer.

The decision reads TIFF tags only and never decodes pixels, so it is cheap enough to run on
every TIFF of an upload. The client twin is ``client/dive-common/tiff/tiffKind.ts``; both are
tested against the fixtures in ``testutils/tiff`` and must classify them the same way.

Kinds:

- ``frame``: a plain 8-bit single image. It can join an image sequence as it is (after a
  lossless PNG conversion for the browser).
- ``deep-frame``: a plain single image with more than 8 bits per sample (or float samples).
  It can be a frame, but only after scaling to 8 bits, so on its own it stays a large image,
  where the viewer keeps the full range for contrast stretch.
- ``tiled``: georeferenced, has overviews (a pyramid / COG), has several pages, is too big to
  show as one frame, or can't be read. It needs the large-image viewer.
"""

from dataclasses import dataclass
from typing import IO, Dict, Iterable, List, Literal, Optional, Union
import warnings

from PIL import Image

from dive_utils import constants

TiffKind = Literal['frame', 'deep-frame', 'tiled']
TiffMode = Literal['auto', 'frames', 'tiled']
TIFF_MODES = ('auto', 'frames', 'tiled')
TIFF_KINDS = ('frame', 'deep-frame', 'tiled')

# A frame bigger than this is shown with the tile viewer instead.
MAX_FRAME_PIXELS = 8192 * 8192
MAX_FRAME_SIDE = 16384

# ModelPixelScale, ModelTiepoint, ModelTransformation, GeoKeyDirectory
GEO_TAGS = (33550, 33922, 34264, 34735)
NEW_SUBFILE_TYPE = 254
BITS_PER_SAMPLE = 258
SAMPLE_FORMAT = 339
SUB_IFDS = 330
REDUCED_RESOLUTION = 1
SAMPLE_FORMAT_FLOAT = 3

REASON_TEXT = {
    'plain': 'plain image',
    'high-bit-depth': 'more than 8 bits per sample',
    'georeferenced': 'georeferenced (GeoTIFF)',
    'overviews': 'has overviews (tiled pyramid)',
    'multi-page': 'has several pages',
    'too-large': 'too large to show as one frame',
    'unreadable': 'could not be read',
}


@dataclass(frozen=True)
class TiffClassification:
    kind: TiffKind
    reason: str


def classify_tiff(source: Union[str, IO[bytes]]) -> TiffClassification:
    """Classify one TIFF from a path or an open binary file. Reads tags only."""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('ignore', Image.DecompressionBombWarning)
            with Image.open(source) as img:
                return _classify_open_image(img)
    except Image.DecompressionBombError:
        return TiffClassification('tiled', 'too-large')
    except Exception:
        return TiffClassification('tiled', 'unreadable')


def _classify_open_image(img: Image.Image) -> TiffClassification:
    if img.format != 'TIFF':
        return TiffClassification('tiled', 'unreadable')
    tags = img.tag_v2  # type: ignore[attr-defined]
    if any(tag in tags for tag in GEO_TAGS):
        return TiffClassification('tiled', 'georeferenced')
    if SUB_IFDS in tags:
        return TiffClassification('tiled', 'overviews')
    width, height = img.size
    bits = tags.get(BITS_PER_SAMPLE, 8)
    bits = max(bits) if isinstance(bits, tuple) else bits
    sample_format = tags.get(SAMPLE_FORMAT, 1)
    sample_format = max(sample_format) if isinstance(sample_format, tuple) else sample_format

    pages = 1
    reduced = False
    for index in range(1, getattr(img, 'n_frames', 1)):
        img.seek(index)
        if int(img.tag_v2.get(NEW_SUBFILE_TYPE, 0)) & REDUCED_RESOLUTION:  # type: ignore
            reduced = True
        else:
            pages += 1
    if reduced:
        return TiffClassification('tiled', 'overviews')
    if pages > 1:
        return TiffClassification('tiled', 'multi-page')
    if width * height > MAX_FRAME_PIXELS or max(width, height) > MAX_FRAME_SIDE:
        return TiffClassification('tiled', 'too-large')
    if bits > 8 or sample_format == SAMPLE_FORMAT_FLOAT:
        return TiffClassification('deep-frame', 'high-bit-depth')
    return TiffClassification('frame', 'plain')


def is_tiff_name(name: str) -> bool:
    return constants.tiffSequenceRegex.search(name) is not None


@dataclass
class TiffBatchDecision:
    """How the TIFFs of one upload batch are treated."""

    frames: List[str]  # join the image sequence (converted to PNG for display)
    tiled: List[str]  # stay large images
    # Tiled TIFFs that can't join the regular images they were uploaded with.
    conflicts: Dict[str, str]


def decide_tiff_batch(
    tiffs: Iterable[str],
    has_regular_images: bool,
    kinds: Optional[Dict[str, str]] = None,
    mode: str = 'auto',
) -> TiffBatchDecision:
    """
    Decide which TIFFs of one batch become image frames.

    ``kinds`` maps a TIFF name to its ``TiffKind``; a TIFF without one was not inspected (an
    older client, or an S3 import). ``mode`` is the user's override.

    - ``frames``: every TIFF is a frame.
    - ``tiled``: every TIFF is a large image.
    - ``auto`` with regular images (png/jpg/...): frames and deep frames join the sequence, and
      uninspected TIFFs are taken to be frames. Tiled TIFFs are conflicts.
    - ``auto``, TIFFs only: an image sequence only if every TIFF is an inspected 8-bit
      ``frame``. Otherwise all of them stay large images, as before this classifier existed.
    """
    names = list(tiffs)
    kinds = kinds or {}
    if mode == 'frames':
        return TiffBatchDecision(frames=names, tiled=[], conflicts={})
    if mode == 'tiled' or not names:
        return TiffBatchDecision(frames=[], tiled=names, conflicts={})
    if has_regular_images:
        conflicts = {n: kinds.get(n, '') for n in names if kinds.get(n) == 'tiled'}
        return TiffBatchDecision(
            frames=[n for n in names if n not in conflicts],
            tiled=list(conflicts),
            conflicts=conflicts,
        )
    if all(kinds.get(n) == 'frame' for n in names):
        return TiffBatchDecision(frames=names, tiled=[], conflicts={})
    return TiffBatchDecision(frames=[], tiled=names, conflicts={})
