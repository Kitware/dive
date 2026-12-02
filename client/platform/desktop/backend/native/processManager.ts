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
/**
 * After a job process exits, how long to keep reading output that its
 * descendants may still be writing before treating the job as finished.
 */
export const OutputDrainMs = 10_000;

const isWindows = process.platform === 'win32';
const children: ChildProcess[] = [];
const closedChildren = new WeakSet<ChildProcess>();

function hasExited(child: ChildProcess) {
  return child.exitCode !== null || child.signalCode !== null;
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

/**
 * Add child to list of outstanding processes,
 * remove it when the process exits
 */
function observeChild<T extends ChildProcess>(child: T) {
  if (child.exitCode === null) {
    children.push(child);
    child.once('close', () => closedChildren.add(child));
    const forget = () => {
      const index = children.indexOf(child);
      if (index >= 0) {
        children.splice(index, 1);
      }
    };
    child.on('exit', (code) => {
      forget();
      // eslint-disable-next-line no-console
      console.info(`Process exited with code ${code}: ${child.spawnfile}`);
    });
    // Without a listener a failed spawn throws in the main process.
    child.on('error', (err) => {
      console.error(`Process error: ${child.spawnfile}`, err);
      if (!hasExited(child) && child.pid === undefined) {
        forget();
      }
    });
  }
  return child;
}

/** Asks `viame` to take everything it starts down with it; see tools/viame.cxx in VIAME. */
const KillChildrenOnExitEnv = 'VIAME_KILL_CHILDREN_ON_EXIT';

/**
 * Launch a finite batch job whose whole process tree can be stopped.
 *
 * POSIX signals the job's process group. Windows has none, and `taskkill /T`
 * only reaches descendants whose parents are still alive, so there `viame` is
 * asked to own a kill-on-close job object for everything it starts.
 */
function spawnJob(command: string, args: string[], options: SpawnOptionsWithoutStdio) {
  const jobOptions = isWindows
    ? { ...options, env: { ...(options.env ?? process.env), [KillChildrenOnExitEnv]: '1' } }
    : options;
  return observeChild(spawn(command, args, processTreeOptions(jobOptions)));
}

/**
 * Resolve when a job process has finished: on 'close' once all of its output
 * has been read, or `drainMs` after 'exit' when descendants still hold the
 * pipes open (their leftover group is then killed). A spawn failure resolves
 * with the error. There is no limit on how long the process itself runs.
 */
function whenProcessEnds(child: ChildProcess, drainMs = OutputDrainMs):
Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      timer = setTimeout(() => {
        signalProcessTree(child, 'SIGKILL');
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

/**
 * Stop a child and its descendants: SIGTERM, then SIGKILL after `graceMs`.
 */
function close(child: ChildProcess, graceMs = CloseGraceMs): Promise<void> {
  return new Promise<void>((resolve) => {
    if (hasExited(child) || child.pid === undefined) {
      signalProcessTree(child, 'SIGKILL');
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      console.warn(`pid=${child.pid} did not exit after SIGTERM; killing`);
      signalProcessTree(child, 'SIGKILL');
      resolve();
    }, graceMs);
    child.once('exit', (code, signal) => {
      console.warn(`pid=${child.pid} exited with code=${code} and signal=${signal}`);
      clearTimeout(timer);
      // Descendants that ignored SIGTERM outlive the group leader.
      signalProcessTree(child, 'SIGKILL');
      resolve();
    });
    signalProcessTree(child, 'SIGTERM');
  });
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

/**
 * Stop all remaining child processes
 */
function closeAll() {
  console.warn(`killing ${children.length} remaining child processes`);
  return Promise.all(children.slice().map((child) => close(child)));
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
};
