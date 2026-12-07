import { test } from '../lib/fixture';
import { clickAndPark } from '../lib/helpers';
import { loggedInRoutes, ids } from '../fixtures/web';

/** The rest of the web-girder pages, plus data-browser dialogs and menus. */
test.describe('web-girder pages', () => {
  const pages: [string, string, string][] = [
    // [scenario, route, text to wait for]
    ['shared', '/#/shared', 'No datasets have been shared with you yet.'],
    ['summary', '/#/summary', 'Number of Datasets'],
    ['trained-models', '/#/trained-models', 'Trained Models'],
    ['review', '/#/review', 'Selected datasets (0)'],
    ['scoring', '/#/scoring', 'Previous runs'],
  ];
  pages.forEach(([name, route, text]) => {
    test(name, async ({ page, parity }) => {
      await parity.mock(loggedInRoutes);
      await page.goto(route);
      await page.getByText(text).first().waitFor();
      await parity.capture('default');
    });
  });

  test('admin', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto('/#/admin');
    await page.getByRole('tab', { name: 'Recents' }).waitFor();
    await parity.capture('recents');
    for (const tab of ['Users', 'Jobs', 'Addons', 'Branding', 'Update']) {
      // .last(): the app bar also has a "Jobs" tab; the admin tabs come after it.
      await clickAndPark(page.getByRole('tab', { name: tab, exact: true }).last());
      await parity.capture(tab.toLowerCase());
    }
  });

  test('scoring-new-run', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto('/#/scoring');
    await clickAndPark(page.getByRole('tab', { name: 'New run' }));
    await parity.capture('default');
  });
});

test.describe('data browser menus and dialogs', () => {
  async function selectFirstDataset(page: import('@playwright/test').Page) {
    await page.goto(`/#/folder/${ids.home}`);
    await page.getByText('reef-video-01').first().waitFor();
    // Row 2 = reef-video-01 (row 1 is the plain folder). Click its checkbox cell.
    await page.locator('table tbody tr').nth(1).locator('td').first()
      .click();
    await page.mouse.move(1, 1);
  }

  test('data-browser-run-pipeline', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await selectFirstDataset(page);
    await clickAndPark(page.getByRole('button', { name: /Run pipeline/i }).first());
    await parity.capture('menu-open');
  });

  test('data-browser-run-training', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await selectFirstDataset(page);
    await clickAndPark(page.getByRole('button', { name: /Run Training/i }).first());
    await parity.capture('menu-open');
  });

  test('data-browser-upload', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto(`/#/folder/${ids.home}`);
    await page.getByText('reef-video-01').first().waitFor();
    await clickAndPark(page.getByText('Upload', { exact: true }).first());
    await parity.capture('dialog-open');
  });

  test('data-browser-new-folder', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto(`/#/folder/${ids.home}`);
    await page.getByText('reef-video-01').first().waitFor();
    await clickAndPark(page.getByText('New Folder', { exact: true }).first());
    await parity.capture('dialog-open');
  });

  test('data-browser-subfolder', async ({ page, parity }) => {
    await parity.mock(loggedInRoutes);
    await page.goto(`/#/folder/${ids.survey}`);
    await page.waitForLoadState('networkidle');
    await parity.capture('empty-folder');
  });
});
