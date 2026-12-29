import pipelineRequiresInput from './pipelineRequiresInput';

describe('pipelineRequiresInput', () => {
  it.each([
    'utility_add_segmentations.pipe',
    'filter_enhance.pipe',
    'transcode_default.pipe',
    'stereo_gmm_left_right_stereo.pipe',
    'utility_register_2-cam.pipe',
  ])('is true for %s', (pipe) => {
    expect(pipelineRequiresInput({ pipe })).toBe(true);
  });

  it.each([
    'detector_default.pipe',
    'tracker_default.pipe',
    'stereo_compute_rectified_disparity.pipe',
  ])('is false for %s', (pipe) => {
    expect(pipelineRequiresInput({ pipe })).toBe(false);
  });

  it('prefers the value reported by the server over the filename', () => {
    expect(pipelineRequiresInput({ pipe: 'detector.pipe', requiresInput: true })).toBe(true);
    expect(pipelineRequiresInput({ pipe: 'utility_custom.pipe', requiresInput: false })).toBe(false);
  });
});
