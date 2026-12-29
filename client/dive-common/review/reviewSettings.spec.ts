import { describe, expect, it } from 'vitest';
import { normalizeReviewSettings } from './reviewSettings';

describe('normalizeReviewSettings', () => {
  it('defaults activate on hover and clamps playback fps', () => {
    expect(normalizeReviewSettings({ activateOnHover: true, playbackFps: 1, typeSort: 'count' })).toEqual({
      activateOnHover: true,
      playbackFps: 1,
      typeSort: 'count',
    });
    expect(normalizeReviewSettings({ activateOnHover: false, playbackFps: 4.6, typeSort: 'count' })).toEqual({
      activateOnHover: false,
      playbackFps: 5,
      typeSort: 'count',
    });
    expect(normalizeReviewSettings({ activateOnHover: undefined as unknown as boolean, playbackFps: 120, typeSort: 'count' })).toEqual({
      activateOnHover: true,
      playbackFps: 60,
      typeSort: 'count',
    });
    expect(normalizeReviewSettings({ activateOnHover: true, playbackFps: Number.NaN, typeSort: 'count' })).toEqual({
      activateOnHover: true,
      playbackFps: 1,
      typeSort: 'count',
    });
  });

  it('keeps the type sort, falling back to count', () => {
    const settings = { activateOnHover: true, playbackFps: 1 };
    expect(normalizeReviewSettings({ ...settings, typeSort: 'name' }).typeSort).toBe('name');
    expect(normalizeReviewSettings({ ...settings, typeSort: 'other' as never }).typeSort).toBe('count');
  });
});
