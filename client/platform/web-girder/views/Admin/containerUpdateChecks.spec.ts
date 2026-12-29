import type { ContainerVersion } from 'platform/web-girder/api/configuration.service';
import { versionUpdate } from './containerUpdateChecks';

const version: ContainerVersion = {
  service: 'Girder',
  image: 'kitware/viame-web:latest',
  hash: 'sha256:a',
  local: false,
  built: null,
  containers: ['girder-1', 'girder-2'],
};
const current = { available: false, error: null };
const newer = { available: true, error: null };
const failed = { available: false, error: 'rate limited' };

describe('versionUpdate', () => {
  it('reports an update when any container of the row has one', () => {
    expect(versionUpdate(version, { 'girder-1': failed, 'girder-2': newer }).state).toBe('available');
  });

  it('is up to date only when every container was checked', () => {
    expect(versionUpdate(version, { 'girder-1': current, 'girder-2': current })).toEqual({ state: 'current' });
    expect(versionUpdate(version, { 'girder-1': current, 'girder-2': failed }))
      .toEqual({ state: 'unknown', reason: 'rate limited' });
    expect(versionUpdate(version, { 'girder-1': current }))
      .toEqual({ state: 'unknown', reason: 'girder-2 was not checked' });
  });
});
