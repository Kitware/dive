import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import RegistrationFrameList, { FrameRow } from './RegistrationFrameList.vue';

function row(enabled: boolean): FrameRow {
  return {
    frame: 0,
    displayFrame: 0,
    imageA: 'a.jpg',
    imageB: 'b.jpg',
    enabled,
    source: 'manual',
    count: 8,
    rmsPx: 0.5,
    skipped: null,
    current: false,
  };
}

describe('RegistrationFrameList', () => {
  it.each([true, false])('shows enabled=%s and toggles to the opposite', async (enabled) => {
    const wrapper = mount(RegistrationFrameList, { props: { rows: [row(enabled)] } });
    const box = wrapper.find<HTMLInputElement>('input[type="checkbox"]');
    expect(box.element.checked).toBe(enabled);
    await box.setValue(!enabled);
    expect(wrapper.emitted('toggle')?.[0]?.[1]).toBe(!enabled);
  });
});
