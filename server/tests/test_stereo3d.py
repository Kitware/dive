from dive_utils.stereo3d import has_stereo3d_attributes, with_stereo3d_attributes


def _attr(name, belongs='detection', datatype='number', key=None):
    return {
        'belongs': belongs,
        'datatype': datatype,
        'key': key or f'{belongs}_{name}',
        'name': name,
        'values': [],
    }


def test_adds_three_numeric_detection_attributes():
    result = with_stereo3d_attributes(None)
    assert result == {
        'detection_stereo3d_x': _attr('stereo3d_x'),
        'detection_stereo3d_y': _attr('stereo3d_y'),
        'detection_stereo3d_z': _attr('stereo3d_z'),
    }


def test_keeps_existing_definitions_and_does_not_mutate_input():
    existing = {
        'track_species': _attr('species', belongs='track', datatype='text'),
        'custom': {**_attr('stereo3d_x', key='custom'), 'color': '#ff0000'},
    }
    result = with_stereo3d_attributes(existing)
    assert result['track_species'] == existing['track_species']
    assert result['custom']['color'] == '#ff0000'
    assert 'detection_stereo3d_x' not in result
    assert set(result) == {
        'track_species',
        'custom',
        'detection_stereo3d_y',
        'detection_stereo3d_z',
    }
    assert set(existing) == {'track_species', 'custom'}


def test_track_attribute_with_same_name_does_not_block_detection_one():
    result = with_stereo3d_attributes({'track_stereo3d_x': _attr('stereo3d_x', belongs='track')})
    assert result['detection_stereo3d_x'] == _attr('stereo3d_x')


def test_has_stereo3d_attributes_needs_all_three_detection_attributes():
    full = {f'detection_{n}': _attr(n) for n in ('stereo3d_x', 'stereo3d_y', 'stereo3d_z')}
    assert has_stereo3d_attributes(full)
    assert not has_stereo3d_attributes(None)
    assert not has_stereo3d_attributes(
        {k: v for k, v in full.items() if k != 'detection_stereo3d_z'}
    )
    assert not has_stereo3d_attributes({k: {**v, 'belongs': 'track'} for k, v in full.items()})
