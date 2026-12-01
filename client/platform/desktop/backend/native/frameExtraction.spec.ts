import { EventEmitter } from 'events';
import { spawn } from 'child_process';
import {
  clearCache, extractFrame, FrameNotFoundError, isCanceled, setCacheBudget,
} from './frameExtraction';

vi.mock('./utils', () => ({ getBinaryPath: (path: string) => path, spawnResult: vi.fn() }));
vi.mock('child_process', () => ({ spawn: vi.fn() }));

type FakeChild = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void };

/**
 * A minimal JPEG-shaped image whose COM segment carries `label`. The segment
 * and the scan both contain 0xFF 0xD9-like bytes that a naive splitter would
 * mistake for the end of the image.
 */
function fakeJpeg(label: string): Buffer {
  const payload = Buffer.concat([Buffer.from(label), Buffer.from([0xFF, 0xD9])]);
  const com = Buffer.alloc(4);
  com.writeUInt16BE(0xFFFE, 0);
  com.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([
    Buffer.from([0xFF, 0xD8]),
    com, payload,
    Buffer.from([0xFF, 0xDA, 0x00, 0x02]),
    Buffer.from([0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD3, 0x56]),
    Buffer.from([0xFF, 0xD9]),
  ]);
}

/** The label fakeJpeg put in an image. */
function labelOf(image: Buffer): string {
  const length = image.readUInt16BE(4);
  return image.subarray(6, 6 + length - 4).toString();
}

function argOf(args: string[], name: string) {
  return args[args.indexOf(name) + 1];
}

function makeChild(): FakeChild {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn(),
  });
}

/** Fake ffmpeg: emits `-frames:v` images labelled "<-ss>#<k>", optionally capped. */
function mockFfmpeg({ available = Infinity, byteByByte = false } = {}) {
  vi.mocked(spawn).mockImplementation(((_path: string, args: string[]) => {
    const child = makeChild();
    const count = Math.min(Number(argOf(args, '-frames:v')), available);
    setTimeout(() => {
      const stream = Buffer.concat(
        Array.from({ length: count }, (_, k) => fakeJpeg(`${argOf(args, '-ss')}#${k}`)),
      );
      if (byteByByte) {
        stream.forEach((byte) => child.stdout.emit('data', Buffer.from([byte])));
      } else if (stream.length) {
        child.stdout.emit('data', stream);
      }
      child.emit('close', 0);
    }, 0);
    return child;
  }) as unknown as typeof spawn);
}

function spawnArgs(call = 0) {
  return vi.mocked(spawn).mock.calls[call][1] as string[];
}

beforeEach(() => {
  clearCache();
  setCacheBudget();
  vi.mocked(spawn).mockReset();
  mockFfmpeg();
});

