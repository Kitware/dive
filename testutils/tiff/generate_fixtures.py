# /// script
# requires-python = ">=3.10"
# ///
"""Write the tiny TIFF fixtures that the client and server TIFF classifiers are tested against.

Standard library only, so the fixtures don't depend on how Pillow or GDAL happen to write a
file. Each fixture stores real (uncompressed) pixels except ``huge_header``, whose header claims
a size far larger than its data: the classifiers read tags only and never decode pixels.

Run from anywhere: ``uv run testutils/tiff/generate_fixtures.py``. It rewrites the ``*.tif``
files next to this script; ``expected.json`` lists what each must classify as.

``jpeg_ycbcr.tif`` is the exception: it holds real JPEG tiles, so GDAL wrote it and this script
leaves it alone. It is 512x512 with one overview, 2x2 chroma subsampling, left half
RGB (200, 40, 30) and right half RGB (20, 60, 180). To recreate it from such an image:
``gdal_translate -of COG -co BLOCKSIZE=256 -co COMPRESS=JPEG in.ppm jpeg_ycbcr.tif``.
"""
from __future__ import annotations

from pathlib import Path
import struct
from typing import Dict, List, Optional, Sequence, Tuple, Union

HERE = Path(__file__).resolve().parent

SHORT, LONG, DOUBLE, LONG8 = 3, 4, 12, 16
TYPE_SIZE = {SHORT: 2, LONG: 4, DOUBLE: 8, LONG8: 8}
TYPE_FMT = {SHORT: 'H', LONG: 'I', DOUBLE: 'd', LONG8: 'Q'}

TagValue = Tuple[int, Sequence[Union[int, float]]]


class Page:
    """One IFD: its tags plus the pixel bytes its strip or tile points at."""

    def __init__(
        self,
        width: int,
        height: int,
        samples: int = 1,
        bits: int = 8,
        tile: Optional[int] = None,
        subfile_type: int = 0,
        extra: Optional[Dict[int, TagValue]] = None,
        data_bytes: Optional[int] = None,
    ):
        self.width = width
        self.height = height
        self.samples = samples
        self.bits = bits
        self.tile = tile
        self.subfile_type = subfile_type
        self.extra = extra or {}
        if data_bytes is None:
            if tile:
                data_bytes = tile * tile * samples * bits // 8
            else:
                data_bytes = width * height * samples * bits // 8
        self.data = bytes((i * 37) % 251 for i in range(data_bytes))
        self.sub_pages: List['Page'] = []

    def tags(self, data_offset: int) -> Dict[int, TagValue]:
        tags: Dict[int, TagValue] = {
            254: (LONG, [self.subfile_type]),
            256: (LONG, [self.width]),
            257: (LONG, [self.height]),
            258: (SHORT, [self.bits] * self.samples),
            259: (SHORT, [1]),  # no compression
            262: (SHORT, [2 if self.samples >= 3 else 1]),
            277: (SHORT, [self.samples]),
            284: (SHORT, [1]),
        }
        if self.tile:
            tags[322] = (SHORT, [self.tile])
            tags[323] = (SHORT, [self.tile])
            tags[324] = (LONG, [data_offset])
            tags[325] = (LONG, [len(self.data)])
        else:
            tags[273] = (LONG, [data_offset])
            tags[278] = (LONG, [self.height])
            tags[279] = (LONG, [len(self.data)])
        tags.update(self.extra)
        return tags


def _pad(buf: bytearray) -> None:
    if len(buf) % 2:
        buf.append(0)


