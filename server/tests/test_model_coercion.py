"""Stored annotations and older clients rely on these conversions, which pydantic 2 dropped."""

from bson.objectid import ObjectId
import pydantic
import pytest

from dive_utils import models


def _track(feature=None, **kwargs):
    return models.Track(
        **{
            'id': 1,
            'begin': 0,
            'end': 0,
            'features': [{'frame': 0, 'bounds': [0, 0, 1, 1], **(feature or {})}],
            **kwargs,
        }
    )


def test_fractional_bounds_and_frames_truncate():
    track = _track({'frame': 0.6, 'bounds': [1.2, 2.9, -3.7, '4']}, id=7.9)
    assert track.id == 7
    assert track.features[0].frame == 0
    assert track.features[0].bounds == [1, 2, -3, 4]


@pytest.mark.parametrize('value', [float('nan'), float('inf'), '1.5', None])
def test_unusable_bounds_are_rejected(value):
    with pytest.raises(pydantic.ValidationError):
        _track({'bounds': [value, 0, 1, 1]})


def test_non_string_labels_become_strings():
    track = _track(confidencePairs=[[5, 0.5], [True, 1]])
    assert track.confidencePairs == [('5', 0.5), ('True', 1.0)]
    attribute = models.Attribute(
        belongs='track', datatype='text', name='n', key='k', values=[1, 2.5, True, 'x']
    )
    assert attribute.values == ['1', '2.5', 'True', 'x']


@pytest.mark.parametrize('value, stored', [('1', '1'), (1.5, '1.5'), (True, 'True')])
def test_geojson_properties_are_stored_as_strings(value, stored):
    feature = models.GeoJSONFeature(
        type='Feature',
        geometry={'type': 'Point', 'coordinates': [1, 2]},
        properties={'key': value},
    )
    assert feature.properties == {'key': stored}


def test_attribute_filter_value_is_optional():
    assert models.AttributeMatch().val is None


def test_dataset_ids_are_stored_as_object_ids():
    dataset = '5f5f5f5f5f5f5f5f5f5f5f5f'
    item = models.TrackItemSchema(**_track().model_dump(), dataset=dataset)
    assert item.model_dump()['dataset'] == ObjectId(dataset)
