# /// script
# requires-python = ">=3.10"
# dependencies = [
#   "click>=8.1",
#   "girder-client>=5.0",
#   "numpy>=1.26",
#   "pillow>=10",
# ]
# ///
"""Generate image sets that mix JPG with different kinds of TIFF, for testing TIFF handling
(Kitware/dive#2152, docs/TIFF-Files.md).

Writes one folder per dataset (pick its files in the web Upload dialog) and a zip of each.
With --upload, the zips go into a folder under the admin user on a local Girder and are
imported through the zip path.

    uv run samples/scripts/tiffMixedDatasets.py --out /tmp/tiff-sets
    uv run samples/scripts/tiffMixedDatasets.py --out /tmp/tiff-sets --upload

| Dataset | Media | Expected |
| --- | --- | --- |
| auv_survey_2017_2024 | 4 JPG + 4 plain 8-bit TIFF, VIAME CSV | image sequence, TIFFs converted |
| auv_survey_16bit_tiffs | 3 JPG + 3 16-bit TIFF | image sequence, TIFFs scaled to 8-bit |
| auv_survey_with_geotiff | 3 JPG + 1 GeoTIFF | rejected; accepted with "Image frames" |
| eo_camera_8bit_tiffs | 4 plain 8-bit TIFF | image sequence |
| ir_camera_16bit_tiffs | 4 12-bit-in-16 TIFF | large image (keeps the range for stretch) |
"""
from pathlib import Path
import shutil
import zipfile

import click
import girder_client
import numpy as np
from PIL import Image, TiffImagePlugin, TiffTags

WIDTH, HEIGHT = 320, 240
PARENT_FOLDER = 'TIFF handling (#2152)'


def _scene(index: int, deep: bool = False) -> np.ndarray:
    """A gradient with a bright box that moves each frame, so annotations are easy to check."""
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH]
    base = (x / WIDTH * 0.5 + y / HEIGHT * 0.2)
    left = 30 + index * 40
    base[80:160, left : left + 60] = 0.95
    if deep:
        return (base * 4095).astype(np.uint16)  # 12-bit data in a 16-bit container
    return (base * 255).astype(np.uint8)


def _box(index: int):
    left = 30 + index * 40
    return left, 80, left + 60, 160


def write_jpg(path: Path, index: int):
    Image.fromarray(_scene(index)).convert('RGB').save(path, quality=92)


def write_tif(path: Path, index: int, deep: bool = False):
    Image.fromarray(_scene(index, deep)).save(path, format='TIFF')


def write_geotiff(path: Path, index: int):
    info = TiffImagePlugin.ImageFileDirectory_v2()
    info[33550] = (0.5, 0.5, 0.0)  # ModelPixelScale
    info.tagtype[33550] = TiffTags.DOUBLE
    info[33922] = (0.0, 0.0, 0.0, 440720.0, 3751320.0, 0.0)  # ModelTiepoint
    info.tagtype[33922] = TiffTags.DOUBLE
    info[34735] = (1, 1, 0, 1, 1024, 0, 1, 1)  # GeoKeyDirectory
    info.tagtype[34735] = TiffTags.SHORT
    Image.fromarray(_scene(index)).save(path, format='TIFF', tiffinfo=info)


def write_viame_csv(path: Path, names):
    lines = ['# 1: Detection or Track-id,2: Video or Image Identifier,3: Unique Frame Identifier,'
             '4-7: Img-bbox(TL_x,TL_y,BR_x,BR_y),8: Detection or Length Confidence,'
             '9: Target Length (0 or -1 if invalid),10-11+: Repeated Species,Confidence Pairs']
    for frame, name in enumerate(names):
        x1, y1, x2, y2 = _box(frame)
        lines.append(f'0,{name},{frame},{x1},{y1},{x2},{y2},1.0,-1,rockfish,1.0')
    path.write_text('\n'.join(lines) + '\n')