def write_tiff(path: Path, pages: List[Page], bigtiff: bool = False) -> None:
    """Write pages as a chain of IFDs. A page's sub_pages are written as its SubIFDs (tag 330)."""
    buf = bytearray()
    if bigtiff:
        buf += b'II' + struct.pack('<HHHQ', 43, 8, 0, 0)
        first_ifd_slot = 8
    else:
        buf += b'II' + struct.pack('<HI', 42, 0)
        first_ifd_slot = 4

    count_fmt, entry_count_size = ('Q', 8) if bigtiff else ('H', 2)
    inline = 8 if bigtiff else 4
    offset_fmt = 'Q' if bigtiff else 'I'
    entry_fmt = '<HHQ' if bigtiff else '<HHI'

    def write_ifd(page: Page) -> int:
        """Write a page's pixels then its IFD; return the IFD offset. Next-IFD pointer is 0."""
        sub_offsets = [write_ifd(sub) for sub in page.sub_pages]
        _pad(buf)
        data_offset = len(buf)
        buf.extend(page.data)
        tags = page.tags(data_offset)
        if sub_offsets:
            tags[330] = (LONG8 if bigtiff else LONG, sub_offsets)
        # Out-of-line values first, so the IFD can point at them.
        values: Dict[int, Tuple[int, int, bytes]] = {}
        for tag, (typ, vals) in tags.items():
            raw = struct.pack('<' + TYPE_FMT[typ] * len(vals), *vals)
            values[tag] = (typ, len(vals), raw)
        resolved: Dict[int, Tuple[int, int, bytes]] = {}
        for tag, (typ, count, raw) in sorted(values.items()):
            if len(raw) <= inline:
                resolved[tag] = (typ, count, raw.ljust(inline, b'\0'))
            else:
                _pad(buf)
                pointer = len(buf)
                buf.extend(raw)
                resolved[tag] = (typ, count, struct.pack('<' + offset_fmt, pointer))
        _pad(buf)
        ifd_offset = len(buf)
        buf.extend(struct.pack('<' + count_fmt, len(resolved)))
        for tag, (typ, count, field) in sorted(resolved.items()):
            buf.extend(struct.pack(entry_fmt, tag, typ, count) + field)
        buf.extend(struct.pack('<' + offset_fmt, 0))
        return ifd_offset

    ifd_offsets = [write_ifd(page) for page in pages]
    struct.pack_into('<' + offset_fmt, buf, first_ifd_slot, ifd_offsets[0])
    for this_offset, next_offset in zip(ifd_offsets, ifd_offsets[1:]):
        (count,) = struct.unpack_from('<' + count_fmt, buf, this_offset)
        next_slot = this_offset + entry_count_size + count * (20 if bigtiff else 12)
        struct.pack_into('<' + offset_fmt, buf, next_slot, next_offset)
    path.write_bytes(bytes(buf))


GEO_TAGS: Dict[int, TagValue] = {
    33550: (DOUBLE, [0.5, 0.5, 0.0]),  # ModelPixelScale
    33922: (DOUBLE, [0.0, 0.0, 0.0, 440720.0, 3751320.0, 0.0]),  # ModelTiepoint
    34735: (SHORT, [1, 1, 0, 1, 1024, 0, 1, 1]),  # GeoKeyDirectory: model type projected
}


def main() -> None:
    fixtures = {
        'plain_8bit_gray.tif': [Page(16, 12)],
        'plain_8bit_rgb.tif': [Page(16, 12, samples=3)],
        'plain_16bit.tif': [Page(16, 12, bits=16)],
        'tiled_no_overviews.tif': [Page(16, 16, tile=16)],
        'cog_overviews.tif': [Page(32, 32, tile=16), Page(16, 16, tile=16, subfile_type=1)],
        'geotiff.tif': [Page(16, 12, extra=GEO_TAGS)],
        'multi_page.tif': [Page(16, 12), Page(16, 12)],
        'huge_header.tif': [Page(40000, 30000, data_bytes=64)],
    }
    for name, pages in fixtures.items():
        write_tiff(HERE / name, pages)

    sub_ifd = Page(32, 32, tile=16)
    sub_ifd.sub_pages = [Page(16, 16, tile=16, subfile_type=1)]
    write_tiff(HERE / 'subifd_pyramid.tif', [sub_ifd])
    write_tiff(HERE / 'bigtiff_plain.tif', [Page(16, 12)], bigtiff=True)
    (HERE / 'not_a_tiff.tif').write_bytes(b'this is not a tiff file\n')


if __name__ == '__main__':
    main()
