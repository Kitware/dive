import { test } from '../lib/fixture';
import { clickAndPark, iconButton } from '../lib/helpers';
import { openAnnotator } from '../fixtures/annotator';

/** Left sidebar: type list, confidence filter and track list controls. */
test.describe('annotator sidebar', () => {
  test('annotator-type-settings', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Cogs in DOM order: top bar, type list header, track list header.
    await clickAndPark(iconButton(page, 'mdi-cog').nth(1));
    await parity.capture('open');
  });

  test('annotator-track-settings', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(iconButton(page, 'mdi-cog').nth(2));
    await parity.capture('open');
  });

  test('annotator-type-edit', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // The pencil next to a type only shows on hover (hover-show-child), so hover the row first.
    const typeRow = page.getByText('1 / 2 coral').first();
    await typeRow.hover();
    const pencil = iconButton(page, 'mdi-pencil').first();
    await pencil.hover();
    await clickAndPark(pencil);
    await parity.capture('open');
  });

  test('annotator-type-search', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await page.getByPlaceholder('Search types').fill('fi');
    await page.mouse.move(1, 1);
    await parity.capture('filtered');
  });

  test('annotator-confidence-advanced', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByText('Advanced', { exact: true }).first());
    await parity.capture('open');
  });

  test('annotator-track-notes', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Notes/attributes toggle on the first track row.
    await clickAndPark(iconButton(page, 'mdi-note-text-outline').first());
    await parity.capture('open');
  });

  test('annotator-track-type-dropdown', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Focus state of the per-track type combobox (underline, caret, colors).
    await clickAndPark(page.getByRole('combobox').first());
    await parity.capture('focused');
  });
});
