import { flushPromises, mount } from '@vue/test-utils';
import { VApp } from 'vuetify/components';
import { h } from 'vue';
import {
  afterEach, describe, expect, it,
} from 'vitest';
import AutoRegisterDialog from './AutoRegisterDialog.vue';

describe('AutoRegisterDialog', () => {
  beforeAll(() => vi.stubGlobal('visualViewport', new EventTarget()));
  afterEach(() => { document.body.innerHTML = ''; });

  it.each([['500', 50], ['-3', 1], ['0', 1], ['', 12], ['20', 20]])('runs frames "%s" as %s', async (typed, expected) => {
    const wrapper = mount(VApp, {
      attachTo: document.body,
      slots: { default: () => h(AutoRegisterDialog, { modelValue: true, cameraCount: 3 }) },
    });
    await flushPromises();
    const dialog = wrapper.findComponent(AutoRegisterDialog);
    const input = document.querySelector<HTMLInputElement>('input[type="number"]')!;
    input.value = typed;
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Run'))!.click();
    expect(dialog.emitted('run')?.[0]?.[0]).toMatchObject({ frames: expected });
    wrapper.unmount();
  });
});
