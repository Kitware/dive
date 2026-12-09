import { rmSync } from 'node:fs';

import type { FullConfig } from '@playwright/test';

import { parityMode, reportDir, baselineDir } from './paths';
import { assertServerServesThisCheckout } from './server';

/** Check the dev server is this checkout's, then clear stale outputs so the report only reflects this run. */
export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!process.env.PARITY_BASE_URL && baseURL) {
    await assertServerServesThisCheckout(baseURL);
  }
  rmSync(reportDir, { recursive: true, force: true });
  if (parityMode() === 'baseline' && process.env.PARITY_KEEP_BASELINES !== '1' && !process.argv.includes('--grep') && !process.argv.includes('-g')) {
    // A full baseline run replaces the whole set; a filtered run (--grep) only overwrites its states.
    rmSync(baselineDir, { recursive: true, force: true });
  }
}
