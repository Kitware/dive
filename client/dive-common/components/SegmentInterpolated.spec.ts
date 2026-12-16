import { mount, shallowMount } from 'vue-media-annotator/testing/testUtils';
import { recordSegmentationTime, resetSegmentationTimes } from 'dive-common/use/segmentation/segmentationTiming';
import SegmentInterpolated from './SegmentInterpolated.vue';

function mountButton(props = {}) {
  const wrapper = shallowMount(SegmentInterpolated, {
    props: {
      range: [10, 20], mask: true, points: false, ...props,
    },
  });
  return { wrapper, vm: wrapper.vm as unknown as InstanceType<typeof SegmentInterpolated> };
}

afterEach(resetSegmentationTimes);

it('starts only after confirmation, with the frame count and estimate for the chosen step', () => {
  const { wrapper, vm } = mountButton();
  vm.show();
  expect(wrapper.emitted('start')).toBeUndefined();
  expect(vm.frameCount).toBe(9);
  expect(vm.estimate).toBeNull();
  [0, 60000].forEach(recordSegmentationTime);
  expect(vm.estimate).toBe('about 9 min');
  vm.step = 5;
  expect(vm.frameCount).toBe(1);
  vm.start();
  expect(wrapper.emitted('start')).toEqual([[{ range: [10, 20], step: 5 }]]);
  expect(vm.open).toBe(false);
  wrapper.unmount();
});

it('refuses a step that is not a whole number within the gap', () => {
  const { wrapper, vm } = mountButton();
  vm.show();
  [0, 1.5, 10, NaN].forEach((step) => {
    vm.step = step;
    expect(vm.validStep).toBe(false);
    vm.start();
  });
  expect(wrapper.emitted('start')).toBeUndefined();
  wrapper.unmount();
});

it('does not open when the frames cannot be segmented, and closes when the gap changes', async () => {
  const blocked = mountButton({ unavailable: 'Not in the browser' });
  blocked.vm.show();
  expect(blocked.vm.open).toBe(false);
  expect(blocked.vm.title).toBe('Not in the browser');
  blocked.wrapper.unmount();
  const { wrapper, vm } = mountButton();
  vm.show();
  await wrapper.setProps({ range: [10, 15] });
  expect(vm.open).toBe(false);
  wrapper.unmount();
});

it('shows only where there is a gap, disabled with the reason when it cannot be segmented', async () => {
  const wrapper = mount(SegmentInterpolated, {
    props: {
      range: null, mask: true, points: false, unavailable: 'Not in the browser.',
    },
  });
  expect(wrapper.find('[data-testid="segment-interpolated-btn"]').exists()).toBe(false);
  await wrapper.setProps({ range: [0, 5] });
  const button = wrapper.find('[data-testid="segment-interpolated-btn"]');
  expect(button.attributes('disabled')).toBeDefined();
  expect(wrapper.find('[title="Not in the browser."]').exists()).toBe(true);
  wrapper.unmount();
});

it('offers to unlock the view while following, and to follow again after', async () => {
  const wrapper = mount(SegmentInterpolated, {
    props: {
      range: [0, 5], mask: true, points: false, progress: { done: 1, total: 4, remainingMs: null }, following: true,
    },
  });
  const button = wrapper.find('[data-testid="segment-interpolated-follow"]');
  expect(button.text()).toContain('Unlock view');
  await button.trigger('click');
  expect(wrapper.emitted('toggle-follow')).toHaveLength(1);
  await wrapper.setProps({ following: false });
  expect(button.text()).toContain('Follow');
  wrapper.unmount();
});
