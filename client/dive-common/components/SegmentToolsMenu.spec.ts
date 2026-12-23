import { mount } from 'vue-media-annotator/testing/testUtils';
import SegmentToolsMenu from './SegmentToolsMenu.vue';

it('offers each run that applies, as buttons that emit when ready', async () => {
  const wrapper = mount(SegmentToolsMenu, {
    props: {
      segmentGap: { ready: true, reason: '', description: 'Segment the 9 interpolated frame(s) between keyframes 10 and 20' },
      segmentAhead: { ready: false, reason: 'Wait for "Segment gap" to finish, or cancel it.' },
    },
  });
  const gap = wrapper.find('[data-testid="segment-gap-menu-item"]');
  const ahead = wrapper.find('[data-testid="segment-ahead-menu-item"]');
  expect(gap.text()).toContain('between keyframes 10 and 20');
  expect(ahead.attributes('disabled')).toBeDefined();
  expect(ahead.text()).toContain('Wait for "Segment gap"');
  await gap.trigger('click');
  await ahead.trigger('click');
  expect(wrapper.emitted('segment-gap')).toHaveLength(1);
  expect(wrapper.emitted('segment-ahead')).toBeUndefined();
  wrapper.unmount();
});

it('shows nothing when neither run applies', () => {
  const wrapper = mount(SegmentToolsMenu, { props: { segmentGap: null, segmentAhead: null } });
  expect(wrapper.find('[data-testid="segment-tools-menu"]').exists()).toBe(false);
  wrapper.unmount();
});
