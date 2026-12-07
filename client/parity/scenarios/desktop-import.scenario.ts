import { test } from '../lib/fixture';
import { clickAndPark } from '../lib/helpers';
import { OPEN_DIALOG } from '../lib/desktopBridge';
import { importResponse, openDesktop } from '../fixtures/desktop';

const picked = (path: string) => ({ [OPEN_DIALOG]: { canceled: false, filePaths: [path] } });

/** Desktop import dialogs (P2-13), reached by "picking" a folder on the Recent page. */
test.describe('desktop import dialogs', () => {
  test('desktop-import-dialog', async ({ page, parity }) => {
    await openDesktop(page, parity, 'recent', {
      ipc: {
        ...picked('/home/parity/data/kelp_survey'),
        'import-media': importResponse('kelp_survey'),
      },
    });
    await page.getByText('reef_video_01').first().waitFor();
    await clickAndPark(page.getByRole('button', { name: /^Open Image Sequence/ }).first());
    await page.getByTestId('dialog-desktop-import').waitFor();
    await parity.capture('open', { quietMs: 500 });

    await clickAndPark(page.getByText('Show advanced options'));
    await parity.capture('advanced', { quietMs: 500 });
  });

  test('desktop-bulk-import-dialog', async ({ page, parity }) => {
    await openDesktop(page, parity, 'recent', {
      ipc: {
        ...picked('/home/parity/data/survey_2026'),
        'bulk-import-media': ['site_a', 'site_b', 'site_c'].map((n) => importResponse(n)),
      },
    });
    await page.getByText('reef_video_01').first().waitFor();
    await clickAndPark(page.getByRole('button', { name: /^Bulk Import/ }).first());
    await page.getByTestId('dialog-desktop-bulk-import').waitFor();
    await parity.capture('open', { quietMs: 500 });
  });
});
