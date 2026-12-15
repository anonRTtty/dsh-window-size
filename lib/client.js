/**
 * dsh-window-size — Client (web) half
 *
 * Served verbatim by the DSH client bundle loader; this file is NOT bundled.
 * It registers one `settings.section` entry (「窗口尺寸」) so the plugin is
 * visible and controllable in DSH → Settings, and in the Plugins list.
 *
 * Contract (see report D:\deepseek\_recon\settings-ui.md for citations):
 *   - `window.__ModuleLoader__.load({ id, factory })`; `id` MUST equal the
 *     bundle row name from cordis.patch.yml (`dsh-window-size`).
 *   - `factory(require)` returns `{ inject, apply(ctx) }`.
 *   - `ctx.slots.register({ name: 'settings.section', id, order, label }, C)`
 *     is reached through `ctx.slots.inject('settings.section', ...)`.
 *
 * No new dependencies: only `require('react')`, supplied by the loader.
 */
window.__ModuleLoader__.load({
  id: 'dsh-window-size',
  factory: function (require) {
    var react = require('react')
    var h = react.createElement

    /* ── locale ─────────────────────────────────────────────────────────── */

    var NS = 'dsh-window-size'

    var LOCALE_ZH = {
      nav: '窗口尺寸',
      intro: '改动窗口后会自动记住，下次启动时恢复。',
      status: '记住了多少',
      saved: '已保存的尺寸',
      none: '还没有记录。缩放或移动一次窗口就会自动记住。',
      broken: '记录文件在，但内容读不出来 —— 可以点「清除记忆」重来。',
      loading: '正在读取…',
      readFailed: '读不到保存记录：',
      size: '尺寸',
      position: '位置',
      file: '保存文件',
      restore: '恢复上次尺寸',
      clear: '清除记忆',
      refresh: '刷新',
      restoring: '正在恢复…',
      clearing: '正在清除…',
      restoreNoRecord: '还没有可恢复的记录。',
      restoredDone: '已恢复到记录的尺寸。',
      restoreFailed: '恢复时出错：',
      helper: '后台助手',
      helperRunning: '运行中',
      helperStopped: '未运行 —— 重启 DSH 后会自动启动',
      maximized: '最大化',
      clearedDone: '已清除记忆。下次启动使用默认尺寸。',
      clearedNothing: '本来就没有记录，不需要清除。',
      clearFailed: '清除失败：',
      hintTime: '拖动或缩放窗口后大约半秒刷新记录，一秒内写进文件。',
      hintScope: '只有 DSH 桌面窗口的尺寸会被记住；浏览器标签页里没有「窗口位置」可存。',
    }

    var LOCALE_EN = {
      nav: 'Window size',
      intro: 'Your window size is remembered after changes and restored on the next start.',
      status: 'What is remembered',
      saved: 'Saved size',
      none: 'Nothing saved yet. Resize or move the window once and it is remembered automatically.',
      broken: 'The record file exists but its contents cannot be read — use "Forget it" to start over.',
      loading: 'Reading…',
      readFailed: 'Could not read the saved record: ',
      size: 'Size',
      position: 'Position',
      file: 'Saved file',
      restore: 'Restore last size',
      clear: 'Forget it',
      refresh: 'Refresh',
      restoring: 'Restoring…',
      clearing: 'Clearing…',
      restoreNoRecord: 'There is nothing recorded to restore.',
      restoredDone: 'Restored to the recorded size.',
      restoreFailed: 'Restore failed: ',
      helper: 'Background helper',
      helperRunning: 'running',
      helperStopped: 'not running — it starts again when DSH restarts',
      maximized: 'Maximized',
      clearedDone: 'Cleared. The next start uses the default size.',
      clearedNothing: 'There was no record to clear.',
      clearFailed: 'Could not clear: ',
      hintTime: 'The record refreshes about half a second after a resize or move and reaches the file within a second.',
      hintScope: 'Only the DSH desktop window size is remembered; a browser tab has no window position to save.',
    }

    /** Active translator; replaced by the locale service when one is present. */
    var t = function (key) {
      return Object.prototype.hasOwnProperty.call(LOCALE_ZH, key) ? LOCALE_ZH[key] : key
    }

    /* ── routes (registered by the Host half, lib/index.js) ─────────────── */

    var INFO_URL = '/window-bounds/info'
    var CLEAR_URL = '/window-bounds/clear'
    var APPLY_URL = '/window-bounds/apply'

    /* ── helpers ────────────────────────────────────────────────────────── */

    function errText(error) {
      if (error == null) return 'unknown error'
      if (typeof error === 'string') return error
      return String(error.message || error)
    }

    function clamp(n, lo, hi) {
      var v = Number(n)
      if (!isFinite(v)) return lo
      return Math.max(lo, Math.min(v, hi))
    }

    /**
     * Accepts `{x,y,width,height}`, `{bounds:{...}}` or `{ok, bounds}` and
     * returns a normalised bounds object (or null).
     */
    function pickBounds(value) {
      var raw = value
      if (raw && typeof raw === 'object' && raw.bounds && typeof raw.bounds === 'object') {
        raw = raw.bounds
      }
      if (!raw || typeof raw !== 'object') return null
      if (
        typeof raw.x !== 'number' ||
        typeof raw.y !== 'number' ||
        typeof raw.width !== 'number' ||
        typeof raw.height !== 'number'
      ) {
        return null
      }
      return { x: raw.x, y: raw.y, width: raw.width, height: raw.height }
    }

    function readLiveBounds() {
      return {
        x: typeof window.screenX === 'number' ? window.screenX : window.screenLeft || 0,
        y: typeof window.screenY === 'number' ? window.screenY : window.screenTop || 0,
        width: window.outerWidth,
        height: window.outerHeight,
      }
    }

    /* ── styles ─────────────────────────────────────────────────────────── */

    var CSS = [
      '.__dws_root{max-width:620px;display:flex;flex-direction:column;gap:14px;font-size:13px;color:var(--dsw-alias-label-primary)}',
      '.__dws_group{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:11px}',
      '.__dws_groupTitle{font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:var(--dsw-alias-label-tertiary)}',
      '.__dws_hint{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}',
      '.__dws_grid{display:grid;grid-template-columns:auto 1fr;gap:6px 14px;align-items:baseline}',
      '.__dws_key{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}',
      '.__dws_val{font-size:13px;font-family:ui-monospace,Consolas,monospace;letter-spacing:.02em}',
      '.__dws_mono{font-size:11px;font-family:ui-monospace,Consolas,monospace;color:var(--dsw-alias-label-tertiary);word-break:break-all;line-height:1.5}',
      '.__dws_row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}',
      '.__dws_btn{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 14px;font:inherit;font-size:13px;cursor:pointer}',
      '.__dws_btn:hover:not(:disabled){border-color:var(--dsw-alias-state-business-primary)}',
      '.__dws_btn:disabled{opacity:.5;cursor:default}',
      '.__dws_btnPrimary{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary);font-weight:600}',
      '.__dws_ok{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-primary)}',
      '.__dws_warn{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}',
      '.__dws_err{font-size:12px;line-height:1.6;color:var(--dsw-alias-state-error-primary,#f85149)}',
    ].join('')

    function ensureStyle() {
      try {
        if (typeof document === 'undefined') return
        var id = 'dsh-window-size/client.css'
        if (document.querySelector('style[data-plugin-css="' + id + '"]') !== null) return
        var tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-window-size'
        tag.dataset.pluginCss = id
        tag.textContent = CSS
        document.head.appendChild(tag)
      } catch (e) {
        /* styling is cosmetic — never let it break the section */
      }
    }

    /* ── section component ──────────────────────────────────────────────── */

    function Note(props) {
      if (!props.note) return null
      var cls = props.note.kind === 'error' ? '__dws_err' : props.note.kind === 'ok' ? '__dws_ok' : '__dws_warn'
      return h('div', { className: cls, role: 'status' }, props.note.text)
    }

    function BoundsRows(props) {
      var b = props.bounds
      return h('div', { className: '__dws_grid' },
        h('span', { className: '__dws_key' }, t('size')),
        h('span', { className: '__dws_val' },
          '宽 ' + Math.round(b.width) + ' × 高 ' + Math.round(b.height)),
        h('span', { className: '__dws_key' }, t('position')),
        h('span', { className: '__dws_val' }, 'x ' + Math.round(b.x) + ', y ' + Math.round(b.y)),
        b.maximized ? h('span', { className: '__dws_key' }, t('maximized')) : null,
        b.maximized ? h('span', { className: '__dws_val' }, '✓') : null
      )
    }

    function Section() {
      var infoState = react.useState({
        phase: 'loading', bounds: null, file: '', exists: false, corrupt: false, error: '', helper: null,
      })
      var info = infoState[0]
      var setInfo = infoState[1]

      var busyState = react.useState('')
      var busy = busyState[0]
      var setBusy = busyState[1]

      var noteState = react.useState(null)
      var note = noteState[0]
      var setNote = noteState[1]

      var tickState = react.useState(0)
      var tick = tickState[0]
      var setTick = tickState[1]

      react.useEffect(function () {
        var alive = true
        setInfo(function (prev) {
          return { phase: 'loading', bounds: prev.bounds, file: prev.file, exists: prev.exists, corrupt: prev.corrupt, error: '', helper: prev.helper }
        })
        fetch(INFO_URL, { cache: 'no-store', headers: { Accept: 'application/json' } })
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status)
            return res.json()
          })
          .then(function (body) {
            if (!alive) return
            var b = pickBounds(body)
            setInfo({
              phase: 'ready',
              bounds: b,
              file: body && typeof body.file === 'string' ? body.file : '',
              exists: !!(body && body.exists),
              corrupt: !!(body && body.exists) && b === null,
              error: '',
              helper: body && body.helper && typeof body.helper === 'object'
                ? { running: !!body.helper.running, pid: body.helper.pid || null, log: typeof body.helper.log === 'string' ? body.helper.log : '' }
                : null,
            })
          })
          .catch(function (error) {
            if (!alive) return
            setInfo({ phase: 'error', bounds: null, file: '', exists: false, corrupt: false, error: errText(error), helper: null })
          })
        return function () { alive = false }
      }, [tick])

      function onRestore() {
        var b = info.bounds
        if (!b) {
          setNote({ kind: 'warn', text: t('restoreNoRecord') })
          return
        }
        setBusy('restore')
        setNote(null)

        /* The Host half asks the Win32 helper to move the real window: a page
           cannot resize the Electron main window, so nothing here calls
           window.resizeTo(). */
        fetch(APPLY_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{}',
          cache: 'no-store',
        })
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status)
            return res.json()
          })
          .then(function (body) {
            if (body && body.ok === false) throw new Error(errText(body.error))
            setBusy('')
            setNote({ kind: 'ok', text: t('restoredDone') })
            window.setTimeout(function () { setTick(function (n) { return n + 1 }) }, 1400)
          })
          .catch(function (error) {
            setBusy('')
            setNote({ kind: 'error', text: t('restoreFailed') + errText(error) })
          })
      }

      function onClear() {
        setBusy('clear')
        setNote(null)
        fetch(CLEAR_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: '{}',
          cache: 'no-store',
        })
          .then(function (res) {
            if (!res.ok) throw new Error('HTTP ' + res.status)
            return res.json()
          })
          .then(function (body) {
            var cleared = !!(body && body.cleared)
            setNote({ kind: 'ok', text: cleared ? t('clearedDone') : t('clearedNothing') })
            setBusy('')
            setTick(function (n) { return n + 1 })
          })
          .catch(function (error) {
            setBusy('')
            setNote({ kind: 'error', text: t('clearFailed') + errText(error) })
          })
      }

      function onRefresh() {
        setNote(null)
        setBusy('')
        setTick(function (n) { return n + 1 })
      }

      var body
      if (info.phase === 'loading') {
        body = h('div', { className: '__dws_hint' }, t('loading'))
      } else if (info.phase === 'error') {
        body = h('div', { className: '__dws_err' }, t('readFailed') + info.error)
      } else if (info.corrupt) {
        body = h('div', { className: '__dws_warn' }, t('broken'))
      } else if (!info.bounds) {
        body = h('div', { className: '__dws_hint' }, t('none'))
      } else {
        body = h(BoundsRows, { bounds: info.bounds })
      }

      return h('div', { className: '__dws_root' },
        h('div', { className: '__dws_group' },
          h('div', { className: '__dws_groupTitle' }, t('status')),
          h('div', { className: '__dws_hint' }, t('intro')),
          body,
          info.file ? h('div', { className: '__dws_mono' }, t('file') + '：' + info.file) : null,
          info.helper
            ? h('div', { className: '__dws_mono' },
                t('helper') + '：' + (info.helper.running
                  ? t('helperRunning') + (info.helper.pid ? ' (pid ' + info.helper.pid + ')' : '')
                  : t('helperStopped')))
            : null
        ),
        h('div', { className: '__dws_group' },
          h('div', { className: '__dws_row' },
            h('button', {
              type: 'button',
              className: '__dws_btn __dws_btnPrimary',
              disabled: busy !== '' || !info.bounds,
              onClick: onRestore,
            }, busy === 'restore' ? t('restoring') : t('restore')),
            h('button', {
              type: 'button',
              className: '__dws_btn',
              disabled: busy !== '',
              onClick: onClear,
            }, busy === 'clear' ? t('clearing') : t('clear')),
            h('button', {
              type: 'button',
              className: '__dws_btn',
              disabled: busy !== '',
              onClick: onRefresh,
            }, t('refresh'))
          ),
          h(Note, { note: note }),
          h('div', { className: '__dws_hint' }, t('hintTime')),
          h('div', { className: '__dws_hint' }, t('hintScope'))
        )
      )
    }

    /* ── plugin ─────────────────────────────────────────────────────────── */

    return {
      inject: ['slots'],
      apply: function (ctx) {
        /* Locale is optional: without the locale bundle the zh dictionary is
           used directly, and the section never declares `locale: NS` (doing so
           without that bundle installed makes the slot assembly throw). */
        try {
          var locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
          if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
            ctx.effect(function () {
              return locale.register(NS, { zh: LOCALE_ZH, en: LOCALE_EN })
            })
            var bound = locale.bind(NS)
            if (typeof bound === 'function') {
              t = function (key) {
                var text = bound(key)
                if (typeof text === 'string' && text !== '' && text !== key) return text
                return Object.prototype.hasOwnProperty.call(LOCALE_ZH, key) ? LOCALE_ZH[key] : key
              }
            }
          }
        } catch (e) {
          /* keep the built-in translator */
        }

        ensureStyle()

        ctx.slots.inject('settings.section', function () {
          return ctx.slots.register({
            name: 'settings.section',
            id: 'window-size',
            order: 28,
            label: function () { return t('nav') },
          }, Section)
        })
      },
    }
  },
})
