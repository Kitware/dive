from pathlib import Path
import shutil
from unittest.mock import MagicMock

from PIL import Image
import numpy as np
import pytest

from dive_tasks import convert_images
from dive_tasks.utils import classify_local_tiffs
from dive_utils import constants

FIXTURES = Path(__file__).resolve().parents[2] / 'testutils' / 'tiff'


def _item(name, item_id=None):
    return {'_id': item_id or name, 'name': name}


def _folder(dataset_type, **meta):
    return {'_id': 'folder-id', 'meta': {constants.TypeMarker: dataset_type, **meta}}


class FakeGirder:
    """Serves fixture files for downloadItem and records uploads and deletes."""

    def __init__(self, sources):
        self.sources = sources  # item name -> fixture path
        self.uploaded = []
        self.deleted = []
        self.metadata = []

    def downloadItem(self, _item_id, dest, name):
        shutil.copy(self.sources[name], Path(dest) / name)

    def uploadFileToFolder(self, _folder_id, path):
        self.uploaded.append(Path(path).name)
        with Image.open(path) as img:
            assert img.format == 'PNG'
            assert img.mode in ('L', 'RGB', 'RGBA')

    def delete(self, path):
        self.deleted.append(path)

    def addMetadataToFolder(self, _folder_id, meta):
        self.metadata.append(meta)


def test_items_to_convert_picks_tiffs_only_in_image_sequences():
    items = [_item('a.jpg'), _item('b.tif'), _item('c.bmp'), _item('a.TIFF')]
    others, tiffs = convert_images._items_to_convert(_folder(constants.ImageSequenceType), items)
    assert [i['name'] for i in others] == ['c.bmp']
    # a.TIFF already has a.jpg, so it is a converted original and is skipped.
    assert [i['name'] for i in tiffs] == ['b.tif']

    others, tiffs = convert_images._items_to_convert(_folder(constants.LargeImageType), items)
    assert tiffs == []


def test_scale_to_uint8_uses_the_bit_range_the_data_needs():
    twelve_bit = np.array([[0, 2048, 4095]], dtype=np.uint16)
    assert convert_images._scale_to_uint8(twelve_bit).tolist() == [[0, 128, 255]]
    sixteen_bit = np.array([[0, 65535]], dtype=np.uint16)
    assert convert_images._scale_to_uint8(sixteen_bit).tolist() == [[0, 255]]
    already = np.array([[3, 200]], dtype=np.uint8)
    assert convert_images._scale_to_uint8(already) is already
    floats = np.array([[-1.0, 0.0, 1.0]], dtype=np.float32)
    assert convert_images._scale_to_uint8(floats).tolist() == [[0, 128, 255]]


@pytest.mark.parametrize('name', ['plain_8bit_gray.tif', 'plain_8bit_rgb.tif', 'plain_16bit.tif'])
def test_tiff_to_png_writes_an_8bit_png(tmp_path, name):
    dst = tmp_path / 'out.png'
    convert_images.tiff_to_png(FIXTURES / name, dst)
    with Image.open(dst) as img:
        assert img.size == (16, 12)
        assert img.mode in ('L', 'RGB')


def test_tiff_to_png_scales_a_16bit_image(tmp_path):
    src, dst = tmp_path / 'deep.tif', tmp_path / 'deep.png'
    Image.fromarray(np.array([[0, 1000], [2000, 4095]], dtype=np.uint16)).save(src)
    convert_images.tiff_to_png(src, dst)
    with Image.open(dst) as img:
        assert np.asarray(img).tolist() == [[0, 62], [125, 255]]


def test_convert_folder_images_keeps_tiffs_and_replaces_bmp(tmp_path):
    gc = FakeGirder(
        {
            'a.tif': FIXTURES / 'plain_8bit_rgb.tif',
            'b.tif': FIXTURES / 'plain_16bit.tif',
        }
    )
    items = [_item('a.tif'), _item('b.tif'), _item('c.jpg')]
    convert_images.convert_folder_images(
        MagicMock(),
        {},
        gc,
        MagicMock(),
        _folder(constants.ImageSequenceType),
        items,
        tmp_path,
    )
    assert gc.uploaded == ['a.png', 'b.png']
    assert gc.deleted == []


def test_classify_local_tiffs(tmp_path):
    shutil.copy(FIXTURES / 'geotiff.tif', tmp_path / 'geo.tif')
    shutil.copy(FIXTURES / 'plain_8bit_gray.tif', tmp_path / 'plain.TIF')
    (tmp_path / 'a.jpg').write_bytes(b'')
    assert classify_local_tiffs(tmp_path) == {
        'geo.tif': {'kind': 'tiled', 'reason': 'georeferenced'},
        'plain.TIF': {'kind': 'frame', 'reason': 'plain'},
    }


@pytest.mark.parametrize(
    'fixtures,expected',
    [
        (['plain_8bit_gray.tif'] * 5, True),
        # The middle sample is 16-bit: keep the folder a large image.
        (['plain_8bit_gray.tif', 'plain_8bit_gray.tif', 'plain_16bit.tif'], False),
        (['plain_8bit_gray.tif', 'geotiff.tif'], False),
    ],
)
def test_sampled_tiffs_are_frames(tmp_path, fixtures, expected):
    names = [f'frame_{i:03d}.tif' for i in range(len(fixtures))]
    gc = FakeGirder({n: FIXTURES / f for n, f in zip(names, fixtures)})
    items = [_item(n) for n in names]
    assert convert_images._sampled_tiffs_are_frames(gc, MagicMock(), items, tmp_path) is expected


def test_sampled_tiffs_are_frames_needs_tiff_only(tmp_path):
    gc = FakeGirder({'a.tif': FIXTURES / 'plain_8bit_gray.tif'})
    items = [_item('a.tif'), _item('scene.nitf')]
    assert convert_images._sampled_tiffs_are_frames(gc, MagicMock(), items, tmp_path) is False
