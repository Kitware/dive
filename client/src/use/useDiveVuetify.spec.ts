// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file */
import { mount } from 'vue-media-annotator/testing/testUtils';
import Vue, { defineComponent } from 'vue';
import { useDiveApplication, useDiveDisplay, useDiveTheme } from './useDiveVuetify';

function mountWith($vuetify: unknown) {
  const Probe = defineComponent({
    setup() {
      return { ...useDiveDisplay(), ...useDiveTheme(), ...useDiveApplication() };
    },
    // Render reads the values the way a template would (unwrapped on the proxy).
    render(h) {
      return h('div', `${this.mdAndDown}|${this.themes.dark.accent}|${this.appTopOffset}`);
    },
  });
  return mount(Probe, { global: { mocks: { $vuetify } } });
}

describe('useDiveVuetify', () => {
  it('reads breakpoint, theme and application from $vuetify and stays reactive', async () => {
    const $vuetify = Vue.observable({
      breakpoint: { mdAndDown: false },
      theme: { themes: { dark: { accent: '#80c6e8' }, light: {} } },
      application: { top: 0, bar: 48 },
    });
    const wrapper = mountWith($vuetify);
    expect(wrapper.text()).toBe('false|#80c6e8|48');

    $vuetify.breakpoint.mdAndDown = true;
    $vuetify.theme.themes.dark.accent = '#ffffff';
    $vuetify.application.top = 24;
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toBe('true|#ffffff|72');
  });

  it('does not touch $vuetify until a value is read', () => {
    const Probe = defineComponent({
      setup() {
        useDiveDisplay();
        useDiveTheme();
        useDiveApplication();
        return {};
      },
      render: (h) => h('div'),
    });
    expect(() => mount(Probe)).not.toThrow();
  });

  it('throws outside setup()', () => {
    expect(() => useDiveDisplay()).toThrow(/setup/);
  });
});
