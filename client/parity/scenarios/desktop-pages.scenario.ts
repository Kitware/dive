import { test } from '../lib/fixture';
import { clickAndPark } from '../lib/helpers';
import { openDesktop } from '../fixtures/desktop';

/**
 * Desktop (Electron) renderer pages. The renderer runs in the same headless Chrome as the
 * web scenarios, with the preload bridge and local server mocked (lib/desktopBridge.ts).
 */
test.describe('desktop pages', () => {
  const pages: [string, string, string][] = [
    // [scenario, route, text to wait for]
    ['desktop-settings', 'settings', 'Synchronize Recents'],
    ['desktop-addons', 'addons', 'Default Fish Models'],
    ['desktop-training', 'training', 'Training configuration'],
    ['desktop-models', 'models', 'Trained Models'],
    ['desktop-query', 'query', 'Build index'],
    ['desktop-review', 'review', 'Selected datasets (0)'],
    ['desktop-scoring', 'scoring', 'Previous runs'],
  ];
  pages.forEach(([name, route, text]) => {
    test(name, async ({ page, parity }) => {
      await openDesktop(page, parity, route);
      await page.getByText(text).first().waitFor();
      await parity.capture('default');
    });
  });

  test('desktop-recent', async ({ page, parity }) => {
    await openDesktop(page, parity, 'recent');
    await page.getByText('reef_video_01').first().waitFor();
    await parity.capture('default');

    // Row checkbox: bulk action buttons appear.
    await page.locator('table tbody tr').first().locator('td').first()
      .click();
    await page.mouse.move(1, 1);
    await parity.capture('row-selected');
  });

  // The three import buttons are split buttons; the caret opens a menu of variants.
  ['Bulk Import', 'Open Image Sequence', 'Open Video'].forEach((label, i) => {
    test(`desktop-recent-import-menu-${i}`, async ({ page, parity }) => {
      await openDesktop(page, parity, 'recent');
      await page.getByText('reef_video_01').first().waitFor();
      const split = page.getByRole('button', { name: new RegExp(`^${label}`) }).first();
      // The caret is a button nested inside the main button.
      await clickAndPark(split.getByRole('button').first());
      await parity.capture(label.toLowerCase().replace(/ /g, '-'));
    });
  });

  test('desktop-jobs', async ({ page, parity }) => {
    await openDesktop(page, parity, 'jobs');
    await page.getByText('Job History (0)').waitFor();
    await parity.capture('history');
    await clickAndPark(page.getByRole('tab', { name: 'Queued Jobs' }));
    await parity.capture('queued');
  });

  test('desktop-pipeline', async ({ page, parity }) => {
    await openDesktop(page, parity, 'pipeline');
    await page.getByText('Choose a VIAME pipeline').waitFor();
    await parity.capture('default');
    await clickAndPark(page.getByRole('button', { name: 'Pipeline Type' }));
    await parity.capture('type-menu-open');
  });

  test('desktop-scoring-new-run', async ({ page, parity }) => {
    await openDesktop(page, parity, 'scoring');
    await clickAndPark(page.getByRole('tab', { name: 'New run' }));
    await parity.capture('default');
  });

  test('desktop-settings-invalid', async ({ page, parity }) => {
    await openDesktop(page, parity, 'settings', { ipc: { 'validate-settings': 'VIAME install not found at /opt/noaa/viame' } });
    await page.getByText('Synchronize Recents').waitFor();
    await parity.capture('invalid-viame-path');
  });
});
