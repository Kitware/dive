describe('clientSettings hydration', () => {
  it('keeps every type-list switch a reactive key when nothing is stored', async () => {
    localStorage.removeItem('Settings');
    vi.resetModules();

    const { clientSettings } = await import('./settings');

    expect(Object.keys(clientSettings.typeSettings)).toEqual(expect.arrayContaining([
      'showTotalCount', 'showFrameCount', 'filterTypesByFrame',
    ]));
    expect(clientSettings.typeSettings.showTotalCount).toBe(true);
    expect(clientSettings.typeSettings.showFrameCount).toBe(true);
    expect(clientSettings.typeSettings.filterTypesByFrame).toBe(false);
  });

  it('hydrates count switches on unless a stored blob turned one off', async () => {
    localStorage.setItem('Settings', JSON.stringify({
      typeSettings: { trackSortDir: 'count', showTotalCount: false },
    }));
    vi.resetModules();

    const { clientSettings } = await import('./settings');

    expect(clientSettings.typeSettings.showTotalCount).toBe(false);
    expect(clientSettings.typeSettings.showFrameCount).toBe(true);
    expect(clientSettings.typeSettings.trackSortDir).toBe('count');
  });

  it('keeps a stereo method only a server can run for the web client', async () => {
    localStorage.setItem('Settings', JSON.stringify({ stereoSettings: { matchMethod: 'dino' } }));
    vi.resetModules();
    const { clientSettings } = await import('./settings');
    const { stereoMatchMethodsFor } = await import('dive-common/use/stereo/stereoMatcher');

    expect(clientSettings.stereoSettings.matchMethod).toBe('dino');
    expect(stereoMatchMethodsFor(false).map((m) => m.value)).toEqual(['foundation', 'ncc']);
    expect(stereoMatchMethodsFor(false, 'dino').map((m) => m.value)).toContain('dino');

    localStorage.setItem('Settings', JSON.stringify({ stereoSettings: { matchMethod: 'bogus' } }));
    vi.resetModules();
    expect((await import('./settings')).clientSettings.stereoSettings.matchMethod).toBe('foundation');
    localStorage.removeItem('Settings');
  });
});
