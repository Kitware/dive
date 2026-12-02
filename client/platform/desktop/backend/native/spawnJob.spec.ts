import { EventEmitter } from 'events';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ spawn }));

const realPlatform = process.platform;

async function spawnJobOn(platform: NodeJS.Platform, options: Record<string, unknown>) {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.resetModules();
  spawn.mockReset().mockReturnValue(Object.assign(new EventEmitter(), { exitCode: null, pid: 1 }));
  const { spawnJob } = await import('./processManager');
  spawnJob('viame run', [], options);
  return spawn.mock.calls[0][2];
}

afterEach(() => Object.defineProperty(process, 'platform', { value: realPlatform }));

it('asks viame to kill its children on exit on Windows, keeping the caller environment', async () => {
  const options = await spawnJobOn('win32', { shell: true, env: { PATH: 'C:\\viame\\bin' } });
  expect(options.env).toEqual({ PATH: 'C:\\viame\\bin', VIAME_KILL_CHILDREN_ON_EXIT: '1' });
  expect(options.shell).toBe(true);
  expect(options.detached).toBeUndefined();
});

it('inherits the process environment on Windows when none is given', async () => {
  const options = await spawnJobOn('win32', { shell: true });
  expect(options.env).toMatchObject({ ...process.env, VIAME_KILL_CHILDREN_ON_EXIT: '1' });
});

it('uses a process group and leaves the environment alone on POSIX', async () => {
  const options = await spawnJobOn('linux', { shell: '/bin/bash' });
  expect(options.detached).toBe(true);
  expect(options.env).toBeUndefined();
});
