import { markRaw } from 'vue';
import { mount } from 'vue-media-annotator/testing/testUtils';
import EditorMenu from './EditorMenu.vue';
import SegmentationPointClick from '../recipes/segmentationpointclick';

const USAGE = 'Left click: positive point. Esc to cancel. Middle click or shift+click for negative.';
const BUSY = 'Computing segmentation… Press Esc to cancel.';

function mountWithSegmentation(editingMode: false | 'Point' = false) {
  const recipe = new SegmentationPointClick();
  recipe.active.value = true;
  const wrapper = mount(EditorMenu, {
    props: {
      editingTrack: false,
      editingMode,
      editingDetails: 'disabled',
      visibleModes: ['rectangle'],
      recipes: [markRaw(recipe)],
    },
    global: {
      directives: { mousetrap: () => {} },
    },
  });
  return { wrapper, recipe };
}

describe('point segmentation hint', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('keeps the usage hint through a quick predict', async () => {
    const { wrapper, recipe } = mountWithSegmentation();
    expect(wrapper.text()).toContain(USAGE);
    recipe.predicting.value = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain(USAGE);
    expect(wrapper.text()).not.toContain(BUSY);
    recipe.predicting.value = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(wrapper.text()).toContain(USAGE);
    wrapper.unmount();
  });

  it('shows the busy hint once a predict runs past half a second', async () => {
    const { wrapper, recipe } = mountWithSegmentation();
    recipe.predicting.value = true;
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.text()).toContain(BUSY);
    recipe.predicting.value = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain(USAGE);
    wrapper.unmount();
  });
});

it('emits confirm-segmentation from the Confirm button, which waits for a running predict', async () => {
  const { wrapper, recipe } = mountWithSegmentation('Point');
  const button = wrapper.find('[data-testid="editbar-segmentation-confirm"]');
  recipe.predicting.value = true;
  await wrapper.vm.$nextTick();
  expect(button.attributes('disabled')).toBeDefined();
  recipe.predicting.value = false;
  await wrapper.vm.$nextTick();
  await button.trigger('click');
  expect(wrapper.emitted('confirm-segmentation')).toHaveLength(1);
  wrapper.unmount();
});
