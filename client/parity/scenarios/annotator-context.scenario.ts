import { expect, test } from '../lib/fixture';
import { clickAndPark, iconButton, openContextPanel } from '../lib/helpers';
import { annotatorRichRoutes, openAnnotator } from '../fixtures/annotator';

/**
 * Context sidebar panels (P2-8) and the group list. Uses the richer fixture (a track
 * group, a second annotation set, three revisions) so the panels have rows to draw.
 */
test.describe('annotator context panels', () => {
  const panels: [string, string, string][] = [
    // [scenario, panel option, text to wait for]
    // Loaded groups never reach the list (groupStore sorting is never enabled), so the
    // panel shows "Groups (0)" on main. Capture it as-is; parity is about looking the same.
    ['annotator-context-group-manager', 'Group Manager', 'Groups ('],
    ['annotator-context-attribute-track-filters', 'Attribute Track Filters', 'Add Track Attribute filters'],
    ['annotator-context-revision-history', 'Revision History', 'Initial import'],
    ['annotator-context-annotation-sets', 'Annotation Sets', 'reviewer-a'],
  ];
  panels.forEach(([name, panel, text]) => {
    test(name, async ({ page, parity }) => {
      await openAnnotator(page, parity, annotatorRichRoutes);
      await openContextPanel(page, panel);
      await page.getByTestId('sidebar-context-content').getByText(text).first().waitFor();
      await parity.capture('open', { quietMs: 500 });
    });
  });

  test('annotator-context-attribute-details', async ({ page, parity }) => {
    await openAnnotator(page, parity, annotatorRichRoutes);
    await page.keyboard.press('ArrowDown');
    await openContextPanel(page, 'Attribute Details');
    const panel = page.getByTestId('context-panel-attribute-details');
    await panel.waitFor();
    // No mode is chosen until one of the two buttons is pressed.
    await parity.capture('default', { quietMs: 500 });
    await clickAndPark(iconButton(panel, 'mdi-filter'));
    await panel.getByText('Filtering').waitFor();
    await parity.capture('filtering', { quietMs: 500 });
    await clickAndPark(iconButton(panel, 'mdi-chart-line-variant'));
    await panel.getByText('Timeline').first().waitFor();
    await parity.capture('timeline', { quietMs: 500 });
  });

  test('annotator-context-add-track-filter', async ({ page, parity }) => {
    await openAnnotator(page, parity, annotatorRichRoutes);
    await openContextPanel(page, 'Attribute Track Filters');
    const add = page.getByTestId('sidebar-context-content').getByRole('button', { name: /add filter/i });
    // The panel is still sliding in; retry until the click opens the dialog.
    await expect(async () => {
      await add.click();
      await page.getByTestId('dialog-track-attribute-filter').waitFor({ timeout: 2000 });
    }).toPass({ timeout: 15_000 });
    await page.mouse.move(1, 1);
    await parity.capture('open');
  });

  test('annotator-context-panel-select', async ({ page, parity }) => {
    await openAnnotator(page, parity, annotatorRichRoutes);
    await openContextPanel(page);
    await page.mouse.move(1, 1);
    await parity.capture('menu-open');
  });
});
