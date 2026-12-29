import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import { recordSegmentationTime, resetSegmentationTimes } from 'dive-common/use/segmentation/segmentationTiming';
import SegmentAhead from './SegmentAhead.vue';

function mountButton(props = {}) {
  const wrapper = shallowMount(SegmentAhead, {
    props: {
      startFrame: 10, lastFrame: 500, mask: true, points: false, ...props,
    },
  });
  return { wrapper, vm: wrapper.vm as unknown as InstanceType<typeof SegmentAhead> };
}

afterEach(resetSegmentationTimes);

it('starts only after confirmation, with the chosen end, step and delay', () => {
  const { wrapper, vm } = mountButton();
  vm.show();
  expect(vm.end).toBe(110);
  expect(vm.frameCount).toBe(100);
  vm.end = 30;
  vm.step = 5;
  vm.delaySeconds = 1.5;
  expect(vm.frameCount).toBe(4);
  [0, 60000].forEach(recordSegmentationTime);
  expect(vm.estimate).toBe('about 4 min');
  expect(wrapper.emitted('start')).toBeUndefined();
  vm.confirm();
  expect(wrapper.emitted('start')).toEqual([[{
    start: 10, end: 30, step: 5, delayMs: 1500,
  }]]);
  expect(vm.open).toBe(false);
  wrapper.unmount();
});

it('refuses an end outside the dataset or before the start, and a negative delay', () => {
  const { wrapper, vm } = mountButton();
  vm.show();
  [10, 5, 501, 12.5].forEach((end) => {
    vm.end = end;
    expect(vm.validEnd).toBe(false);
    vm.confirm();
  });
  vm.end = 20;
  vm.delaySeconds = -1;
  vm.confirm();
  expect(wrapper.emitted('start')).toBeUndefined();
  wrapper.unmount();
});

it('previews the end frame from the given image, or in the player', () => {
  const framePreview = vi.fn((frame: number) => ({ kind: 'image' as const, url: `frame-${frame}.png` }));
  const { wrapper, vm } = mountButton({ framePreview });
  vm.show();
  vm.end = 42;
  expect(vm.preview).toEqual({ kind: 'image', url: 'frame-42.png' });
  vm.peek();
  expect(vm.open).toBe(false);
  expect(vm.peeking).toBe(true);
  expect(wrapper.emitted('seek')).toEqual([[42]]);
  vm.backFromPeek();
  expect(vm.open).toBe(true);
  expect(wrapper.emitted('seek')).toEqual([[42], [10]]);
  wrapper.unmount();
});

it('does not open when it cannot run', () => {
  const { wrapper, vm } = mountButton({ unavailable: 'Not in the browser' });
  vm.show();
  expect(vm.open).toBe(false);
  wrapper.unmount();
});
