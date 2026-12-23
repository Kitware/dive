import json
from pathlib import Path

import pytest

from dive_utils.tiff_kind import classify_tiff, decide_tiff_batch

FIXTURES = Path(__file__).resolve().parents[2] / 'testutils' / 'tiff'
EXPECTED = json.loads((FIXTURES / 'expected.json').read_text())


@pytest.mark.parametrize('name', sorted(EXPECTED))
def test_classify_fixture(name):
    result = classify_tiff(str(FIXTURES / name))
    assert (result.kind, result.reason) == (EXPECTED[name]['kind'], EXPECTED[name]['reason'])


def test_classify_open_file():
    with open(FIXTURES / 'geotiff.tif', 'rb') as f:
        assert classify_tiff(f).kind == 'tiled'


@pytest.mark.parametrize(
    'tiffs,regular,kinds,mode,frames,tiled,conflicts',
    [
        # Mixed with jpg/png: plain and deep TIFFs convert, uninspected ones are assumed plain.
        (
            ['a.tif', 'b.tif', 'c.tif'],
            True,
            {'a.tif': 'frame', 'b.tif': 'deep-frame'},
            'auto',
            ['a.tif', 'b.tif', 'c.tif'],
            [],
            [],
        ),
        # A GeoTIFF among regular images is a conflict, not silently flattened.
        (
            ['a.tif', 'geo.tif'],
            True,
            {'a.tif': 'frame', 'geo.tif': 'tiled'},
            'auto',
            ['a.tif'],
            ['geo.tif'],
            ['geo.tif'],
        ),
        # TIFF only, all plain 8-bit: an image sequence.
        (
            ['a.tif', 'b.tiff'],
            False,
            {'a.tif': 'frame', 'b.tiff': 'frame'},
            'auto',
            ['a.tif', 'b.tiff'],
            [],
            [],
        ),
        # TIFF only with a 16-bit one: large images keep the full range.
        (
            ['a.tif', 'b.tif'],
            False,
            {'a.tif': 'frame', 'b.tif': 'deep-frame'},
            'auto',
            [],
            ['a.tif', 'b.tif'],
            [],
        ),
        # TIFF only and not inspected (older client, S3): unchanged, large images.
        (['a.tif'], False, None, 'auto', [], ['a.tif'], []),
        # Overrides.
        (['geo.tif'], True, {'geo.tif': 'tiled'}, 'frames', ['geo.tif'], [], []),
        (['a.tif'], False, {'a.tif': 'frame'}, 'tiled', [], ['a.tif'], []),
    ],
)
def test_decide_tiff_batch(tiffs, regular, kinds, mode, frames, tiled, conflicts):
    decision = decide_tiff_batch(tiffs, regular, kinds, mode)
    assert decision.frames == frames
    assert decision.tiled == tiled
    assert list(decision.conflicts) == conflicts
