import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import { clearCache, extractFrame, FrameNotFoundError } from './frameExtraction';

vi.mock('./utils', () => ({ getBinaryPath: (path: string) => path, spawnResult: vi.fn() }));
vi.mock('child_process', () => ({ spawn: vi.fn() }));

beforeEach(() => {
  clearCache();
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(((_path: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(args[args.indexOf('-ss') + 1]));
      child.emit('close', 0);
    });
    return child;
  }) as unknown as typeof spawn);
});

it('does not reuse a cached frame extracted at another timestamp', async () => {
  expect((await extractFrame('clip.mp4', 10, 5)).toString()).toBe('2.000000');
  expect((await extractFrame('clip.mp4', 10, 30)).toString()).toBe('0.333333');
  expect((await extractFrame('clip.mp4', 60, 30)).toString()).toBe('2.000000');
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('seeks on the input side so ffmpeg does not decode from the start of the file', async () => {
  await extractFrame('clip.mp4', 90, 30);
  const args = vi.mocked(spawn).mock.calls[0][1] as string[];
  expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
});

it('shares one ffmpeg process between concurrent requests for the same frame', async () => {
  const [a, b] = await Promise.all([extractFrame('clip.mp4', 7, 30), extractFrame('clip.mp4', 7, 30)]);
  expect(a).toBe(b);
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('limits how many ffmpeg processes run at once', async () => {
  const children: EventEmitter[] = [];
  vi.mocked(spawn).mockImplementation((() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    children.push(child);
    return child;
  }) as unknown as typeof spawn);
  const frames = Array.from({ length: 10 }, (_, i) => extractFrame('clip.mp4', i, 30));
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(spawn).toHaveBeenCalledTimes(4);
  // Finishing processes lets queued ones start until all have run.
  for (let i = 0; i < 10; i += 1) {
    const child = children[i] as EventEmitter & { stdout: EventEmitter };
    child.stdout.emit('data', Buffer.from('x'));
    child.emit('close', 0);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  await Promise.all(frames);
  expect(spawn).toHaveBeenCalledTimes(10);
});

it('reports a frame past the end of the video as not found and does not cache it', async () => {
  vi.mocked(spawn).mockImplementation((() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => child.emit('close', 0));
    return child;
  }) as unknown as typeof spawn);
  await expect(extractFrame('clip.mp4', 9999, 30)).rejects.toBeInstanceOf(FrameNotFoundError);
  await expect(extractFrame('clip.mp4', 9999, 30)).rejects.toBeInstanceOf(FrameNotFoundError);
  expect(spawn).toHaveBeenCalledTimes(2);
});
