import { createHash } from 'node:crypto';

import { clientRoot } from './paths';

/**
 * Port for the harness's Vite dev server. `PARITY_PORT` wins; otherwise it is derived from this
 * checkout's path (8100–8899), so parallel worktrees each start their own server instead of
 * reusing another worktree's (`reuseExistingServer` would otherwise capture the wrong code).
 */
export function parityPort(root = clientRoot): number {
  if (process.env.PARITY_PORT) return Number(process.env.PARITY_PORT);
  return 8100 + (createHash('sha1').update(root).digest().readUInt32BE(0) % 800);
}

/** Vite `/@fs/` URL for a file under `root` (Vite expects forward slashes and a leading `/`). */
export function viteFsUrl(baseURL: string, root: string, file: string): string {
  const path = `${root.replace(/\\/g, '/')}/${file}`.replace(/^\/*/, '/');
  return new URL(`/@fs${path}`, baseURL).href;
}

/**
 * Fail fast when the dev server at `baseURL` belongs to another checkout. Vite only serves
 * `/@fs/` paths inside its own project, so a server started from another worktree answers 403.
 */
export async function assertServerServesThisCheckout(baseURL: string, root = clientRoot) {
  const url = viteFsUrl(baseURL, root, 'package.json');
  const res = await fetch(url).catch(() => null);
  if (!res || !res.ok) {
    throw new Error(
      `[parity] The dev server at ${baseURL} is not serving this checkout (${root}): `
      + `GET ${url} → ${res ? res.status : 'no response'}. Another worktree's server is probably `
      + 'on this port. Stop it or set PARITY_PORT to a free port.',
    );
  }
}
