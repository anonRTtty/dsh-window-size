/**
 * dsh-window-size — Host plugin (runtime JavaScript)
 *
 * Remembers and restores the DSH desktop (Electron) window position and size.
 *
 * How it actually works
 * ---------------------
 * The desktop shell creates its main BrowserWindow with a hard-coded size and
 * never persists bounds; Electron also ignores `window.resizeTo()/moveTo()`
 * from a page it did not open. So the only thing that can move the real window
 * is the Win32 side: `GetWindowRect` / `SetWindowPos` on the top-level HWND.
 *
 * This host half therefore drives a small PowerShell helper (`lib/win.ps1`):
 *   - at boot it starts the helper in `watch` mode: apply the saved bounds,
 *     then poll and persist every change to `.dsh-window-size.json`
 *   - POST /window-bounds/apply runs the helper once, on demand (settings page)
 *
 * Storage: `$DSH_HOME/.dsh-window-size.json`
 *
 * TypeScript source: lib/index.ts
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

// ---------- paths ----------

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const DSH_HOME =
  process.env.DSH_HOME || path.join(os.homedir(), '.dsh');

const BOUNDS_FILE = path.join(DSH_HOME, '.dsh-window-size.json');
const HELPER_SCRIPT = path.join(PACKAGE_ROOT, 'lib', 'win.ps1');
const HELPER_LOG = path.join(DSH_HOME, 'dsh-window-size.log');
const HELPER_PID = path.join(DSH_HOME, '.dsh-window-size.pid');

const IS_WINDOWS = process.platform === 'win32';

// ---------- constants ----------

const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;
const MAX_WIDTH = 3840;
const MAX_HEIGHT = 2160;

const BOUNDS_ROUTE = '/window-bounds';

/**
 * Settings-page companions of `/window-bounds`:
 *   GET  /window-bounds/info   → what the settings section renders
 *   POST /window-bounds/clear  → 「清除记忆」
 *   POST /window-bounds/apply  → 「立刻按记录调整窗口」
 * The helper owns the writes; the page never posts bounds itself (a page sees
 * CSS pixels, the helper sees physical pixels — mixing the two drifts).
 */
const INFO_ROUTE = '/window-bounds/info';
const CLEAR_ROUTE = '/window-bounds/clear';
const APPLY_ROUTE = '/window-bounds/apply';

/** Reject oversized bodies before they can grow the request buffer. */
const MAX_BODY_BYTES = 64 * 1024;

// ---------- helpers ----------

function clamp(n, lo, hi) {
  const v = Number(n);
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function isValidBounds(o) {
  if (!o || typeof o !== 'object') return false;
  const b = o;
  return (
    typeof b.x === 'number' &&
    typeof b.y === 'number' &&
    typeof b.width === 'number' &&
    typeof b.height === 'number'
  );
}

function sanitizeBounds(o) {
  if (!isValidBounds(o)) return null;
  const out = {
    x: clamp(o.x, -320, MAX_WIDTH),
    y: clamp(o.y, -240, MAX_HEIGHT),
    width: clamp(o.width, MIN_WIDTH, MAX_WIDTH),
    height: clamp(o.height, MIN_HEIGHT, MAX_HEIGHT),
  };
  if (o.maximized === true) out.maximized = true;
  if (typeof o.updatedAt === 'string') out.updatedAt = o.updatedAt;
  return out;
}

function readBounds() {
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

function writeBounds(bounds) {
  try {
    const dir = path.dirname(BOUNDS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(BOUNDS_FILE, JSON.stringify(bounds, null, 2) + '\n', 'utf8');
  } catch {
    /* directory not writable — silently skip */
  }
}

// ---------- helper process ----------

function errorText(err) {
  return err && err.message ? err.message : String(err);
}

function helperPid() {
  try {
    const raw = fs.readFileSync(HELPER_PID, 'utf8').trim();
    const pid = Number(raw);
    if (!Number.isSafeInteger(pid) || pid <= 0) return null;
    return pid;
  } catch {
    return null;
  }
}

function helperAlive() {
  const pid = helperPid();
  if (pid === null) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    /* stale pid file */
    try {
      fs.unlinkSync(HELPER_PID);
    } catch {
      /* ignore */
    }
    return null;
  }
}

/**
 * Spawns `lib/win.ps1` detached, hidden, with output discarded: the helper
 * outlives this request and writes its own log file.
 *
 * @param {'apply'|'watch'|'save'} mode
 */
function spawnHelper(mode) {
  if (!IS_WINDOWS) {
    return { ok: false, error: 'window bounds need the DSH desktop app on Windows' };
  }
  if (!fs.existsSync(HELPER_SCRIPT)) {
    return { ok: false, error: 'helper script missing: ' + HELPER_SCRIPT };
  }
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        HELPER_SCRIPT,
        '-Mode',
        mode,
        '-StateFile',
        BOUNDS_FILE,
        '-LogFile',
        HELPER_LOG,
      ],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
    if (mode === 'watch' && typeof child.pid === 'number') {
      try {
        fs.writeFileSync(HELPER_PID, String(child.pid) + '\n', 'utf8');
      } catch {
        /* pid file is only a convenience */
      }
    }
    return { ok: true, mode, pid: child.pid };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

/** Boot step: one watcher per DSH process, no duplicates across reloads. */
function ensureWatcher() {
  const running = helperAlive();
  if (running !== null) return { ok: true, running, reused: true };
  return spawnHelper('watch');
}

/** Cleanup step: stop the watcher this plugin started. */
function stopWatcher() {
  const pid = helperAlive();
  if (pid === null) return;
  try {
    process.kill(pid);
  } catch {
    /* already gone */
  }
  try {
    fs.unlinkSync(HELPER_PID);
  } catch {
    /* ignore */
  }
}

// ---------- HTTP handlers ----------

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

/**
 * GET /window-bounds → the last saved bounds, or `null` when none are stored.
 */
function handleGetBounds(_req, res) {
  try {
    sendJson(res, 200, readBounds() ?? null);
  } catch (err) {
    sendJson(res, 500, { error: errorText(err) });
  }
}

/**
 * POST /window-bounds → validate, clamp and persist the bounds sent by the
 * caller. Kept for scripting; the settings page uses /apply instead.
 */
function handlePostBounds(req, res) {
  let body = '';
  let settled = false;

  const fail = (status, message) => {
    if (settled) return;
    settled = true;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: message }));
  };

  try {
    req.on('data', (chunk) => {
      if (settled) return;
      body += chunk;
      if (body.length > MAX_BODY_BYTES) fail(413, 'Request body too large');
    });
    req.on('error', (err) => fail(500, errorText(err) || 'request error'));
    req.on('end', () => {
      if (settled) return;
      let raw;
      try {
        raw = JSON.parse(body);
      } catch (parseErr) {
        fail(400, errorText(parseErr));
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
  } catch (err) {
    fail(500, errorText(err) || 'request error');
  }
}

/**
 * One path, both verbs: the route table is keyed by (kind, path) only, so
 * GET and POST cannot be registered separately.
 */
function boundsRouteHandler(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return handleGetBounds(req, res);
  if (method === 'POST') return handlePostBounds(req, res);
  res.statusCode = 405;
  res.setHeader('Allow', 'GET, HEAD, POST');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: 'Method Not Allowed' }));
}

