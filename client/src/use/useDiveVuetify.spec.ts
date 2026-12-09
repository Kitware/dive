// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file */
import { mount } from 'vue-media-annotator/testing/testUtils';
import { defineComponent, h, nextTick } from 'vue';
import { useTheme } from 'vuetify';
import { VAppBar, VLayout } from 'vuetify/components';
import { useDiveApplication, useDiveDisplay, useDiveTheme } from './useDiveVuetify';

describe('useDiveVuetify', () => {
  it('reads breakpoint, theme and application layout from Vuetify and stays reactive', async () => {
    let changeAccent: (color: string) => void = () => undefined;
    const Probe = defineComponent({
      setup() {
        const theme = useTheme();
        changeAccent = (color) => {
          theme.themes.value.dark.colors.accent = color;
        };
        return { ...useDiveDisplay(), ...useDiveTheme(), ...useDiveApplication() };
      },
      // Render reads the values the way a template would (unwrapped on the proxy).
      render() {
        return h('div', `${typeof this.mdAndDown}|${this.themes.dark.accent}|${this.appTopOffset}`);
      },
    });
    const Host = defineComponent({
      render: () => h(VLayout, null, () => [h(VAppBar, { height: 48 }), h(Probe)]),
    });
    const wrapper = mount(Host);
    expect(wrapper.text()).toMatch(/^boolean\|#[0-9a-fA-F]{6}\|48$/);

    changeAccent('#ffffff');
    await nextTick();
    expect(wrapper.text()).toBe('boolean|#ffffff|48');
  });

  it('reads display and theme without a layout ancestor', () => {
    const Probe = defineComponent({
      setup() {
        useDiveDisplay();
        useDiveTheme();
        return {};
      },
      render: () => h('div'),
    });
    expect(() => mount(Probe)).not.toThrow();
  });

  it('throws outside setup()', () => {
    expect(() => useDiveDisplay()).toThrow(/setup/);
  });
});
