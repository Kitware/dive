import type { Settings } from 'platform/desktop/constants';

const defaults = {
  version: 1,
  viamePath: '/opt/viame',
  dataPath: '/data',
  readonlyMode: false,
  overrides: {},
} as unknown as Settings;

type Pending = { resolve: (value: unknown) => void };
let invoke: ReturnType<typeof vi.fn>;
let pendingValidations: Pending[];
let validPaths: Set<string>;
let versions: Record<string, string | null>;

function deferValidation() {
  invoke.mockImplementation((channel: string, s: Settings) => {
    if (channel === 'default-settings') return Promise.resolve({ ...defaults });
    if (channel === 'validate-settings') {
      return new Promise((resolve) => { pendingValidations.push({ resolve }); });
    }
    if (channel === 'desktop:get-viame-version') return Promise.resolve(versions[s.viamePath] ?? null);
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  vi.resetModules();
  pendingValidations = [];
  validPaths = new Set(['/opt/viame']);
  versions = { '/opt/viame': '0.23.6', '/opt/viame-new': '0.24.0' };
  invoke = vi.fn((channel: string, s: Settings) => {
    if (channel === 'default-settings') return Promise.resolve({ ...defaults });
    if (channel === 'validate-settings') {
      return Promise.resolve(validPaths.has(s.viamePath) ? true : `${s.viamePath} does not exist`);
    }
    if (channel === 'desktop:get-viame-version') return Promise.resolve(versions[s.viamePath] ?? null);
    return Promise.resolve(undefined);
  });
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    navigator: { userAgent: '' },
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
    },
    diveDesktop: {
      invoke,
      send: vi.fn(),
      getAppVersionSync: () => '1.2.3',
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('viameVersion', () => {
  it('is fetched for a valid install at startup', async () => {
    const store = await import('./settings');
    await store.initializedSettings;
    expect(store.viamePathValid.value).toBe(true);
    expect(store.viameVersion.value).toBe('0.23.6');
    expect(invoke).toHaveBeenCalledWith('desktop:get-viame-version', expect.objectContaining({ viamePath: '/opt/viame' }));
  });

  it('is cleared and not fetched when the path stops validating', async () => {
    const store = await import('./settings');
    await store.initializedSettings;
    invoke.mockClear();
    const result = await store.updateSettings({ ...defaults, viamePath: '/missing' });
    expect(result).toBe('/missing does not exist');
    expect(store.viamePathValid.value).toBe(false);
    expect(store.viameVersion.value).toBeNull();
    expect(invoke).not.toHaveBeenCalledWith('desktop:get-viame-version', expect.anything());
  });

  it('keeps the newest result when an older check finishes last', async () => {
    const store = await import('./settings');
    await store.initializedSettings;
    deferValidation();
    validPaths.add('/opt/viame-new');
    const older = store.updateSettings({ ...defaults, viamePath: '/opt/viame' });
    const newer = store.updateSettings({ ...defaults, viamePath: '/opt/viame-new' });
    await vi.waitFor(() => expect(pendingValidations).toHaveLength(2));
    pendingValidations[1].resolve(true);
    await newer;
    pendingValidations[0].resolve(true);
    await older;
    expect(store.viameVersion.value).toBe('0.24.0');
  });
});