it('does not reuse a cached frame extracted at another timestamp', async () => {
  expect(labelOf(await extractFrame('clip.mp4', 10, 5))).toBe('2.000000#0');
  expect(labelOf(await extractFrame('clip.mp4', 10, 30))).toBe('0.333333#0');
  // Frame 60 at 30fps is the same instant as frame 10 at 5fps.
  expect(labelOf(await extractFrame('clip.mp4', 60, 30))).toBe('2.000000#0');
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('seeks on the input side so ffmpeg does not decode from the start of the file', async () => {
  await extractFrame('clip.mp4', 90, 30);
  const args = spawnArgs();
  expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
});

it('decodes a batch of following frames in one ffmpeg run', async () => {
  expect(labelOf(await extractFrame('clip.mp4', 100, 25))).toBe('4.000000#0');
  expect(argOf(spawnArgs(), '-frames:v')).toBe('48');
  const labels = await Promise.all(
    Array.from({ length: 47 }, (_, i) => extractFrame('clip.mp4', 101 + i, 25).then(labelOf)),
  );
  expect(labels).toEqual(Array.from({ length: 47 }, (_, i) => `4.000000#${i + 1}`));
  expect(spawn).toHaveBeenCalledTimes(1);
  // The first frame after the batch starts a new one.
  await extractFrame('clip.mp4', 148, 25);
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('serves frames from a batch that is still running', async () => {
  const first = extractFrame('clip.mp4', 0, 30);
  const later = extractFrame('clip.mp4', 20, 30);
  expect(labelOf(await later)).toBe('0.000000#20');
  expect(labelOf(await first)).toBe('0.000000#0');
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('stops a batch before frames that are already cached', async () => {
  await extractFrame('clip.mp4', 10, 30);
  await extractFrame('clip.mp4', 5, 30);
  expect(argOf(spawnArgs(1), '-frames:v')).toBe('5');
});

it('shares one ffmpeg process between concurrent requests for the same frame', async () => {
  const [a, b] = await Promise.all([extractFrame('clip.mp4', 7, 30), extractFrame('clip.mp4', 7, 30)]);
  expect(a).toBe(b);
  expect(spawn).toHaveBeenCalledTimes(1);
});

it('splits images correctly however the stream is chunked', async () => {
  mockFfmpeg({ byteByByte: true });
  const labels = await Promise.all(
    [0, 1, 2, 47].map((frame) => extractFrame('clip.mp4', frame, 30).then(labelOf)),
  );
  expect(labels).toEqual(['0.000000#0', '0.000000#1', '0.000000#2', '0.000000#47']);
});

it('limits how many ffmpeg processes run at once', async () => {
  const children: FakeChild[] = [];
  vi.mocked(spawn).mockImplementation((() => {
    const child = makeChild();
    children.push(child);
    return child;
  }) as unknown as typeof spawn);
  const frames = Array.from({ length: 10 }, (_, i) => extractFrame('clip.mp4', i * 1000, 30));
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(spawn).toHaveBeenCalledTimes(4);
  // Finishing processes lets queued ones start, newest request first.
  // Frames 0-3000 started; 4000-9000 are waiting, so 9000 (300s) goes next.
  children[0].stdout.emit('data', fakeJpeg('x'));
  children[0].emit('close', 0);
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  expect(argOf(spawnArgs(4), '-ss')).toBe('300.000000');
  for (let i = 1; i < 10; i += 1) {
    children[i].stdout.emit('data', fakeJpeg('x'));
    children[i].emit('close', 0);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  await Promise.all(frames);
  expect(spawn).toHaveBeenCalledTimes(10);
});

it('reports frames past the end of the video as not found and does not cache them', async () => {
  mockFfmpeg({ available: 2 });
  const results = await Promise.allSettled([0, 1, 2].map((f) => extractFrame('clip.mp4', 900 + f, 30)));
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
  expect((results[2] as PromiseRejectedResult).reason).toBeInstanceOf(FrameNotFoundError);
  // Asking again re-runs ffmpeg (nothing was cached), which still finds no frame.
  mockFfmpeg({ available: 0 });
  await expect(extractFrame('clip.mp4', 902, 30)).rejects.toBeInstanceOf(FrameNotFoundError);
  expect(spawn).toHaveBeenCalledTimes(2);
});

it('rejects every waiting frame when ffmpeg fails', async () => {
  vi.mocked(spawn).mockImplementation((() => {
    const child = makeChild();
    setTimeout(() => child.emit('close', 1), 0);
    return child;
  }) as unknown as typeof spawn);
  await expect(extractFrame('clip.mp4', 0, 30)).rejects.toThrow('FFmpeg exited with code 1');
  await expect(extractFrame('clip.mp4', 3, 30)).rejects.toThrow('FFmpeg exited with code 1');
});

describe('frame cache', () => {
  // Each mocked batch below holds two images of this size.
  const imageBytes = fakeJpeg('0.000000#0').length;

  it('drops the least recently used batch, across videos, when over budget', async () => {
    mockFfmpeg({ available: 2 });
    setCacheBudget(5 * imageBytes);
    await extractFrame('a.mp4', 0, 30); // batch A
    await extractFrame('b.mp4', 0, 30); // batch B
    await extractFrame('a.mp4', 0, 30); // touch A, so B is now least recent
    await extractFrame('c.mp4', 0, 30); // batch C: over budget, B is dropped
    expect(spawn).toHaveBeenCalledTimes(3);
    await extractFrame('a.mp4', 1, 30);
    await extractFrame('c.mp4', 1, 30);
    expect(spawn).toHaveBeenCalledTimes(3);
    await extractFrame('b.mp4', 1, 30);
    expect(spawn).toHaveBeenCalledTimes(4);
  });

  it('keeps the batch being decoded even if it alone is over budget', async () => {
    setCacheBudget(1);
    const frames = await Promise.all([0, 1, 47].map((f) => extractFrame('a.mp4', f, 30)));
    expect(frames.map(labelOf)).toEqual(['0.000000#0', '0.000000#1', '0.000000#47']);
    await extractFrame('a.mp4', 5, 30);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('clears one video without touching others', async () => {
    await extractFrame('a.mp4', 0, 30);
    await extractFrame('b.mp4', 0, 30);
    clearCache('a.mp4');
    await extractFrame('b.mp4', 0, 30);
    expect(spawn).toHaveBeenCalledTimes(2);
    await extractFrame('a.mp4', 0, 30);
    expect(spawn).toHaveBeenCalledTimes(3);
  });
});

describe('abandoned requests', () => {
  let children: FakeChild[] = [];
  const tick = () => new Promise((resolve) => { setTimeout(resolve, 0); });

  // Processes left running would hold extraction slots in the next test.
  afterEach(async () => {
    children.forEach((child) => child.emit('close', 0));
    children = [];
    await tick();
  });

  function manualFfmpeg() {
    vi.mocked(spawn).mockImplementation((() => {
      const child = makeChild();
      child.kill = vi.fn(() => { setTimeout(() => child.emit('close', null), 0); });
      children.push(child);
      return child;
    }) as unknown as typeof spawn);
    return children;
  }

  it('rejects only the aborted caller; others waiting on the frame still get it', async () => {
    const children = manualFfmpeg();
    const aborted = new AbortController();
    const first = extractFrame('clip.mp4', 0, 30, aborted.signal);
    const second = extractFrame('clip.mp4', 0, 30);
    aborted.abort();
    await expect(first).rejects.toSatisfy(isCanceled);
    children[0].stdout.emit('data', fakeJpeg('frame0'));
    expect(labelOf(await second)).toBe('frame0');
  });

  it('skips a queued batch whose requests were all abandoned', async () => {
    const children = manualFfmpeg();
    // Fill every slot, then queue one more and abandon it.
    const running = [0, 1, 2, 3].map((i) => extractFrame('clip.mp4', i * 1000, 30));
    // The rest are closed by afterEach without output; don't leave that unhandled.
    running.slice(1).forEach((frame) => frame.catch(() => undefined));
    const aborted = new AbortController();
    const stale = extractFrame('clip.mp4', 9000, 30, aborted.signal);
    aborted.abort();
    await expect(stale).rejects.toSatisfy(isCanceled);
    children[0].stdout.emit('data', fakeJpeg('x'));
    children[0].emit('close', 0);
    await running[0];
    await tick();
    expect(spawn).toHaveBeenCalledTimes(4);
  });

  it('stops a running batch nobody waits on when newer work needs the slot', async () => {
    const children = manualFfmpeg();
    const controllers = [0, 1, 2, 3].map(() => new AbortController());
    const stale = controllers.map((c, i) => extractFrame('clip.mp4', i * 1000, 30, c.signal));
    controllers.forEach((c) => c.abort());
    await Promise.allSettled(stale);
    // Nothing is waiting for a slot yet, so the abandoned batches keep running.
    children.forEach((child) => expect(child.kill).not.toHaveBeenCalled());
    const wanted = extractFrame('clip.mp4', 9000, 30);
    children.forEach((child) => expect(child.kill).toHaveBeenCalled());
    await tick();
    expect(argOf(spawnArgs(4), '-ss')).toBe('300.000000');
    children[4].stdout.emit('data', fakeJpeg('wanted'));
    expect(labelOf(await wanted)).toBe('wanted');
  });
});
