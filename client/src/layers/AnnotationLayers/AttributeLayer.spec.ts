import type { Attribute } from 'vue-media-annotator/use/AttributeTypes';
import { headTailFeatures } from '../../headTail';
import Track from '../../track';
import { FrameDataTrack } from '../LayerTypes';
import { STALE_LENGTH_TEXT, getDisplayedAttributeValue } from './AttributeLayer';

function makeAnnotation(attributes: Record<string, unknown>, hasLine = true): FrameDataTrack {
  const track = new Track(1, {
    confidencePairs: [['fish', 1]],
    features: [{
      frame: 0, bounds: [0, 0, 10, 10], keyframe: true, attributes,
    }],
  });
  if (hasLine) track.setFeature({ frame: 0 }, headTailFeatures([[1, 1], [9, 9]]));
  return {
    selected: false,
    editing: false,
    track,
    groups: [],
    features: track.getFeature(0)[0],
    styleType: ['fish', 1],
    trackStyleType: ['fish', 1],
  };
}

function attribute(name: string, belongs: 'track' | 'detection' = 'detection'): Attribute {
  return {
    name, belongs, datatype: 'number', key: `${belongs}_${name}`,
  };
}

describe('AttributeLayer stale length', () => {
  it('shows a measured length as is', () => {
    expect(getDisplayedAttributeValue(makeAnnotation({ length: 0.13 }), attribute('length'), ''))
      .toBe(0.13);
  });

  it('keeps a user-set length that survives a line edit', () => {
    const annotation = makeAnnotation({ length: 0.2, measurement_stale: true });
    expect(getDisplayedAttributeValue(annotation, attribute('length'), '')).toBe(0.2);
  });

  it('says a cleared length needs measuring again', () => {
    const annotation = makeAnnotation({ measurement_stale: true });
    expect(getDisplayedAttributeValue(annotation, attribute('length'), '')).toBe(STALE_LENGTH_TEXT);
    expect(getDisplayedAttributeValue(makeAnnotation({ measurement_stale: 'true' }), attribute('length'), ''))
      .toBe(STALE_LENGTH_TEXT);
  });

  it('says nothing once the line itself is deleted', () => {
    const annotation = makeAnnotation({ measurement_stale: true }, false);
    expect(getDisplayedAttributeValue(annotation, attribute('length'), '')).toBeUndefined();
  });

  it('leaves other empty attributes and unmeasured detections empty', () => {
    const annotation = makeAnnotation({ measurement_stale: true });
    expect(getDisplayedAttributeValue(annotation, attribute('stereo_rms'), '')).toBeUndefined();
    expect(getDisplayedAttributeValue(annotation, attribute('length', 'track'), '')).toBeUndefined();
    expect(getDisplayedAttributeValue(makeAnnotation({}), attribute('length'), '')).toBeUndefined();
  });
});
