import { test } from '../lib/fixture';
import { clickAndPark } from '../lib/helpers';
import { annotatorRoutes, dataset } from '../fixtures/annotator';

/** Review page with a dataset loaded (P2-11): grid of track cells and chips. */
test.describe('web review', () => {
  test('review-with-dataset', async ({ page, parity }) => {
    await parity.mock(annotatorRoutes);
    await page.goto(`/#/review?datasetIds=${dataset._id}`);
    await page.getByTestId('review-cell-0').waitFor({ timeout: 30_000 });
    await page.mouse.move(1, 1);
    await parity.capture('grid', { quietMs: 800 });

    // RESULTS / DATASETS toggle: the dataset picker with one selected dataset.
    await clickAndPark(page.getByTestId('review-view-toggle').getByRole('button').last());
    await parity.capture('datasets', { quietMs: 800 });
  });
});
