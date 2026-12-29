import { TrackWithContext } from 'vue-media-annotator/BaseFilterControls';
import { getTrackType } from './trackUtils';

function withType(getType: () => unknown) {
  return {
    annotation: { getType },
    context: { confidencePairIndex: 0 },
  } as unknown as TrackWithContext;
}

describe('getTrackType', () => {
  it('reads the name from a sorted annotation, which returns the name itself', () => {
    expect(getTrackType(withType(() => 'salmon'))).toBe('salmon');
  });

  it('reads the name from a Track, which returns a [type, confidence] pair', () => {
    expect(getTrackType(withType(() => ['salmon', 0.9]))).toBe('salmon');
  });
});
