import { test } from '../lib/fixture';
import { clickAndPark, iconButton } from '../lib/helpers';
import { openAnnotator } from '../fixtures/annotator';

/**
 * Top-bar menus and dialogs of the annotation viewer. One test per overlay so they
 * run in parallel and a broken one doesn't hide the others.
 */
test.describe('annotator top bar', () => {
  test('annotator-run-pipeline-menu', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Run pipeline' }));
    await page.getByText('Detector', { exact: false }).first().waitFor();
    await parity.capture('open');
  });

  test('annotator-import-menu', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Import' }));
    await parity.capture('open');
  });

  test('annotator-download-menu', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Download' }));
    await parity.capture('open');
  });

  test('annotator-help-dialog', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Help' }));
    await page.getByRole('dialog').first().waitFor();
    await parity.capture('open');
  });

  test('annotator-user-settings', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Top-bar cog (the sidebar has cogs too; the top bar one comes first in DOM order).
    await clickAndPark(iconButton(page, 'mdi-cog').first());
    await parity.capture('open');
  });
});

test.describe('annotator edit and visibility bar', () => {
  test('annotator-edit-visibility-collapsed', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // The first two chevron-left buttons in DOM order are the Edit Types and Visibility
    // collapse toggles (track rows further down have chevrons too). Grab both handles
    // first: the icon may flip to chevron-right once collapsed.
    const [editToggle, visibilityToggle] = await iconButton(page, 'mdi-chevron-left').elementHandles();
    await editToggle.click();
    await visibilityToggle.click();
    await page.mouse.move(1, 1);
    await parity.capture('both-collapsed');
  });

  test('annotator-visibility-advanced', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(iconButton(page, 'mdi-tune').first());
    await parity.capture('open');
  });
});