/**
 * GET /window-bounds/info → everything the settings section shows.
 */
function handleInfo(_req, res) {
  try {
    const bounds = readBounds();
    let exists = false;
    try {
      exists = fs.existsSync(BOUNDS_FILE);
    } catch {
      exists = false;
    }
    const pid = helperAlive();
    sendJson(res, 200, {
      ok: true,
      file: BOUNDS_FILE,
      exists,
      bounds,
      platform: process.platform,
      helper: {
        running: pid !== null,
        pid,
        log: HELPER_LOG,
        logExists: (() => {
          try {
            return fs.existsSync(HELPER_LOG);
          } catch {
            return false;
          }
        })(),
      },
    });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: errorText(err) });
  }
}

function infoRouteHandler(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return handleInfo(req, res);
  res.setHeader('Allow', 'GET, HEAD');
  sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
}

/**
 * Drains the (usually empty) request body, then answers — so the connection is
 * never reset mid-request.
 */
function withDrainedBody(req, res, respond) {
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    respond();
  };
  try {
    req.resume();
    req.on('end', done);
    req.on('error', done);
  } catch {
    done();
  }
}

/** POST /window-bounds/clear → forget the stored bounds. */
function handleClear(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  withDrainedBody(req, res, () => {
    let cleared = false;
    try {
      if (fs.existsSync(BOUNDS_FILE)) {
        fs.unlinkSync(BOUNDS_FILE);
        cleared = true;
      }
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: errorText(err) });
    }
    sendJson(res, 200, { ok: true, cleared });
  });
}

/** POST /window-bounds/apply → run the helper once against the saved bounds. */
function handleApply(req, res) {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  withDrainedBody(req, res, () => {
    const bounds = readBounds();
    if (!bounds) {
      return sendJson(res, 200, { ok: false, error: 'no saved bounds', bounds: null });
    }
    const spawned = spawnHelper('apply');
    sendJson(res, spawned.ok ? 200 : 500, { ...spawned, bounds });
  });
}

// ---------- web server wiring ----------

/**
 * Resolves the `webServer` service. Inside `ctx.inject(['webServer'], ...)` the
 * service is present as a property; `ctx.get` is the documented accessor and
 * keeps this resilient to cordis revisions.
 */
function resolveWebServer(ctx) {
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
function registerRoute(ctx, routePath, handler) {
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
  } catch (err) {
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

export function apply(root) {
  const rowDisposers = [];

  // Clean up on plugin disposal
  root.effect(() => () => {
    for (const d of rowDisposers) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
    stopWatcher();
  });

  // ---- Win32 helper ----
  //
  // Started once per DSH process: it restores the saved bounds as soon as the
  // window exists, then keeps the record up to date while the window is
  // dragged or resized. Nothing here touches the page.
  // Tests set DSH_WINDOW_SIZE_NO_HELPER so a smoke run never spawns a real
  // watcher against the live desktop window.
  if (IS_WINDOWS && !process.env.DSH_WINDOW_SIZE_NO_HELPER) {
    try {
      const started = ensureWatcher();
      if (!started.ok) {
        console.warn('[dsh-window-size] helper not started:', started.error);
      }
    } catch (err) {
      console.warn('[dsh-window-size] helper start failed:', errorText(err));
    }
  }

  // ---- HTTP routes ----
  //
  // There is no `router` on the context: routes are registered on the
  // `webServer` service and dropped again through their disposers when the
  // plugin is disposed.
  root.inject(['webServer'], (ctx) => {
    ctx.effect(() => registerRoute(ctx, BOUNDS_ROUTE, boundsRouteHandler));
    ctx.effect(() => registerRoute(ctx, INFO_ROUTE, infoRouteHandler));
    ctx.effect(() => registerRoute(ctx, CLEAR_ROUTE, handleClear));
    ctx.effect(() => registerRoute(ctx, APPLY_ROUTE, handleApply));
  });
}
