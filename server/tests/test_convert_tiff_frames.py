from pathlib import Path
import shutil
from unittest.mock import MagicMock

from PIL import Image
import numpy as np
import pytest

from dive_tasks import convert_images
from dive_utils import constants


@pytest.fixture
def tiffs(tmp_path):
    """Small TIFFs written with Pillow: 8-bit gray, 8-bit RGB and 16-bit gray, 16x12."""
    out = tmp_path / 'tiffs'
    out.mkdir()
    gray = np.arange(16 * 12, dtype=np.uint8).reshape(12, 16)
    Image.fromarray(gray).save(out / 'gray8.tif')
    Image.fromarray(np.dstack([gray] * 3)).save(out / 'rgb8.tif')
    Image.fromarray(gray.astype(np.uint16) * 16).save(out / 'gray16.tif')
    return out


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


@pytest.mark.parametrize('name', ['gray8.tif', 'rgb8.tif', 'gray16.tif'])
def test_tiff_to_png_writes_an_8bit_png(tmp_path, tiffs, name):
    dst = tmp_path / 'out.png'
    convert_images.tiff_to_png(tiffs / name, dst)
    with Image.open(dst) as img:
        assert img.size == (16, 12)
        assert img.mode in ('L', 'RGB')


def test_tiff_to_png_scales_a_16bit_image(tmp_path):
    src, dst = tmp_path / 'deep.tif', tmp_path / 'deep.png'
    Image.fromarray(np.array([[0, 1000], [2000, 4095]], dtype=np.uint16)).save(src)
    convert_images.tiff_to_png(src, dst)
    with Image.open(dst) as img:
        assert np.asarray(img).tolist() == [[0, 62], [125, 255]]


def test_convert_folder_images_keeps_tiffs(tmp_path, tiffs):
    gc = FakeGirder({'a.tif': tiffs / 'rgb8.tif', 'b.tif': tiffs / 'gray16.tif'})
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
