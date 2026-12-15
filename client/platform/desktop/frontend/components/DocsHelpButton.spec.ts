// @vitest-environment jsdom
import { mount } from 'vue-media-annotator/testing/testUtils';
import { QueryDocs } from 'dive-common/docsLinks';
import { openLink } from '../api';
import DocsHelpButton from './DocsHelpButton.vue';

vi.mock('../api', () => ({ openLink: vi.fn() }));

it('opens its page of the user guide in the system browser', async () => {
  const wrapper = mount(DocsHelpButton, {
    props: { href: QueryDocs.textQueries, title: 'Text query help' },
    global: { stubs: { 'v-btn': { template: '<button @click="$emit(\'click\')"><slot /></button>' }, 'v-icon': true } },
  });
  expect(wrapper.attributes('title')).toBe('Text query help');
  await wrapper.trigger('click');
  expect(openLink).toHaveBeenCalledWith('https://kitware.github.io/dive/Query/#text-queries');
});
