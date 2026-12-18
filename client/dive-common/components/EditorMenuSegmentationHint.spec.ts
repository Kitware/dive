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

it('enables Confirm only once there is a segment to keep and no predict is running', async () => {
  const { wrapper, recipe } = mountWithSegmentation('Point');
  const button = wrapper.find('[data-testid="editbar-segmentation-confirm"]');
  expect(button.attributes('disabled')).toBeDefined();
  const polygon: [number, number][] = [[0, 0], [10, 0], [10, 10]];
  recipe.initialize({
    predictFn: async () => ({ success: true, polygon, bounds: [0, 0, 10, 10] }),
    getImagePath: () => 'image.png',
  });
  const click: GeoJSON.Feature<GeoJSON.Point> = {
    type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [5, 5] },
  };
  recipe.update('editing', 0, {} as never, [click]);
  await vi.waitFor(() => expect(recipe.hasPendingPrediction()).toBe(true));
  await wrapper.vm.$nextTick();
  expect(button.attributes('disabled')).toBeUndefined();
  recipe.predicting.value = true;
  await wrapper.vm.$nextTick();
  expect(button.attributes('disabled')).toBeDefined();
  recipe.predicting.value = false;
  await wrapper.vm.$nextTick();
  await button.trigger('click');
  expect(wrapper.emitted('confirm-segmentation')).toHaveLength(1);
  recipe.resetPoints();
  await wrapper.vm.$nextTick();
  expect(button.attributes('disabled')).toBeDefined();
  wrapper.unmount();
});

it.each(['true', 'false'])('puts extra annotation tools right after the tool buttons (expanded: %s)', (expanded) => {
  localStorage.setItem('editorMenu.editButtonsExpanded', expanded);
  const wrapper = mount(EditorMenu, {
    props: {
      editingTrack: false, editingMode: false, editingDetails: 'disabled', visibleModes: ['rectangle'], recipes: [],
    },
    slots: { 'annotation-tools': '<button data-testid="extra-tool" />' },
    global: { directives: { mousetrap: () => {} } },
  });
  expect(wrapper.findAll('[data-testid="extra-tool"]')).toHaveLength(1);
  expect(wrapper.find('[data-testid="editbar-edit-buttons"] + [data-testid="extra-tool"]').exists()).toBe(true);
  wrapper.unmount();
  localStorage.removeItem('editorMenu.editButtonsExpanded');
});

describe('segment ahead on the wand', () => {
  type Availability = { ready: boolean; reason: string } | null;
  function mountWand(segmentAhead: Availability, segmentGap: Availability = null) {
    const recipe = new SegmentationPointClick();
    recipe.active.value = true;
    recipe.toggleable.value = true;
    return mount(EditorMenu, {
      props: {
        editingTrack: true,
        editingMode: 'Point',
        editingDetails: 'Editing',
        visibleModes: ['rectangle'],
        recipes: [markRaw(recipe)],
        segmentAhead,
        segmentGap,
      },
      global: { directives: { mousetrap: () => {} } },
    });
  }

  it('marks the wand only when segmenting ahead or a gap can run', () => {
    const ready = { ready: true, reason: '' };
    const busy = { ready: false, reason: 'Busy' };
    ([
      [ready, null, true],
      [busy, null, false],
      [null, null, false],
      [null, ready, true],
      [busy, busy, false],
    ] as [Availability, Availability, boolean][]).forEach(([segmentAhead, segmentGap, marked]) => {
      const wrapper = mountWand(segmentAhead, segmentGap);
      expect(wrapper.find('[data-testid="segment-tools-badge"]').exists()).toBe(marked);
      wrapper.unmount();
    });
  });
});
