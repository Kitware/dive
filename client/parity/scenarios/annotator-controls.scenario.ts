import { test } from '../lib/fixture';
import { clickAndPark, iconButton } from '../lib/helpers';
import { openAnnotator } from '../fixtures/annotator';

/** Bottom controls, timeline views and the right-hand context sidebar. */
test.describe('annotator controls', () => {
  test('annotator-timeline-events', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: 'Events' }));
    await parity.capture('events');
  });

  test('annotator-timeline-collapsed', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // The small toggle left of "# of tracks" collapses the timeline.
    const tracksBtn = page.getByRole('button', { name: '# of tracks' });
    const box = await tracksBtn.boundingBox();
    if (!box) throw new Error('timeline buttons not found');
    await page.mouse.click(box.x - 14, box.y + box.height / 2);
    await page.mouse.move(1, 1);
    await parity.capture('collapsed');
  });

  test('annotator-image-adjustments', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(iconButton(page, 'mdi-contrast-box').first());
    await parity.capture('open');
  });

  test('annotator-lock-toggle', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Lock-to-track is a toggle (icon + highlight change), not a menu.
    await clickAndPark(iconButton(page, 'mdi-lock-open').first());
    await parity.capture('locked');
  });

  test('annotator-time-filter', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await iconButton(page, 'mdi-filter-outline').first().click();
    // The menu is open-on-hover and closes 500ms after the mouse leaves, so parking the mouse
    // in a corner races the capture. Rest it on the menu's title instead, which keeps it open.
    const title = page.getByText('Time Filter Settings');
    await title.waitFor({ state: 'visible' });
    await title.hover();
    await parity.capture('open');
  });

  test('annotator-next-frame', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await clickAndPark(page.getByRole('button', { name: /next frame/ }));
    await page.getByText('frame_0001.png').first().waitFor();
    await parity.capture('frame-1');
  });

  test('annotator-context-sidebar', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    // Right-edge toggle that opens the context sidebar (Threshold controls etc.).
    const toggles = await page.locator('button').evaluateAll((els) => els
      .map((el, i) => ({ i, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.width > 0 && r.x > window.innerWidth - 80 && r.y > 60 && r.y < 130)
      .map(({ i }) => i));
    if (!toggles.length) throw new Error('context sidebar toggle not found');
    await clickAndPark(page.locator('button').nth(toggles[0]));
    await parity.capture('open');
  });
});