def build(out: Path):
    out.mkdir(parents=True, exist_ok=True)
    sets = {}

    d = out / 'auv_survey_2017_2024'
    d.mkdir(exist_ok=True)
    names = []
    for i in range(4):
        name = f'20170717.18565{i}.0428{i}.jpg'
        write_jpg(d / name, i)
        names.append(name)
    for i in range(4):
        name = f'20240831.16045{i}.0006{i}_rect_color.tif'
        write_tif(d / name, i + 4)
        names.append(name)
    write_viame_csv(d / 'annotations.csv', sorted(names))
    sets[d.name] = d

    d = out / 'auv_survey_16bit_tiffs'
    d.mkdir(exist_ok=True)
    for i in range(3):
        write_jpg(d / f'20180611.0930{i}0.1102{i}.jpg', i)
        write_tif(d / f'20230902.1412{i}0.0310{i}_rect_color.tif', i + 3, deep=True)
    sets[d.name] = d

    d = out / 'auv_survey_with_geotiff'
    d.mkdir(exist_ok=True)
    for i in range(3):
        write_jpg(d / f'20190520.1100{i}0.2201{i}.jpg', i)
    write_geotiff(d / '20220415.mosaic_utm10n.tif', 3)
    sets[d.name] = d

    d = out / 'eo_camera_8bit_tiffs'
    d.mkdir(exist_ok=True)
    for i in range(4):
        write_tif(d / f'kamera_2021_fl03_C_20210814_0033{i}0_rgb.tif', i)
    sets[d.name] = d

    d = out / 'ir_camera_16bit_tiffs'
    d.mkdir(exist_ok=True)
    for i in range(4):
        write_tif(d / f'kamera_2021_fl03_C_20210814_0033{i}0_ir.tif', i, deep=True)
    sets[d.name] = d

    zips = {}
    for name, folder in sets.items():
        zip_path = out / f'{name}.zip'
        with zipfile.ZipFile(zip_path, 'w') as zf:
            for f in sorted(folder.iterdir()):
                zf.write(f, f.name)
        zips[name] = zip_path
    return zips


@click.command()
@click.option('--out', type=click.Path(file_okay=False, path_type=Path), required=True)
@click.option('--upload/--no-upload', default=False, help='Import the zips into local Girder')
@click.option('--api-url', default='http://localhost:8010/api/v1', show_default=True)
@click.option('--username', default='admin', show_default=True)
@click.option('--password', default=None, help='Prompted for when --upload is given')
@click.option('--clean', is_flag=True, help='Delete --out first')
def main(out: Path, upload: bool, api_url: str, username: str, password: str, clean: bool):
    if clean and out.exists():
        shutil.rmtree(out)
    zips = build(out)
    click.echo(f'Wrote {len(zips)} datasets to {out}')
    if not upload:
        return
    if password is None:
        password = click.prompt(f'Girder password for {username}', hide_input=True)
    gc = girder_client.GirderClient(apiUrl=api_url)
    gc.authenticate(username, password)
    user = gc.get('user/me')
    public = next(gc.listFolder(user['_id'], parentFolderType='user', name='Public'))
    parent = gc.createFolder(public['_id'], PARENT_FOLDER, reuseExisting=True)
    for name, zip_path in zips.items():
        # Re-running replaces the seeded dataset rather than adding a second zip to it.
        folder = gc.createFolder(parent['_id'], name, reuseExisting=True)
        for item in gc.listItem(folder['_id']):
            gc.delete(f"item/{item['_id']}")
        gc.uploadFileToFolder(folder['_id'], str(zip_path))
        gc.addMetadataToFolder(folder['_id'], {'fps': -1, 'type': 'zip'})  # as the web upload does
        gc.post(f'dive_rpc/postprocess/{folder["_id"]}')
        click.echo(f'Uploaded {name} -> folder {folder["_id"]}; the zip import runs as a job')


if __name__ == '__main__':
    main()
