/**
 * dsh-window-size — Host plugin
 *
 * Persists and restores the DSH desktop (Electron) window position and size.
 * The Host side provides an HTTP route (GET / POST /window-bounds) and injects
 * the client page script into every page.
 *
 * Storage: JSON file at $DSH_HOME/.dsh-window-size.json
 *
 * @module dsh-window-size
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

// ---------- paths ----------

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const DSH_HOME: string =
  process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

const BOUNDS_FILE = path.join(DSH_HOME, '.dsh-window-size.json');

// ---------- types ----------

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Structural mirror of `@deepseek-ai/dsh-host-webserver`'s `WebRoute`.
 * Declared locally on purpose: the plugin must not depend on a host package
 * that is absent from the profile's `node_modules`.
 */
interface WebRouteLike {
  kind: 'exact' | 'prefix';
  path: string;
  handler: (req: any, res: any, peer?: unknown) => void | Promise<void>;
  auth?: 'anonymous' | 'required' | 'deny';
}

interface WebServerLike {
  register(route: WebRouteLike): () => void;
}

// ---------- helpers ----------

const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;
const MAX_WIDTH = 3840;
const MAX_HEIGHT = 2160;

const BOUNDS_ROUTE = '/window-bounds';

/**
 * Settings-page companions of `/window-bounds`:
 *   GET  /window-bounds/info   → what the settings section renders
 *   POST /window-bounds/clear  → the section's 「清除记忆」 button
 * The page script keeps using the bare `/window-bounds` pair, so its contract
 * never has to change.
 */
const INFO_ROUTE = '/window-bounds/info';
const CLEAR_ROUTE = '/window-bounds/clear';

/** Reject oversized bodies before they can grow the request buffer. */
const MAX_BODY_BYTES = 64 * 1024;

function clamp(n: number, lo: number, hi: number): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function isValidBounds(o: unknown): o is Bounds {
  if (!o || typeof o !== 'object') return false;
  const b = o as Record<string, unknown>;
  return (
    typeof b.x === 'number' &&
    typeof b.y === 'number' &&
    typeof b.width === 'number' &&
    typeof b.height === 'number'
  );
}

function sanitizeBounds(o: unknown): Bounds | null {
  if (!isValidBounds(o)) return null;
  return {
    x: clamp(o.x, -320, MAX_WIDTH),
    y: clamp(o.y, -240, MAX_HEIGHT),
    width: clamp(o.width, MIN_WIDTH, MAX_WIDTH),
    height: clamp(o.height, MIN_HEIGHT, MAX_HEIGHT),
  };
}

function readBounds(): Bounds | null {
  try {
    if (fs.existsSync(BOUNDS_FILE)) {
      const raw = fs.readFileSync(BOUNDS_FILE, 'utf8');
      return sanitizeBounds(JSON.parse(raw));
    }
  } catch {
    /* corrupt or unreadable — return null */
  }
  return null;
}

function writeBounds(bounds: Bounds): void {
  try {
    const dir = path.dirname(BOUNDS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BOUNDS_FILE, JSON.stringify(bounds, null, 2), 'utf8');
  } catch {
    /* directory not writable — silently skip */
  }
}

// ---------- page script ----------

/**
 * Reads the client page script from `src/page.ts`.
 * Falls back to `src/page.js` if the `.ts` file is absent.
 * Returns an empty string when neither is found.
 */
function loadPageScript(): string {
  const candidates = [
    path.join(PACKAGE_ROOT, 'src', 'page.ts'),
    path.join(PACKAGE_ROOT, 'src', 'page.js'),
  ];
  for (const p of candidates) {
    try {
      const text = fs.readFileSync(p, 'utf8');
      if (text.length > 0) return text;
    } catch {
      /* keep trying */
    }
  }
  return '';
}

/**
 * Minimal shim used when the page script file cannot be loaded.
 * Emits a console warning so the problem is diagnosable.
 */
const FALLBACK_SCRIPT = [
  '(function(){',
  "console.warn('[dsh-window-size] page script (src/page.ts) not found — window bounds will not be restored or saved');",
  '})()',
].join('');

// ---------- HTTP handlers ----------

function errorText(err: any): string {
  return err && err.message ? String(err.message) : String(err);
}

function sendJson(res: any, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

/**
 * GET /window-bounds → the last saved bounds, or `null` when none are stored.
 */
function handleGetBounds(_req: any, res: any): void {
  try {
    sendJson(res, 200, readBounds() ?? null);
  } catch (err: any) {
    sendJson(res, 500, { error: errorText(err) });
  }
}

/**
 * POST /window-bounds → validate, clamp and persist the bounds sent by the client.
 */
function handlePostBounds(req: any, res: any): void {
  let body = '';
  let settled = false;

  const fail = (status: number, message: string): void => {
    if (settled) return;
    settled = true;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: message }));
  };

  try {
    req.on('data', (chunk: any) => {
      if (settled) return;
      body += chunk;
      if (body.length > MAX_BODY_BYTES) fail(413, 'Request body too large');
    });
    req.on('error', (err: any) =>
      fail(500, err && err.message ? err.message : 'request error'),
    );
    req.on('end', () => {
      if (settled) return;
      let raw: unknown;
      try {
        raw = JSON.parse(body);
      } catch (parseErr: any) {
        fail(400, parseErr.message);
        return;
      }
      const bounds = sanitizeBounds(raw);
      if (!bounds) {
        fail(400, 'Invalid bounds — expected {x, y, width, height}');
        return;
      }
      writeBounds(bounds);
      settled = true;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ ok: true }));
    });
  } catch (err: any) {
    fail(500, err && err.message ? err.message : 'request error');
  }
}

