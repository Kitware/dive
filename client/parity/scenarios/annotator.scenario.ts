import { test } from '../lib/fixture';
import { openAnnotator } from '../fixtures/annotator';

/**
 * The annotation viewer: top bar, sidebar track/type lists, controls and timeline.
 * GeoJS layers are hidden (see HIDE_GEOJS_CSS): WebGL is noisy and not affected by Vuetify.
 */
test.describe('annotator', () => {
  test('annotator', async ({ page, parity }) => {
    await openAnnotator(page, parity);
    await parity.capture('default', { quietMs: 800 });

    // Select a track: track details panel and row highlight.
    await page.keyboard.press('ArrowDown');
    await parity.capture('track-selected', { quietMs: 500 });
  });
});
