/**
 * dsh-window-size — Client page script
 *
 * Injected as an inline <script> into every page by the Host plugin.
 *
 * Responsibilities:
 *   1. On load: fetch GET /window-bounds and restore the window position + size.
 *   2. While active: listen for resize events (debounced 500 ms) and poll for
 *      position changes (1 s interval); POST new bounds to the Host.
 *   3. On unload (beforeunload): send final bounds via sendBeacon / fetch keepalive.
 *
 * This file is saved as .ts for consistency with the project convention, but the
 * browser does not run TypeScript — keep the payload valid JavaScript.
 */

(function () {
  // Guard against double-injection (hot reload, etc.)
  if (window.__dshWindowSize) return;
  window.__dshWindowSize = true;

  // =========================================================================
  // Constants
  // =========================================================================

  var BOUNDS_URL = '/window-bounds';

  var MIN_WIDTH = 400;
  var MIN_HEIGHT = 300;

  // =========================================================================
  // Utilities
  // =========================================================================

  function clamp(n, lo, hi) {
    var v = Number(n);
    if (!isFinite(v)) return lo;
    return Math.max(lo, Math.min(v, hi));
  }

  function readCurrentBounds() {
    return {
      x: typeof window.screenX === 'number' ? window.screenX : (window.screenLeft || 0),
      y: typeof window.screenY === 'number' ? window.screenY : (window.screenTop || 0),
      width: window.outerWidth,
      height: window.outerHeight,
    };
  }

  // =========================================================================
  // Save
  // =========================================================================

  var lastSavedJSON = '';

  /** Serialise current bounds and POST them.  Deduplicates successive calls. */
  function saveBounds() {
    var b = readCurrentBounds();
    // Never save a minimised or invisible window
    if (b.width < MIN_WIDTH || b.height < MIN_HEIGHT) return;

    var json = JSON.stringify(b);
    if (json === lastSavedJSON) return;
    lastSavedJSON = json;

    try {
      // Prefer sendBeacon: fire-and-forget, won't block unload
      if (navigator.sendBeacon) {
        var blob = new Blob([json], { type: 'application/json' });
        navigator.sendBeacon(BOUNDS_URL, blob);
      } else {
        // Fallback: fetch with keepalive for beforeunload safety
        fetch(BOUNDS_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: json,
          keepalive: true,
        }).catch(function () {
          /* network glitch — will retry on next event */
        });
      }
    } catch (_e) {
      /* ignore */
    }
  }

  // =========================================================================
  // Debounced save on resize
  // =========================================================================

  var debounceTimer = null;

  function debouncedSave() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(function () {
      debounceTimer = null;
      saveBounds();
    }, 500);
  }

  // =========================================================================
  // Position polling (no native 'move' event in most browsers)
  // =========================================================================

  var lastScreenX = typeof window.screenX === 'number' ? window.screenX : -1;
  var lastScreenY = typeof window.screenY === 'number' ? window.screenY : -1;

  function pollPosition() {
    var sx = typeof window.screenX === 'number' ? window.screenX : (window.screenLeft || 0);
    var sy = typeof window.screenY === 'number' ? window.screenY : (window.screenTop || 0);
    if (sx !== lastScreenX || sy !== lastScreenY) {
      lastScreenX = sx;
      lastScreenY = sy;
      debouncedSave();
    }
  }

  // =========================================================================
  // Restore on load
  // =========================================================================

  function restoreBounds() {
    fetch(BOUNDS_URL, { cache: 'no-store' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (bounds) {
        if (!bounds || typeof bounds.width !== 'number') return;

        var availW = screen.availWidth || screen.width || 1920;
        var availH = screen.availHeight || screen.height || 1080;

        var w = clamp(bounds.width, MIN_WIDTH, Math.max(MIN_WIDTH, availW));
        var h = clamp(bounds.height, MIN_HEIGHT, Math.max(MIN_HEIGHT, availH));
        var x = clamp(bounds.x || 0, 0, Math.max(0, availW - MIN_WIDTH));
        var y = clamp(bounds.y || 0, 0, Math.max(0, availH - MIN_HEIGHT));

        try {
          if (typeof window.resizeTo === 'function') window.resizeTo(w, h);
        } catch (_e) {
          /* not supported (non-popup window) */
        }
        try {
          if (typeof window.moveTo === 'function') window.moveTo(x, y);
        } catch (_e) {
          /* not supported */
        }
      })
      .catch(function () {
        /* no saved bounds yet or network error — nothing to restore */
      });
  }

  // =========================================================================
  // Wire up events
  // =========================================================================

  // 1. Restore immediately
  restoreBounds();

  // 2. Resize listener
  window.addEventListener('resize', debouncedSave);

  // 3. Position polling (every 1000 ms)
  setInterval(pollPosition, 1000);

  // 4. Save on unload
  window.addEventListener('beforeunload', function () {
    saveBounds();
  });
})();