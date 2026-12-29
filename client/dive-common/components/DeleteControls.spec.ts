import { shallowMount } from 'vue-media-annotator/testing/testUtils';
import DeleteControls from './DeleteControls.vue';

function mountControls(selectedPointCount: number, selectedFeatureHandle = -1) {
  return shallowMount(DeleteControls, {
    props: { editingMode: 'Polygon', selectedFeatureHandle, selectedPointCount },
  });
}

it.each([[1, '1 pt'], [14, '14 pts']])('deletes %i lassoed points together', (count, label) => {
  const wrapper = mountControls(count);
  const vm = wrapper.vm as unknown as InstanceType<typeof DeleteControls>;
  expect(vm.pointsLabel).toBe(label);
  vm.deleteSelected();
  expect(wrapper.emitted('delete-point')).toHaveLength(1);
  expect(wrapper.emitted('delete-annotation')).toBeUndefined();
});

it('deletes the whole polygon when no point is selected', () => {
  const wrapper = mountControls(0);
  (wrapper.vm as unknown as InstanceType<typeof DeleteControls>).deleteSelected();
  expect(wrapper.emitted('delete-annotation')).toHaveLength(1);
});
