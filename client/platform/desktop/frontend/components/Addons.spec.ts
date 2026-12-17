// @vitest-environment jsdom
/* eslint-disable vue/one-component-per-file -- lightweight Vuetify test doubles */
import {
  defineComponent, h, PropType, ref,
} from 'vue';
import { mount as vtuMount, toArray } from 'vue-media-annotator/testing/testUtils';
import Addons from './Addons.vue';
import type { AddonCatalog } from '../../addons';

vi.mock('./NavigationBar.vue', () => ({ default: { render: () => null } }));
vi.mock('../store/settings', () => ({
  viamePathValid: ref(true),
}));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
// Addons.vue only listens for `click` on v-btn.
const button = defineComponent({
  props: { disabled: Boolean },
  emits: ['click'],
  setup(props, { slots, emit }) {
    return () => h('button', {
      disabled: props.disabled,
      onClick: (event: MouseEvent) => emit('click', event),
    }, slots.default?.());
  },
});
// Renders its default slot so the page's text is visible to the assertions.
const passthrough = defineComponent({
  setup(_props, { slots }) {
    return () => h('div', slots.default?.());
  },
});
const dialog = defineComponent({
  props: { modelValue: Boolean },
  setup(props, { slots }) {
    return () => (props.modelValue ? h('div', slots.default?.()) : null);
  },
});
const progress = defineComponent({
  props: { modelValue: { type: Number, default: 0 } },
  setup(props, { attrs }) {
    return () => h('progress', { 'aria-label': attrs['aria-label'], value: props.modelValue });
  },
});
const table = defineComponent({
  props: { items: { type: Array as PropType<{ name: string }[]>, default: () => [] } },
  setup(props, { slots }) {
    return () => h('div', props.items.map((item) => h('section', { 'data-addon': item.name }, [
      item.name, slots['item.status']?.({ item }), slots['item.actions']?.({ item }),
    ])));
  },
});
let catalog: AddonCatalog;
let invoke: ReturnType<typeof vi.fn>;
let showOpenDialog: ReturnType<typeof vi.fn>;
beforeEach(() => {
  catalog = {
    installDir: '/opt/viame',
    catalogSource: 'online',
    installerAvailable: true,
    readOnly: false,
    job: null,
    addons: [{
      name: 'FISH', description: 'Fish model', url: 'https://example.test/fish.zip', requires: ['ONNX'], marker: 'models/fish.pt', md5: 'abc', status: 'not installed',
    }],
  };
  invoke = vi.fn(async (channel) => {
    if (channel === 'desktop:addons-install') {
      catalog.job = {
        name: 'FISH', installDir: '/opt/viame', running: true, log: 'Downloading',
      };
    }
    return channel === 'desktop:addons-list' ? structuredClone(catalog) : catalog.job;
  });
  showOpenDialog = vi.fn(async () => ({ canceled: false, filePaths: ['/tmp/pack.zip'] }));
  Object.defineProperty(window, 'diveDesktop', { configurable: true, value: { invoke, showOpenDialog } });
});
function mount() {
  return vtuMount(Addons, {
    global: {
      stubs: {
        'v-btn': button,
        'v-data-table': table,
        'router-link': true,
        'v-main': passthrough,
        'v-container': passthrough,
        'v-alert': passthrough,
        'v-card': passthrough,
        'v-card-title': passthrough,
        'v-card-text': passthrough,
        'v-card-actions': passthrough,
        'v-chip': passthrough,
        'v-dialog': dialog,
        'v-progress-linear': progress,
        'v-icon': true,
        'v-spacer': true,
        'v-text-field': true,
      },
    },
  });
}

it('refreshes filesystem status when the desktop regains focus', async () => {
  const wrapper = mount(); await flush();
  expect(wrapper.text()).toContain('not installed');
  catalog.addons[0].status = 'installed';
  window.dispatchEvent(new Event('focus')); await flush();
  expect(wrapper.text()).toContain('Download and Install');
  wrapper.unmount();
});

