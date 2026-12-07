import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Page, Request } from '@playwright/test';

import { parityRoot } from './paths';

export interface MockRequest {
  method: string;
  url: URL;
  /** Path relative to `/api/v1/`, no leading slash, e.g. `folder/abc123`. */
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  request: Request;
}

export interface MockResponse {
  status?: number;
  json?: unknown;
  body?: string | Buffer;
  contentType?: string;
  headers?: Record<string, string>;
}

/** A fixed JSON body, or a function that builds a response (or a JSON body) from the request. */
export type MockHandler = unknown | ((req: MockRequest) => MockResponse | unknown | Promise<MockResponse | unknown>);

/**
 * Route table keyed by `"METHOD path-pattern"`, where the pattern is relative to `/api/v1/`.
 * `:name` matches one segment, `*` matches the rest. First match wins, so put specific routes first.
 *   'GET user/me': { login: 'parity' }
 *   'GET folder/:id': ({ params }) => folders[params.id]
 */
export type MockRoutes = Record<string, MockHandler>;

const RESPONSE = Symbol.for('parity.mockResponse');

/**
 * Build an explicit response (status, headers, raw body). Plain objects returned from a
 * handler are always sent as a 200 JSON body, even if they happen to have a `status` field
 * (Girder users and jobs do), so non-200 replies must go through `reply()`.
 */
export function reply(status: number, json?: unknown, extra: Omit<MockResponse, 'status' | 'json'> = {}): MockResponse {
  const response: MockResponse & { [RESPONSE]: true } = {
    status, json, ...extra, [RESPONSE]: true,
  };
  return response;
}

/** Raw (non-JSON) body, e.g. an image. */
export function raw(body: string | Buffer, contentType: string, status = 200): MockResponse {
  const response: MockResponse & { [RESPONSE]: true } = {
    status, body, contentType, [RESPONSE]: true,
  };
  return response;
}

const isResponse = (v: unknown): v is MockResponse => (
  !!v && typeof v === 'object' && (v as Record<symbol, unknown>)[RESPONSE] === true
);

function compile(pattern: string) {
  const [method, path] = pattern.trim().split(/\s+/, 2);
  const names: string[] = [];
  const re = path
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => {
      if (seg === '*') return '(.*)';
      if (seg.startsWith(':')) {
        names.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { method: method.toUpperCase(), regex: new RegExp(`^${re}/?$`), names };
}

export interface MockApiHandle {
  /** `METHOD path?query` strings for requests no route answered (they got a 404). */
  unmocked: string[];
  /** Add or override routes mid-test (e.g. to change state between captures). */
  use(routes: MockRoutes): void;
}

export interface MockApiOptions {
  /**
   * URL path prefix the routes are relative to. `/api/v1/` for web-girder (default);
   * `/api/` for the desktop app's local media/annotation server.
   */
  prefix?: string;
  /**
   * Serve the routes on this origin instead of the page's own (e.g. the desktop app's
   * local server, `http://127.0.0.1:8099`). Responses carry permissive CORS headers.
   */
  origin?: string;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
};

/**
 * Answer `<prefix>**` (default `/api/v1/**`) from fixtures. Optionally replays a recorded
 * HAR first (PARITY_HAR=fixtures/foo.har), and with PARITY_HAR_RECORD=1 records one from a
 * live backend reached through the Vite proxy (VITE_API_PROXY_TARGET).
 */
export async function installMockApi(
  page: Page,
  initial: MockRoutes,
  { prefix = '/api/v1/', origin }: MockApiOptions = {},
): Promise<MockApiHandle> {
  const escaped = prefix.replace(/[.+?^${}()|[\]\\/]/g, '\\$&');
  const stripPrefix = new RegExp(`^.*?${escaped}?`);
  const glob = `${origin ?? '**'}${prefix}**`;
  let table = Object.entries(initial).map(([k, h]) => ({ ...compile(k), handler: h }));
  const unmocked: string[] = [];

  const harEnv = process.env.PARITY_HAR;
  const recording = process.env.PARITY_HAR_RECORD === '1';
  if (harEnv) {
    const har = resolve(parityRoot, harEnv);
    if (recording || existsSync(har)) {
      await page.routeFromHAR(har, {
        url: glob,
        update: recording,
        updateContent: 'embed',
        notFound: 'fallback',
      });
    }
    if (recording) {
      // Let everything reach the real backend while recording.
      return { unmocked, use: () => undefined };
    }
  }

  await page.route(glob, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(stripPrefix, '');
    const method = request.method().toUpperCase();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const entry = table.find((r) => r.method === method && r.regex.test(path));
    if (!entry) {
      unmocked.push(`${method} ${path}${url.search}`);
      await route.fulfill({
        status: 404,
        headers: CORS,
        json: { message: `parity: no fixture for ${method} ${path}`, type: 'rest' },
      });
      return;
    }
    const match = entry.regex.exec(path)!;
    const params: Record<string, string> = {};
    entry.names.forEach((name, i) => { params[name] = decodeURIComponent(match[i + 1]); });
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = request.postData(); }

    const result = typeof entry.handler === 'function'
      ? await (entry.handler as (r: MockRequest) => unknown)({
        method, url, path, params, query: url.searchParams, body, request,
      })
      : entry.handler;

    if (isResponse(result)) {
      const headers = { ...CORS, ...(result.headers ?? {}) };
      if (result.json !== undefined) {
        await route.fulfill({ status: result.status ?? 200, json: result.json, headers });
      } else {
        await route.fulfill({
          status: result.status ?? 200,
          body: result.body ?? '',
          contentType: result.contentType,
          headers,
        });
      }
      return;
    }
    await route.fulfill({ status: 200, headers: CORS, json: result ?? null });
  });

  return {
    unmocked,
    use(routes: MockRoutes) {
      table = [...Object.entries(routes).map(([k, h]) => ({ ...compile(k), handler: h })), ...table];
    },
  };
}
