/**
 * ProcessManager keeps track of the subprocesses opened
 * by varios parts of the application and provides controls
 * to make sure they exit.
 */

import {
  ChildProcess, spawn, SpawnOptions, SpawnOptionsWithoutStdio,
} from 'child_process';

/** How long a closed child gets to exit after SIGTERM before it is killed. */
export const CloseGraceMs = 5_000;
/** Training saves its model when stopped, which takes longer. */
export const TrainingCloseGraceMs = 30_000;
const ClosePollMs = 50;
/**
 * After a job process exits, how long to keep reading output that its
 * descendants may still be writing before treating the job as finished.
 */
export const OutputDrainMs = 10_000;

const isWindows = process.platform === 'win32';
const children: ChildProcess[] = [];
const closedChildren = new WeakSet<ChildProcess>();
/** Children whose close() has not finished yet. */
const closing = new WeakMap<ChildProcess, Promise<void>>();
/** Per-child grace periods that differ from CloseGraceMs. */
const closeGrace = new WeakMap<ChildProcess, number>();

function hasExited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
}

/** Is the child, or on POSIX anything left in its process group, running? */
function treeIsRunning(child: ChildProcess) {
  if (child.pid === undefined) {
    return false;
  }
  if (!hasExited(child)) {
    return true;
  }
  if (isWindows) {
    return false;
  }
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Spawn options that put the child in its own process group on POSIX, so the
 * group (shell plus VIAME children) can be signaled as a whole.
 */
function processTreeOptions<T extends SpawnOptions>(options: T): T {
  return isWindows ? options : { ...options, detached: true };
}

function signalProcessTree(child: ChildProcess, signal: NodeJS.Signals) {
  const { pid } = child;
  if (pid === undefined) {
    return;
  }
  if (isWindows) {
    if (hasExited(child)) {
      // The pid may already belong to an unrelated process.
      return;
    }
    // Console processes ignore a non-forced taskkill, so the tree is always forced.
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      .on('error', (err) => console.error(`taskkill ${pid} failed`, err));
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Not a group leader, or the group is already gone.
    try {
      child.kill(signal);
    } catch {
      // Already exited.
    }
  }
}

function forgetChild(child: ChildProcess) {
  const index = children.indexOf(child);
  if (index >= 0) {
    children.splice(index, 1);
  }
}

/**
 * Add child to list of outstanding processes,
 * remove it when the process and its descendants are gone
 */
function observeChild<T extends ChildProcess>(child: T) {
  if (child.exitCode === null) {
    children.push(child);
    child.once('close', () => {
      closedChildren.add(child);
      if (!treeIsRunning(child)) forgetChild(child);
    });
    child.on('exit', (code) => {
      // Descendants that outlive the child still have to be stopped on quit.
      if (!treeIsRunning(child)) forgetChild(child);
      // eslint-disable-next-line no-console
      console.info(`Process exited with code ${code}: ${child.spawnfile}`);
    });
    // Without a listener a failed spawn throws in the main process.
    child.on('error', (err) => {
      console.error(`Process error: ${child.spawnfile}`, err);
      if (!hasExited(child) && child.pid === undefined) {
        forgetChild(child);
      }
    });
  }
  return child;
}

/**
 * Launch a finite batch job whose whole process tree can be stopped.
 *
 * POSIX signals the job's process group. Windows has none, and `taskkill /T`
 * only reaches descendants whose parents are still alive; there `viame` itself
 * ends everything it started when it exits (see tools/viame.cxx in VIAME).
 */
function spawnJob(command: string, args: string[], options: SpawnOptionsWithoutStdio, closeGraceMs = CloseGraceMs) {
  const child = observeChild(spawn(command, args, processTreeOptions(options)));
  closeGrace.set(child, closeGraceMs);
  return child;
}

/**
 * Resolve when a job process has finished: on 'close' once all of its output
 * has been read, or `drainMs` after 'exit' when descendants still hold the
 * pipes open (their leftover group is then killed, unless close() is still
 * giving it time to stop). A spawn failure resolves
 * with the error. There is no limit on how long the process itself runs.
 */
function whenProcessEnds(child: ChildProcess, drainMs = OutputDrainMs):
Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      timer = setTimeout(async () => {
        await closing.get(child);
        signalProcessTree(child, 'SIGKILL');
        forgetChild(child);
        resolve({ code, signal });
      }, drainMs);
    };
    if (closedChildren.has(child)) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.once('error', (error) => {
      if (child.pid === undefined) resolve({ code: null, signal: null, error });
    });
    if (hasExited(child)) onExit(child.exitCode, child.signalCode);
    else child.once('exit', onExit);
  });
}

async function closeTree(child: ChildProcess, graceMs: number): Promise<void> {
  const deadline = Date.now() + graceMs;
  let groupSignaled = false;
  if (!hasExited(child)) {
    if (isWindows) signalProcessTree(child, 'SIGTERM');
    else child.kill('SIGTERM');
  }
  while (treeIsRunning(child)) {
    if (hasExited(child) && !groupSignaled) {
      groupSignaled = true;
      signalProcessTree(child, 'SIGTERM');
    }
    if (Date.now() >= deadline) {
      console.warn(`pid=${child.pid} did not stop after SIGTERM; killing`);
      signalProcessTree(child, 'SIGKILL');
      return;
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, ClosePollMs); });
  }
}

/**
 * Stop a child and its descendants, and resolve once they are gone.
 *
 * The child alone gets SIGTERM first: VIAME trainers stop their own worker
 * cleanly and save the model, which signaling that worker directly would cut
 * short. Whatever is left when the child exits gets SIGTERM too, and anything
 * still running after `graceMs` is killed.
 */
function close(child: ChildProcess, graceMs = closeGrace.get(child) ?? CloseGraceMs): Promise<void> {
  const pending = closing.get(child);
  if (pending) {
    return pending;
  }
  const closed = closeTree(child, graceMs).finally(() => closing.delete(child));
  closing.set(child, closed);
  return closed;
}

/**
 * Close the child process with the given pid. If no such child
 * is found, return an empty promise.
 *
 * @param pid The process ID of the observed child to close.
 * @returns an empty promise
 */
function closeChildById(pid: number): Promise<void> {
  const child = children.find((c: ChildProcess) => c.pid === pid);
  if (child) {
    return close(child);
  }
  // If pid not found, no-op
  return Promise.resolve();
}

/** Is the observed child with this pid, or a descendant it left behind, running? */
function isChildRunning(pid: number): boolean {
  return children.some((child) => child.pid === pid && treeIsRunning(child));
}

/**
 * Stop all remaining child processes, including any started in the meantime:
 * stopping one job can let the next queued one start.
 */
async function closeAll(): Promise<void> {
  const handled = new Set<ChildProcess>();
  let remaining = children.slice();
  console.warn(`killing ${remaining.length} remaining child processes`);
  while (remaining.length) {
    remaining.forEach((child) => handled.add(child));
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(remaining.map((child) => close(child)));
    remaining = children.filter((child) => !handled.has(child));
  }
}

export {
  observeChild,
  processTreeOptions,
  spawnJob,
  signalProcessTree,
  whenProcessEnds,
  close,
  closeChildById,
  closeAll,
  isChildRunning,
};
