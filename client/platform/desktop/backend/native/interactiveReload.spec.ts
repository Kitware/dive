import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { spawn } from 'child_process';
import type { Settings } from 'platform/desktop/constants';
import { InteractiveServiceManager } from './interactive';

const platform = vi.hoisted(() => ({
  default: {
    validateViamePath: async () => true,
    getViameConstants: () => ({ setupScriptAbs: 'setup', shell: true }),
    getViamePythonExe: () => 'python',
  },
}));
vi.mock('./linux', () => platform);
vi.mock('./windows', () => platform);
vi.mock('child_process', () => ({ spawn: vi.fn() }));
vi.mock('./processManager', () => ({
  close: (child: { kill: (signal: string) => void }) => child.kill('SIGTERM'),
  observeChild: (child: unknown) => child,
  processTreeOptions: (options: unknown) => options,
}));

/** A service process that starts at once, answers every request, and exits only when told to. */
class FakeService extends EventEmitter {
  exitCode: number | null = null;

  stdout = new PassThrough();

  stderr = new PassThrough();

  kill = vi.fn();

  commands: string[] = [];

  stdin = {
    writable: true,
    write: (line: string) => {
      const { id, command } = JSON.parse(line);
      this.commands.push(command);
      if (command !== 'shutdown') this.stdout.write(`${JSON.stringify({ id, success: true })}\n`);
    },
  };

  constructor() {
    super();
    this.stderr.write('Service started, waiting for requests');
  }

  exit() {
    this.exitCode = 0;
    this.emit('exit', 0, null);
  }
}

let root: string;
let settings: Settings;
let manager: InteractiveServiceManager;
let services: FakeService[];
const config = (name: string, base = root) => path.join(base, 'configs', 'pipelines', name);
const launchCommand = (index: number) => vi.mocked(spawn).mock.calls[index][0];

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive interactive '));
  settings = { viamePath: root } as Settings;
  await fs.outputFile(config('interactive_segmenter_default.conf'), '');
  await fs.outputFile(config('interactive_stereo_template.conf'), '');
  services = [];
  vi.mocked(spawn).mockReset().mockImplementation(() => {
    const service = new FakeService();
    services.push(service);
    return service as never;
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  manager = new InteractiveServiceManager();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fs.remove(root);
});

it('moves from the fallback segmenter to SAM2 once the add-on is installed', async () => {
  await manager.initialize(settings);
  expect(launchCommand(0)).toContain('interactive_segmenter_default.conf');
  await fs.outputFile(config('interactive_segmenter_sam2.conf'), '');

  const reload = manager.reloadIfModelsChanged(settings);
  await vi.waitFor(() => expect(services[0].commands).toContain('shutdown'));
  // A request made while the old process is still exiting waits for the new one.
  expect(manager.isSegmentationReady()).toBe(false);
  const initialized = manager.initialize(settings);
  expect(spawn).toHaveBeenCalledTimes(1);
  services[0].exit();

  expect(await reload).toBe(true);
  await initialized;
  expect(launchCommand(1)).toContain('interactive_segmenter_sam2.conf');
  expect(services[1].commands).toEqual(['init_segmentation']);
  expect(manager.isSegmentationReady()).toBe(true);
});

it('leaves the service alone for unrelated add-ons and when it is not running', async () => {
  expect(await manager.reloadIfModelsChanged(settings)).toBe(false);
  await manager.initialize(settings);
  await fs.outputFile(config('detector_fish.pipe'), '');
  expect(await manager.reloadIfModelsChanged(settings)).toBe(false);
  expect(services[0].commands).not.toContain('shutdown');
});

it('reloads when an installed SAM pack is updated in place', async () => {
  await fs.outputFile(config('interactive_segmenter_sam2.conf'), '');
  await fs.utimes(config('interactive_segmenter_sam2.conf'), 1000, 1000);
  await manager.initialize(settings);
  expect(await manager.reloadIfModelsChanged(settings)).toBe(false);
  await fs.utimes(config('interactive_segmenter_sam2.conf'), 2000, 2000);
  const reload = manager.reloadIfModelsChanged(settings);
  await vi.waitFor(() => expect(services[0].commands).toContain('shutdown'));
  services[0].exit();
  expect(await reload).toBe(true);
});

it('reloads when the add-on went into a newly configured VIAME installation', async () => {
  await manager.initialize(settings);
  const other = path.join(root, 'other');
  await fs.outputFile(config('interactive_segmenter_sam2.conf', other), '');
  const reload = manager.reloadIfModelsChanged({ ...settings, viamePath: other });
  await vi.waitFor(() => expect(services[0].commands).toContain('shutdown'));
  services[0].exit();
  expect(await reload).toBe(true);
});

it('reports that stereo stopped as soon as the reload begins, and only once', async () => {
  const stopped = vi.fn();
  manager.on('stereo_stopped', stopped);
  expect(await manager.enable(settings, undefined, undefined, 'ncc')).toMatchObject({ success: true });
  await fs.outputFile(config('interactive_segmenter_sam2.conf'), '');
  const reload = manager.reloadIfModelsChanged(settings);
  await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(1));
  expect(manager.isEnabled()).toBe(false);
  services[0].exit();
  await reload;
  expect(stopped).toHaveBeenCalledTimes(1);
});

it('ignores the late exit of a force-killed process', async () => {
  await manager.initialize(settings);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const stopping = manager.shutdown();
  vi.advanceTimersByTime(5000);
  await stopping;
  vi.useRealTimers();
  expect(services[0].kill).toHaveBeenCalledWith('SIGTERM');

  const initialized = manager.initialize(settings);
  await vi.waitFor(() => expect(services).toHaveLength(2));
  services[0].exit();
  await initialized;
  expect(manager.isSegmentationReady()).toBe(true);
});
