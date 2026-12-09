import { test } from '../lib/fixture';
import { clickAndPark } from '../lib/helpers';
import { openAnnotator } from '../fixtures/annotator';

/** Dialogs (P2-12): prompt-service confirm, autosave prompt. */
test.describe('annotator dialogs', () => {
  test('annotator-delete-confirm', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await page.keyboard.press('ArrowDown');
    // The selected row shows a red trash button; it asks through prompt-service.
    await clickAndPark(page.getByTestId('tracklist-row-0').locator('button:has(.mdi-delete)').first());
    await page.getByText('Delete Confirmation').waitFor();
    await parity.capture('open');
  });

  test('annotator-autosave-prompt', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await page.keyboard.press('ArrowDown');
    await page.getByTestId('tracklist-row-0').locator('button:has(.mdi-delete)').first().click();
    await clickAndPark(page.getByRole('button', { name: 'OK' }));
    await page.getByText('Tracks (3)').waitFor();
    // With an unsaved change, an annotation download asks to save first.
    await clickAndPark(page.getByRole('button', { name: 'Download' }));
    await clickAndPark(page.getByRole('button', { name: 'VIAME CSV' }));
    await page.getByTestId('dialog-autosave-prompt').waitFor();
    await parity.capture('open', { quietMs: 500 });
  });
});
