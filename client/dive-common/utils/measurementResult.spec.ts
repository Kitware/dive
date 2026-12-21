import { countMeasuredDetections, isMeasurementPipelineTitle, noLengthsNotice } from './measurementResult';

describe('measurementResult', () => {
  it('recognises measurement pipelines by job title', () => {
    expect(isMeasurementPipelineTitle('Running measure current annots default on RL1905')).toBe(true);
    expect(isMeasurementPipelineTitle('Running detect and measure default fish on RL1905')).toBe(true);
    expect(isMeasurementPipelineTitle('Running detector default fish on RL1905')).toBe(false);
    expect(isMeasurementPipelineTitle(undefined)).toBe(false);
  });

  it('counts detections with a length column or a length attribute', () => {
    const tracks = [
      { features: [{ fishLength: 0.13 }, undefined, { attributes: { length: '0.2' } }] },
      { features: [{ attributes: { length: false } }, { attributes: { length: -1 } }, { fishLength: 0 }, { attributes: { length: '' } }, { attributes: { other: 1 } }, {}] },
    ];
    expect(countMeasuredDetections(tracks)).toBe(2);
    expect(countMeasuredDetections([])).toBe(0);
  });

  it('only speaks up for a measurement pipeline that produced no lengths', () => {
    const title = 'Running measure current annots sgbm on RL1905';
    expect(noLengthsNotice(title, () => 3)).toBeNull();
    expect(noLengthsNotice('Running detector default fish on measurement survey', () => { throw new Error('unrelated pipeline'); })).toBeNull();
    const notice = noLengthsNotice(title, () => 0);
    expect(notice?.[0]).toBe(`Pipeline: ${title}`);
    expect(notice?.join(' ')).toContain('no length measurements');
    expect(notice?.join(' ')).toContain('head/tail line');
  });
});
