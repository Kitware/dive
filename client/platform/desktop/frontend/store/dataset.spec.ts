const cached = { id: 'cached', name: 'cached', accessedAt: '2026-01-01' };
let discover: ReturnType<typeof vi.fn>;

async function loadStore() {
  vi.resetModules();
  vi.doMock('platform/desktop/frontend/ipc', () => ({ invoke: discover, send: vi.fn() }));
  vi.doMock('./settings', () => ({ initializedSettings: Promise.resolve() }));
  return import('./dataset');
}

beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: { getItem: () => JSON.stringify([cached]), setItem: vi.fn() },
  });
});

afterEach(() => {
  vi.doUnmock('platform/desktop/frontend/ipc');
  vi.doUnmock('./settings');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('desktop dataset store', () => {
  it('still loads the cached list when the data folder cannot be scanned', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    discover = vi.fn().mockRejectedValue(new Error('EACCES'));
    const store = await loadStore();
    await store.load();
    expect(store.recents.value.map(({ id }) => id)).toEqual(['cached']);
    expect(error).toHaveBeenCalled();
  });

  it('drops cached datasets that a successful scan no longer finds', async () => {
    discover = vi.fn().mockResolvedValue([]);
    const store = await loadStore();
    await store.load();
    expect(store.recents.value).toEqual([]);
  });
});
