import { test } from '../lib/fixture';
import { clickAndPark, iconButton } from '../lib/helpers';
import { HIDE_GEOJS_CSS } from '../fixtures/annotator';
import { openDesktop, viewerDatasetId } from '../fixtures/desktop';

/**
 * The annotation viewer inside the desktop app. Most of it is shared with web (covered by
 * annotator-*), so this focuses on what differs: the desktop top bar, Export, and the
 * desktop import/pipeline menus.
 */
async function openViewer(page: import('@playwright/test').Page, parity: Parameters<typeof openDesktop>[1]) {
  await openDesktop(page, parity, `viewer/${viewerDatasetId}`);
  await page.getByText('Tracks (4)').waitFor({ state: 'visible', timeout: 30_000 });
  await page.addStyleTag({ content: HIDE_GEOJS_CSS });
}

test.describe('desktop viewer', () => {
  test('desktop-viewer', async ({ page, parity }) => {
    await openViewer(page, parity);
    await parity.capture('default', { quietMs: 800 });
  });

  test('desktop-viewer-export', async ({ page, parity }) => {
    await openViewer(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Export' }));
    await parity.capture('open');
  });

  test('desktop-viewer-import', async ({ page, parity }) => {
    await openViewer(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Import' }));
    await parity.capture('open');
  });

  test('desktop-viewer-run-pipeline', async ({ page, parity }) => {
    await openViewer(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Run pipeline' }));
    await parity.capture('open');
  });

  test('desktop-viewer-other-menu', async ({ page, parity }) => {
    await openViewer(page, parity);
    await clickAndPark(iconButton(page, 'mdi-chevron-double-down').first());
    await parity.capture('open');
  });

  test('desktop-viewer-dataset-info', async ({ page, parity }) => {
    await openViewer(page, parity);
    await clickAndPark(iconButton(page, 'mdi-information-outline').first());
    await parity.capture('open');
  });
});
