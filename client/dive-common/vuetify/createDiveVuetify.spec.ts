import { fromV2VuetifyConfig } from './createDiveVuetify';

describe('fromV2VuetifyConfig', () => {
  it('moves v2 theme colors under `colors` and maps `dark` to defaultTheme', () => {
    expect(fromV2VuetifyConfig({
      theme: {
        dark: false,
        options: { customProperties: true },
        themes: {
          dark: { primary: '#123456', accent: '#abcdef' },
          light: { primary: '#000000' },
        },
      },
      icons: { iconfont: 'mdi' },
    })).toEqual({
      icons: { iconfont: 'mdi' },
      theme: {
        defaultTheme: 'light',
        themes: {
          dark: { colors: { primary: '#123456', accent: '#abcdef' } },
          light: { colors: { primary: '#000000' } },
        },
      },
    });
  });

  it('leaves v4-shaped themes alone', () => {
    const v4 = {
      theme: {
        defaultTheme: 'dark',
        themes: { dark: { dark: true, colors: { primary: '#123456' } } },
      },
    };
    expect(fromV2VuetifyConfig(v4)).toEqual(v4);
  });

  it('returns an empty config for nothing', () => {
    expect(fromV2VuetifyConfig(undefined)).toEqual({});
    expect(fromV2VuetifyConfig({})).toEqual({});
  });
});
