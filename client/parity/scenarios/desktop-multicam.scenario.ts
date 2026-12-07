import { test } from '../lib/fixture';
import type { Page } from '../lib/fixture';
import { clickAndPark, openContextPanel } from '../lib/helpers';
import { HIDE_GEOJS_CSS } from '../fixtures/annotator';
import { multicamDatasetId, multicamHttpRoutes, openDesktop } from '../fixtures/desktop';

/** Open the two-camera dataset in the desktop viewer. */
async function openMulticam(page: Page, parity: Parameters<typeof openDesktop>[1]) {
  await openDesktop(page, parity, `viewer/${multicamDatasetId}`, { http: multicamHttpRoutes });
  await page.getByTestId('annotator-camera-pane-right').waitFor({ timeout: 30_000 });
  await page.getByText('Tracks (4)').waitFor({ state: 'visible', timeout: 30_000 });
  await page.addStyleTag({ content: HIDE_GEOJS_CSS });
}

/** Multicam viewer (P2-10): camera panes, multicam toolbar and the import dialogs. */
test.describe('desktop multicam', () => {
  test('desktop-multicam-viewer', async ({ page, parity }) => {
    await openMulticam(page, parity);
    await parity.capture('default', { quietMs: 800 });
  });

  test('desktop-multicam-toolbar', async ({ page, parity }) => {
    await openMulticam(page, parity);
    // The multicam toolbar only shows with a track selected.
    await page.keyboard.press('ArrowDown');
    await page.getByTestId('multicam-toolbar').waitFor();
    await page.mouse.move(1, 1);
    await parity.capture('track-selected', { quietMs: 500 });
  });

  test('desktop-multicam-camera-select', async ({ page, parity }) => {
    await openMulticam(page, parity);
    // Top-right "Camera" select.
    await clickAndPark(page.getByRole('button', { name: /Camera/ }).first());
    await page.getByRole('option', { name: 'right' }).waitFor();
    await parity.capture('open');
  });

  test('desktop-multicam-tools-panel', async ({ page, parity }) => {
    await openMulticam(page, parity);
    await openContextPanel(page, 'Multi Camera Tools');
    await page.getByTestId('context-panel-multicam-tools').waitFor();
    await parity.capture('open', { quietMs: 500 });
  });

  // Recent page: Open Image Sequence / Open Video carets -> Stereo / Multi Camera.
  [['Open Image Sequence', 'Multi Camera'], ['Open Image Sequence', 'Stereo']].forEach(([button, item]) => {
    test(`desktop-import-multicam-${item.toLowerCase().replace(/ /g, '-')}`, async ({ page, parity }) => {
      await openDesktop(page, parity, 'recent');
      await page.getByText('reef_video_01').first().waitFor();
      const split = page.getByRole('button', { name: new RegExp(`^${button}`) }).first();
      await clickAndPark(split.getByRole('button').first());
      await clickAndPark(page.getByRole('menuitem').filter({ hasText: item }).first());
      await page.getByTestId('dialog-import-multicam').waitFor();
      await parity.capture('open', { quietMs: 500 });
    });
  });
});
