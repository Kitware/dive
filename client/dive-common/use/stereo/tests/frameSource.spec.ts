import { isTiledFrameUrl, MAX_TILED_FRAME_PIXELS, tiledFramePixelUrl } from '../frameSource';

describe('isTiledFrameUrl', () => {
  it('tells tiled metadata endpoints from direct image URLs', () => {
    expect(isTiledFrameUrl('api/v1/item/abc/tiles/internal_metadata')).toBe(true);
    expect(isTiledFrameUrl('https://host/api/v1/item/abc/tiles/internal_metadata/?frame=1')).toBe(true);
    expect(isTiledFrameUrl('api/v1/item/abc/download')).toBe(false);
    expect(isTiledFrameUrl('/api/v1/file/abc/download?name=/tiles/internal_metadata')).toBe(false);
  });
});

describe('tiledFramePixelUrl', () => {
  const rgb8 = { sizeX: 512, sizeY: 256, dtype: 'uint8' };

  it('asks for the whole rendered frame instead of the metadata', () => {
    expect(tiledFramePixelUrl('api/v1/item/abc/tiles/internal_metadata', rgb8))
      .toBe('api/v1/item/abc/tiles/region?encoding=PNG');
    expect(tiledFramePixelUrl('api/v1/item/abc/tiles/internal_metadata?frame=1&encoding=JPEG', rgb8))
      .toBe('api/v1/item/abc/tiles/region?frame=1&encoding=PNG');
    expect(tiledFramePixelUrl('https://host/api/v1/item/abc/tiles/internal_metadata/', rgb8))
      .toBe('https://host/api/v1/item/abc/tiles/region?encoding=PNG');
  });

  it('stretches frames deeper than 8 bits, and leaves an unknown depth alone', () => {
    const styleFor = (dtype?: string) => {
      const url = tiledFramePixelUrl('api/v1/item/abc/tiles/internal_metadata', { ...rgb8, dtype });
      return new URLSearchParams(url.split('?')[1]).get('style');
    };
    expect(JSON.parse(styleFor('uint16') as string)).toEqual({ bands: [{ min: 'min:0.01', max: 'max:0.01' }] });
    expect(styleFor('float32')).not.toBeNull();
    expect(styleFor('uint8')).toBeNull();
    expect(styleFor(undefined)).toBeNull();
  });

  it('refuses a frame over the size limit', () => {
    const url = 'api/v1/item/abc/tiles/internal_metadata';
    expect(() => tiledFramePixelUrl(url, { sizeX: MAX_TILED_FRAME_PIXELS, sizeY: 1 })).not.toThrow();
    expect(() => tiledFramePixelUrl(url, { sizeX: 12967, sizeY: 9609 })).toThrow('too large');
  });
});
