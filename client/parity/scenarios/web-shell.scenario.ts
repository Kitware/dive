import { test } from '../lib/fixture';
import { anonymousRoutes, loggedInRoutes, ids } from '../fixtures/web';

/**
 * Web-girder shell: login dialog and the data browser.
 * These exercise v-app/v-app-bar/v-dialog/v-alert/v-tabs/v-data-table, i.e. the
 * Vuetify components whose defaults change most between 2 and 3.
 */
test.describe('web-girder shell', () => {
  test('login', async ({ page, parity }) => {
    await parity.mock(anonymousRoutes);
    await page.goto('/#/login');
    await page.locator('.v-dialog').first().waitFor({ state: 'visible' });
    await parity.capture('login-dialog');
  });

  test('data-browser', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto(`/#/folder/${ids.home}`);
    await page.getByText('reef-video-01').first().waitFor({ state: 'visible' });
    await parity.capture('home-folder');

    // Same view with a row selected: action buttons enable, row highlight renders.
    const firstCheckbox = page.locator('table tbody tr').first().locator('.v-simple-checkbox, .v-selection-control, [role="checkbox"]').first();
    if (await firstCheckbox.count()) {
      await firstCheckbox.click({ force: true });
      await parity.capture('home-folder-row-selected');
    }
  });

  test('jobs', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto('/#/jobs');
    await page.waitForLoadState('networkidle');
    await parity.capture('jobs-empty');
  });
});
