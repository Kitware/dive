import type { Page } from '@playwright/test';

/**
 * Stand-in for the Electron preload bridge (`platform/desktop/preload.ts`), so the desktop
 * renderer runs in a plain browser. `window.diveDesktop.invoke(channel, ...args)` is
 * forwarded to Node, where it's answered from an `IpcRoutes` table, just like the HTTP
 * fixtures. The renderer is all the Vue/Vuetify migration touches; the main process isn't
 * needed to check how it looks.
 */

/**
 * Where the desktop renderer thinks its local media/annotation server lives (answered by
 * the `server-info` IPC). Nothing listens there; the HTTP mock intercepts it.
 */
export const DESKTOP_SERVER = { address: '127.0.0.1', port: 8099 };

/**
 * Pseudo IPC channel for `window.diveDesktop.showOpenDialog`. Route it to
 * `{ canceled: false, filePaths: [...] }` to "pick" files in a scenario.
 */
export const OPEN_DIALOG = 'parity:show-open-dialog';

/** A fixed value, or a function of the invoke args. Keyed by IPC channel name. */
export type IpcHandler = unknown | ((...args: unknown[]) => unknown | Promise<unknown>);
export type IpcRoutes = Record<string, IpcHandler>;

export interface DesktopBridgeOptions {
  /**
   * Returned by getAppVersionSync/getAppVersion. Fixed so a version bump on either branch
   * doesn't show up as a visual diff.
   */
  appVersion?: string;
  /** localStorage seeded before the app boots (settings, recents, acknowledged version). */
  localStorage?: Record<string, unknown>;
  /** Paths returned by getAppPath(name). */
  appPaths?: Record<string, string>;
}

export interface DesktopBridgeHandle {
  /** `IPC <channel>` for invokes no route answered (they resolved to null). */
  unhandled: string[];
  /** `send` calls the renderer made, for scenarios that want to assert on them. */
  sent: string[];
  use(routes: IpcRoutes): void;
}

export async function installDesktopBridge(
  page: Page,
  initial: IpcRoutes,
  opts: DesktopBridgeOptions = {},
): Promise<DesktopBridgeHandle> {
  // Native file dialogs answer "canceled" unless a scenario routes OPEN_DIALOG.
  let table: IpcRoutes = { [OPEN_DIALOG]: { canceled: true, filePaths: [] }, ...initial };
  const unhandled: string[] = [];
  const sent: string[] = [];

  await page.exposeBinding('__parityIpc', async (_source, kind: string, channel: string, args: unknown[]) => {
    if (kind === 'send') {
      sent.push(channel);
      return null;
    }
    if (!(channel in table)) {
      unhandled.push(`IPC ${channel}`);
      return null;
    }
    const handler = table[channel];
    const value = typeof handler === 'function'
      ? await (handler as (...a: unknown[]) => unknown)(...args)
      : handler;
    // Bindings serialize like JSON; undefined would arrive as undefined anyway, keep null explicit.
    return value === undefined ? null : value;
  });

  await page.addInitScript((cfg: {
    appVersion: string;
    localStorage: Record<string, unknown>;
    appPaths: Record<string, string>;
  }) => {
    Object.entries(cfg.localStorage).forEach(([k, v]) => {
      window.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
    });
    const call = (kind: string, channel: string, args: unknown[]) => (
      (window as unknown as { __parityIpc: (...a: unknown[]) => Promise<unknown> })
        .__parityIpc(kind, channel, args)
    );
    (window as unknown as { diveDesktop: unknown }).diveDesktop = {
      invoke: (channel: string, ...args: unknown[]) => call('invoke', channel, args),
      send: (channel: string, ...args: unknown[]) => { call('send', channel, args); },
      on: () => () => undefined,
      showOpenDialog: (o: unknown) => call('invoke', 'parity:show-open-dialog', [o]),
      showSaveDialog: () => Promise.resolve({ canceled: true, filePath: undefined }),
      getAppVersionSync: () => cfg.appVersion,
      getAppVersion: () => Promise.resolve(cfg.appVersion),
      getAppPath: (name: string) => Promise.resolve(cfg.appPaths[name] ?? `/home/parity/${name}`),
      openPath: () => Promise.resolve(''),
      runtime: {
        arch: 'x64',
        platform: 'linux',
        versions: { electron: '0.0.0-parity', chrome: '0.0.0-parity', node: '0.0.0-parity' },
        env: { VUE_APP_GIT_HASH: 'parity' },
      },
    };
  }, {
    appVersion: opts.appVersion ?? '1.0.0',
    localStorage: opts.localStorage ?? {},
    appPaths: opts.appPaths ?? {},
  });

  return {
    unhandled,
    sent,
    use(routes) { table = { ...table, ...routes }; },
  };
}
