import { h, type ComponentPublicInstance } from 'vue';
import { mount } from 'vue-media-annotator/testing/testUtils';
import DescribedSelectItem from './DescribedSelectItem.vue';

describe('DescribedSelectItem', () => {
  // A v-select hands each option a ref and sizes its virtual list from the
  // element behind it. If that isn't the row, later options can't be reached.
  it('resolves the ref a select passes to the option row', () => {
    let option: ComponentPublicInstance | null = null;
    const wrapper = mount({
      render: () => h(DescribedSelectItem, {
        ref: (el: unknown) => { option = el as ComponentPublicInstance; },
        title: 'config.conf',
        description: 'What the config trains',
      }, () => 'config'),
    });

    const rows = wrapper.findAll('.v-list-item');
    expect(rows).toHaveLength(1);
    expect(option!.$el).toBe(rows[0].element);
    // The slot's label replaces the raw title from the select's item props
    expect(rows[0].text()).toBe('config');
  });
});
