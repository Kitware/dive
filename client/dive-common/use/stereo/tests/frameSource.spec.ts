import { framePixelUrl } from '../frameSource';

describe('framePixelUrl', () => {
  it('leaves an image-sequence frame URL alone', () => {
    expect(framePixelUrl('api/v1/item/abc/download')).toBe('api/v1/item/abc/download');
    expect(framePixelUrl('/api/v1/file/abc/download?contentDisposition=inline'))
      .toBe('/api/v1/file/abc/download?contentDisposition=inline');
  });

  it('asks for a rendered frame instead of the tiled metadata endpoint', () => {
    expect(framePixelUrl('api/v1/item/abc/tiles/internal_metadata'))
      .toBe('api/v1/item/abc/tiles/region?encoding=PNG');
    expect(framePixelUrl('api/v1/item/abc/tiles/internal_metadata?frame=1&encoding=JPEG'))
      .toBe('api/v1/item/abc/tiles/region?frame=1&encoding=PNG');
    expect(framePixelUrl('https://host/api/v1/item/abc/tiles/internal_metadata/'))
      .toBe('https://host/api/v1/item/abc/tiles/region?encoding=PNG');
  });
});
