import type { ContainerUpdateChecks, ContainerVersion } from 'platform/web-girder/api/configuration.service';

export interface VersionUpdate {
  state: 'available' | 'current' | 'unknown';
  /** Why the state is unknown. */
  reason?: string;
}

/** Whether there is a newer image for the containers of one table row. */
export function versionUpdate(
  version: ContainerVersion,
  checks: ContainerUpdateChecks,
): VersionUpdate {
  const found = version.containers.map((name) => checks[name]);
  if (found.some((check) => check?.available)) {
    return { state: 'available' };
  }
  const missing = found.findIndex((check) => !check || check.error);
  if (missing !== -1) {
    return {
      state: 'unknown',
      reason: found[missing]?.error ?? `${version.containers[missing]} was not checked`,
    };
  }
  return { state: 'current' };
}
