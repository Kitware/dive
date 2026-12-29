import { mount } from 'vue-media-annotator/testing/testUtils';
import Track3dViewerToggle from './Track3dViewerToggle.vue';

beforeAll(() => vi.stubGlobal('visualViewport', new EventTarget()));
afterAll(() => vi.unstubAllGlobals());

const item = (layout: string) => document.querySelector<HTMLElement>(
  `[data-testid="track-3d-viewer-layout-${layout}"]`,
);

async function mountOpen(multiCamera: boolean) {
  const wrapper = mount(Track3dViewerToggle, {
    props: { modelValue: false, layout: 'above', multiCamera },
    attachTo: document.body,
  });
  await wrapper.find('[data-testid="annotator-track-3d-viewer-layout"]').trigger('click');
  await vi.waitFor(() => expect(item('above')).not.toBeNull());
  return wrapper;
}

it('toggles the viewer without touching the layout', async () => {
  const wrapper = mount(Track3dViewerToggle, {
    props: { modelValue: true, layout: 'selected', multiCamera: true },
  });
  await wrapper.find('[data-testid="annotator-track-3d-viewer-toggle"]').trigger('click');
  expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
  expect(wrapper.emitted('update:layout')).toBeUndefined();
  wrapper.unmount();
});

it('opens the viewer in the chosen layout', async () => {
  const wrapper = await mountOpen(true);
  item('selected')!.click();
  expect(wrapper.emitted('update:layout')).toEqual([['selected']]);
  expect(wrapper.emitted('update:modelValue')).toEqual([[true]]);
  wrapper.unmount();
});

it('offers the one-camera layout only with several cameras', async () => {
  const wrapper = await mountOpen(false);
  expect(item('beside')).not.toBeNull();
  expect(item('selected')).toBeNull();
  wrapper.unmount();
});
