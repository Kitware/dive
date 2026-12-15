import os from 'os';
import path from 'path';
import fs from 'fs-extra';
import { InteractiveServiceManager, installedInteractiveModels } from './interactive';

vi.mock('./linux', () => ({ default: {} }));
vi.mock('./windows', () => ({ default: {} }));

let root: string;
const config = (name: string) => path.join(root, 'configs', 'pipelines', name);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'dive interactive '));
  await fs.outputFile(config('interactive_segmenter_default.conf'), '');
});
afterEach(() => fs.remove(root));

/** A manager that looks like it launched a process on the currently installed models. */
function runningManager() {
  const manager = new InteractiveServiceManager();
  const shutdown = vi.fn(async () => {});
  Object.assign(manager, {
    process: {},
    settings: { viamePath: root },
    launchedModels: installedInteractiveModels(root),
    shutdown,
  });
  return { manager, shutdown };
}

it('stops a service launched on the fallback segmenter once a SAM add-on is installed', async () => {
  const { manager, shutdown } = runningManager();
  expect(await manager.reloadIfModelsChanged()).toBe(false);
  expect(shutdown).not.toHaveBeenCalled();
  await fs.outputFile(config('interactive_segmenter_sam2.conf'), '');
  expect(await manager.reloadIfModelsChanged()).toBe(true);
  expect(shutdown).toHaveBeenCalledTimes(1);
});

it('leaves the service alone for unrelated add-ons and when it is not running', async () => {
  const { manager, shutdown } = runningManager();
  await fs.outputFile(config('detector_fish.pipe'), '');
  expect(await manager.reloadIfModelsChanged()).toBe(false);
  await fs.outputFile(config('interactive_segmenter_sam3.conf'), '');
  expect(await new InteractiveServiceManager().reloadIfModelsChanged()).toBe(false);
  expect(shutdown).not.toHaveBeenCalled();
});