it('starts an install and disables further installs while the job runs', async () => {
  const wrapper = mount(); await flush();
  await toArray(wrapper.findAll('button')).find((b) => b.text() === 'Download and Install')!.trigger('click'); await flush();
  expect(invoke).toHaveBeenCalledWith('desktop:addons-install', { name: 'FISH', archive: undefined });
  expect(wrapper.text()).toContain('Installing');
  const installButton = toArray(wrapper.findAll('button')).find((b) => b.text() === 'Download and Install')!;
  expect(installButton.attributes('disabled')).toBeDefined();
  wrapper.unmount();
});

it('passes downloaded ZIPs to the installer', async () => {
  catalog.addons[0].status = 'installed';
  const wrapper = mount(); await flush();
  await toArray(wrapper.findAll('button')).find((b) => b.text() === 'Import Local ZIP')!.trigger('click'); await flush();
  expect(invoke).toHaveBeenCalledWith('desktop:addons-install', { name: 'FISH', archive: '/tmp/pack.zip' });
  wrapper.unmount();
});

it('does not install when the ZIP picker is canceled', async () => {
  showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
  const wrapper = mount(); await flush();
  await toArray(wrapper.findAll('button')).find((b) => b.text() === 'Import Local ZIP')!.trigger('click'); await flush();
  expect(invoke.mock.calls.some(([channel]) => channel === 'desktop:addons-install')).toBe(false);
  wrapper.unmount();
});

it('shows unavailable installer, unknown-status and bundled-catalog explanations', async () => {
  catalog.installerAvailable = false;
  catalog.addons[0].status = 'unknown';
  catalog.catalogSource = 'bundled';
  catalog.catalogNotice = 'GitHub could not be reached.';
  const wrapper = mount(); await flush();
  expect(wrapper.text()).toContain('Update VIAME');
  expect(wrapper.text()).toContain('status is unknown');
  expect(wrapper.text()).toContain('Catalog: bundled with this VIAME installation');
  expect(wrapper.text()).toContain('GitHub could not be reached.');
  expect(toArray(wrapper.findAll('button')).find((b) => b.text() === 'Download and Install')!.attributes('disabled')).toBeDefined();
  wrapper.unmount();
});

it('shows separate download and installation progress with detailed errors', async () => {
  catalog.job = {
    name: 'FISH',
    installDir: '/opt/viame',
    running: true,
    log: '',
    phase: 'download',
    downloadProgress: 37,
  };
  const wrapper = mount(); await flush();
  expect(wrapper.text()).toContain('Download 37%');
  expect(wrapper.find('[aria-label="Download progress"]').attributes('value')).toBe('37');
  catalog.job.phase = 'install';
  catalog.job.downloadProgress = 100;
  catalog.job.installProgress = 62;
  window.dispatchEvent(new Event('focus')); await flush();
  expect(wrapper.text()).toContain('Install 62%');
  catalog.job.running = false;
  catalog.job.error = 'Permission denied while installing this pack.';
  window.dispatchEvent(new Event('focus')); await flush();
  expect(wrapper.text()).toContain('Permission denied while installing this pack.');
  wrapper.unmount();
});

it('omits download progress for an imported archive and explains pending elevation', async () => {
  catalog.job = {
    name: 'FISH', installDir: '/opt/viame', running: true, log: '', phase: 'elevation', localArchive: true,
  };
  const wrapper = mount(); await flush();
  expect(wrapper.find('[aria-label="Download progress"]').exists()).toBe(false);
  expect(wrapper.text()).toContain('Approve the Windows permission prompt');
  wrapper.unmount();
});

it('offers the download as an update when the catalog lists a newer archive', async () => {
  catalog.addons[0].status = 'update available';
  const wrapper = mount(); await flush();
  expect(wrapper.text()).toContain('update available');
  await toArray(wrapper.findAll('button')).find((b) => b.text() === 'Download Update')!.trigger('click'); await flush();
  expect(invoke).toHaveBeenCalledWith('desktop:addons-install', { name: 'FISH', archive: undefined });
  wrapper.unmount();
});
