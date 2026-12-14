import { ref } from 'vue';
import { shallowMount, toArray } from 'vue-media-annotator/testing/testUtils';
import { clientSettings } from 'dive-common/store/settings';
import TypeSettingsPanel from './TypeSettingsPanel.vue';

vi.mock('vue-media-annotator/provides', () => ({ useReadOnlyMode: () => ref(false) }));

type PanelProps = {
  allTypes: string[];
  hierarchyActive: boolean;
};

function mountPanel(props: PanelProps) {
  const wrapper = shallowMount(TypeSettingsPanel, {
    props,
    global: {
      renderStubDefaultSlot: true,
      stubs: {
        'v-btn': { template: '<button @click="$emit(\'click\')"><slot /></button>' },
      },
    },
  });
  const setProps = async (next: Partial<PanelProps>) => {
    await wrapper.setProps(next);
  };
  return { wrapper, setProps, panel: wrapper.vm };
}

describe('TypeSettingsPanel hierarchy state', () => {
  afterEach(() => {
    clientSettings.typeSettings.preventCascadeTypes = false;
  });

  it('disables Prevent Cascade with exact help while preserving its saved value', async () => {
    clientSettings.typeSettings.preventCascadeTypes = true;
    const { wrapper, setProps } = mountPanel({ allTypes: ['fish'], hierarchyActive: true });
    const preventSwitch = () => toArray(wrapper.findAll('v-switch-stub')).find(
      (item) => item.attributes('label') === 'Prevent Cascade Types',
    );

    expect(preventSwitch()?.attributes('disabled')).toBe('true');
    expect(wrapper.text()).toContain(
      'Not applicable to hierarchical types; DIVE selects the deepest qualifying type.',
    );
    expect(clientSettings.typeSettings.preventCascadeTypes).toBe(true);

    await setProps({ hierarchyActive: false });
    expect(preventSwitch()?.attributes('disabled')).toBe('false');
    expect(wrapper.text()).not.toContain('Not applicable to hierarchical types');
    expect(clientSettings.typeSettings.preventCascadeTypes).toBe(true);

    await setProps({ hierarchyActive: true });
    expect(preventSwitch()?.attributes('disabled')).toBe('true');
    expect(clientSettings.typeSettings.preventCascadeTypes).toBe(true);
  });

  it('leaves the other type settings enabled', () => {
    const { wrapper } = mountPanel({ allTypes: [], hierarchyActive: true });
    const switches = toArray(wrapper.findAll('v-switch-stub'));
    ['Show Empty', 'Lock Types', 'Filter Types by Frame', 'Show Max Count Button'].forEach(
      (label) => expect(switches.find((item) => item.attributes('label') === label)
        ?.attributes('disabled')).toBeUndefined(),
    );
  });
});

it('closes the settings popup before opening the import dialog', async () => {
  const { wrapper, panel } = mountPanel({ allTypes: [], hierarchyActive: false });
  panel.active = true;
  const add = toArray(wrapper.findAll('button')).find((button) => button.text().includes('Types'));
  if (!add) throw new Error('Import button is missing');
  await add.trigger('click');
  expect(panel.active).toBe(false);
  expect(panel.importDialog).toBe(true);
  wrapper.unmount();
});

it('opens type management from settings and closes the popup', async () => {
  const { wrapper, panel } = mountPanel({ allTypes: [], hierarchyActive: false });
  panel.active = true;
  const manage = toArray(wrapper.findAll('button')).find((button) => button.text().includes('Manage Types'));
  if (!manage) throw new Error('Manage Types button is missing');
  await manage.trigger('click');
  expect(panel.active).toBe(false);
  expect(panel.manageDialog).toBe(true);
  wrapper.unmount();
});
