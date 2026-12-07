import { rmSync } from 'node:fs';

import { parityMode, reportDir, baselineDir } from './paths';

/** Clear stale outputs so the report only reflects this run. */
export default async function globalSetup() {
  rmSync(reportDir, { recursive: true, force: true });
  if (parityMode() === 'baseline' && process.env.PARITY_KEEP_BASELINES !== '1' && !process.argv.includes('--grep') && !process.argv.includes('-g')) {
    // A full baseline run replaces the whole set; a filtered run (--grep) only overwrites its states.
    rmSync(baselineDir, { recursive: true, force: true });
  }
}