/**
 * One path, both verbs: the route table is keyed by (kind, path) only, so
 * GET and POST cannot be registered separately.
 */
function boundsRouteHandler(req: any, res: any): void {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return handleGetBounds(req, res);
  if (method === 'POST') return handlePostBounds(req, res);
  res.statusCode = 405;
  res.setHeader('Allow', 'GET, HEAD, POST');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: 'Method Not Allowed' }));
}

/**
 * GET /window-bounds/info → everything the settings section shows:
 * the sanitized bounds, the storage file path, and whether a file exists.
 */
function handleInfo(_req: any, res: any): void {
  try {
    const bounds = readBounds();
    let exists = false;
    try {
      exists = fs.existsSync(BOUNDS_FILE);
    } catch {
      exists = false;
    }
    sendJson(res, 200, { ok: true, file: BOUNDS_FILE, exists, bounds });
  } catch (err: any) {
    sendJson(res, 500, { ok: false, error: errorText(err) });
  }
}

function infoRouteHandler(req: any, res: any): void {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return handleInfo(req, res);
  res.setHeader('Allow', 'GET, HEAD');
  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

/**
 * POST /window-bounds/clear → forget the stored bounds.
 * Responds after the (possibly empty) request body has been consumed, so the
 * connection is not reset mid-request.
 */
function handleClear(req: any, res: any): void {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }

  let settled = false;
  const done = (): void => {
    if (settled) return;
    settled = true;
    let cleared = false;
    try {
      if (fs.existsSync(BOUNDS_FILE)) {
        fs.unlinkSync(BOUNDS_FILE);
        cleared = true;
      }
    } catch (err: any) {
      return sendJson(res, 500, { ok: false, error: errorText(err) });
    }
    sendJson(res, 200, { ok: true, cleared });
  };

  try {
    req.resume();
    req.on('end', done);
    req.on('error', done);
  } catch {
    done();
  }
}

// ---------- web server wiring ----------

/**
 * Resolves the `webServer` service. Inside `ctx.inject(['webServer'], ...)` the
 * service is present as a property; `ctx.get` is the documented accessor and
 * keeps this resilient to cordis revisions.
 */
function resolveWebServer(ctx: any): WebServerLike | undefined {
  return (
    (typeof ctx.get === 'function' ? ctx.get('webServer') : undefined) ||
    ctx.webServer
  );
}

/**
 * Registers one route against the real DSH web server API:
 *
 *   register(route: {
 *     kind: 'exact' | 'prefix',
 *     path: string,
 *     handler: (req, res, peer?) => void | Promise<void>,
 *     auth?: 'anonymous' | 'required' | 'deny',   // defaults to 'required'
 *   }) => () => void                              // returns the route disposer
 *
 * `auth` is deliberately left at its default (`'required'`): the browser page
 * is served from the same authenticated origin, so its requests already carry
 * the session credential.
 *
 * @returns a disposer that unregisters the route, or `undefined` on failure.
 */
function registerRoute(
  ctx: any,
  routePath: string,
  handler: (req: any, res: any, peer?: unknown) => void | Promise<void>,
): (() => void) | undefined {
  const ws = resolveWebServer(ctx);
  if (!ws || typeof ws.register !== 'function') {
    console.warn(
      '[dsh-window-size] webServer service unavailable — ' + routePath + ' was not registered',
    );
    return undefined;
  }
  try {
    const dispose = ws.register({
      kind: 'exact',
      path: routePath,
      handler,
    });
    if (typeof dispose !== 'function') return undefined;
    return () => {
      try {
        dispose();
      } catch {
        /* already removed */
      }
    };
  } catch (err: any) {
    // Duplicate (kind, path): the route is already mounted, typically because a
    // hot reload re-applied the plugin. Warn instead of failing the load.
    console.warn(
      '[dsh-window-size] ' + routePath + ' already registered:',
      errorText(err),
    );
    return undefined;
  }
}

// ---------- plugin ----------

export function apply(root: any): void {
  const rowDisposers: Array<() => void> = [];

  // Clean up on plugin disposal
  root.effect(() => () => {
    for (const d of rowDisposers) {
      try { d(); } catch {
        /* ignore */
      }
    }
  });

  // ---- inject client page script ----
  //
  // Uses the same `webserver/index-inject` channel as dsh-whale-widget.
  // Desktop Electron shells collect index injections at boot and apply them
  // via IPC; web profiles apply them through tapIndex.  Both paths are covered.
  const pageScript = loadPageScript() || FALLBACK_SCRIPT;

  rowDisposers.push(
    root.on('webserver/index-inject', (table: any[]) => {
      if (!Array.isArray(table)) return;

      // Avoid duplicate injection (e.g. after a hot reload)
      for (const row of table) {
        if (
          row &&
          row.kind === 'script' &&
          typeof row.text === 'string' &&
          row.text.indexOf('__dshWindowSize') >= 0
        ) {
          return;
        }
      }

      table.push({
        kind: 'script',
        placement: 'body',
        text: pageScript,
      });
    }),
  );

  // ---- HTTP route ----
  //
  // There is no `router` on the context: the route is registered on the
  // `webServer` service and dropped again through its disposer when the plugin
  // is disposed.
  root.inject(['webServer'], (ctx: any) => {
    ctx.effect(() => registerRoute(ctx, BOUNDS_ROUTE, boundsRouteHandler));
    ctx.effect(() => registerRoute(ctx, INFO_ROUTE, infoRouteHandler));
    ctx.effect(() => registerRoute(ctx, CLEAR_ROUTE, handleClear));
  });
}
