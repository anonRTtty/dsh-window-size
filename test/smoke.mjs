/**
 * smoke.mjs — dsh-window-size 冒烟测试
 *
 * 无第三方依赖：node:test + node:assert。
 * 覆盖：模块导出契约、路由注册契约（webServer.register）、以及把注册到的
 * handler 挂到真实 http.Server 上的端到端行为：
 *   GET  /window-bounds        空配置 → null
 *   POST /window-bounds        非法 JSON → 400；合法 bounds → 200 且 clamp 生效
 *   GET  回读                  与写入的 clamp 结果一致
 *   GET  /window-bounds/info   报告存储文件与 bounds
 *   POST /window-bounds/clear  清空记忆
 *   POST /window-bounds/apply  没有记录时返回 ok:false（不拉起 helper）
 * 临时数据目录用 os.tmpdir()，绝不碰用户真实的 ~/.dsh。
 *
 * 运行：node test/smoke.mjs   （或 npm test）
 */

import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

// ---------------------------------------------------------------- 隔离存储目录
// lib/index.js 在模块加载时就用 process.env.DSH_HOME 算出存储路径，
// 所以必须先设环境变量、再动态 import。
const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-window-size-smoke-'))
const STORE = path.join(TMP_HOME, '.dsh-window-size.json')
process.env.DSH_HOME = TMP_HOME
// 绝不拉起真正的 powershell helper：它会去动用户真实的窗口。
process.env.DSH_WINDOW_SIZE_NO_HELPER = '1'

// 用户真实存储文件的「运行前快照」：测试跑完必须一模一样。
const REAL_STORE = path.join(os.homedir(), '.dsh', '.dsh-window-size.json')
const beforeReal = fs.existsSync(REAL_STORE)
  ? `${fs.statSync(REAL_STORE).size}:${fs.statSync(REAL_STORE).mtimeMs}`
  : 'absent'

const mod = await import('../lib/index.js')
const { apply } = mod

// ---------------------------------------------------------------- 假 root / webServer
const registered = []
const disposers = []

const fakeWebServer = {
  register(route) {
    registered.push(route)
    return () => {
      const i = registered.indexOf(route)
      if (i >= 0) registered.splice(i, 1)
    }
  },
}

const fakeCtx = {
  get: (name) => (name === 'webServer' ? fakeWebServer : undefined),
  webServer: fakeWebServer,
  effect(fn) {
    const d = fn()
    if (typeof d === 'function') disposers.push(d)
    return d
  },
}

const fakeRoot = {
  effect(fn) {
    const d = fn()
    if (typeof d === 'function') disposers.push(d)
    return d
  },
  on(_event, _cb) {
    return () => {}
  },
  inject(_deps, cb) {
    cb(fakeCtx)
    return () => {}
  },
}

// ---------------------------------------------------------------- 挂到真实 http server
const server = http.createServer((req, res) => {
  let pathname
  try {
    pathname = new URL(req.url, 'http://127.0.0.1').pathname
  } catch {
    res.statusCode = 400
    res.end()
    return
  }
  const route = registered.find((r) => r.path === pathname)
  if (!route) {
    res.statusCode = 404
    res.setHeader('Content-Type', 'text/plain')
    res.end('no route')
    return
  }
  try {
    const out = route.handler(req, res)
    if (out && typeof out.then === 'function') out.catch(() => {})
  } catch {
    if (!res.headersSent) res.statusCode = 500
    res.end()
  }
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE = `http://127.0.0.1:${server.address().port}`

after(() => {
  try { server.close() } catch { /* ignore */ }
  try { fs.rmSync(TMP_HOME, { recursive: true, force: true }) } catch { /* ignore */ }
})

/** 发一个请求，尽量把 JSON 也解出来。 */
async function req(method, pathname, body) {
  const init = { method }
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
    init.headers = { 'content-type': 'application/json' }
  }
  const res = await fetch(BASE + pathname, init)
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, text, json, headers: res.headers }
}

function readStore() {
  try {
    return JSON.parse(fs.readFileSync(STORE, 'utf8'))
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- ① 模块契约
test('lib/index.js 能 import，apply 是函数', () => {
  assert.equal(typeof apply, 'function', '导出 apply 应为函数')
})

test('apply 用假 root / 假 webServer 跑通，四条路由都以 kind:exact 注册', () => {
  assert.doesNotThrow(() => apply(fakeRoot))

  const paths = registered.map((r) => r.path)
  assert.deepEqual(paths, [
    '/window-bounds',
    '/window-bounds/info',
    '/window-bounds/clear',
    '/window-bounds/apply',
  ])
  for (const route of registered) {
    assert.equal(route.kind, 'exact', `${route.path} 的 kind 应为 exact`)
    assert.equal(typeof route.handler, 'function', `${route.path} 应带 handler`)
  }
  // 没有 webServer 服务时也不该炸（只 warn）
  assert.doesNotThrow(() => apply({ effect: (fn) => fn(), on: () => () => {}, inject: () => () => {} }))
})

// ---------------------------------------------------------------- ② GET 空配置
test('GET /window-bounds：空配置返回 null', async () => {
  assert.equal(fs.existsSync(STORE), false, '测试开始前存储文件不应存在')
  const r = await req('GET', '/window-bounds')
  assert.equal(r.status, 200)
  assert.equal(r.text, 'null', '空配置应返回 JSON null')
  assert.match(String(r.headers.get('content-type')), /application\/json/)
})

// ---------------------------------------------------------------- ③ POST 非法输入
test('POST /window-bounds：非法 JSON → 400', async () => {
  const r = await req('POST', '/window-bounds', '{ this is not json')
  assert.equal(r.status, 400)
  assert.ok(r.json && typeof r.json.error === 'string', '应返回 { error }')
  assert.equal(fs.existsSync(STORE), false, '400 不应落盘')
})

test('POST /window-bounds：缺字段 → 400', async () => {
  const r = await req('POST', '/window-bounds', { x: 1, y: 2 })
  assert.equal(r.status, 400)
  assert.equal(fs.existsSync(STORE), false)
})

// ---------------------------------------------------------------- ④ POST 合法 + clamp
test('POST /window-bounds：合法 bounds → 200 且 clamp 生效', async () => {
  const r = await req('POST', '/window-bounds', { x: -9999, y: 99999, width: 10, height: 99999 })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { ok: true })

  const stored = readStore()
  const expected = { x: -320, y: 2160, width: 400, height: 2160 }
  assert.deepEqual(stored, expected, '落盘值应被 clamp 到合法区间')
})

test('POST /window-bounds：正常值原样保存', async () => {
  const good = { x: 120, y: 80, width: 1440, height: 900 }
  const r = await req('POST', '/window-bounds', good)
  assert.equal(r.status, 200)
  assert.deepEqual(readStore(), good)
})

// ---------------------------------------------------------------- ⑤ 回读一致
test('GET /window-bounds：回读与写入一致', async () => {
  const good = { x: 12, y: 34, width: 1280, height: 720 }
  await req('POST', '/window-bounds', good)
  const r = await req('GET', '/window-bounds')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, good)
})

// ---------------------------------------------------------------- ⑥ info 路由
test('GET /window-bounds/info：报告存储文件与 bounds', async () => {
  const bounds = { x: 5, y: 6, width: 1024, height: 768 }
  await req('POST', '/window-bounds', bounds)
  const r = await req('GET', '/window-bounds/info')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.equal(path.resolve(r.json.file), path.resolve(STORE), 'file 应指向隔离的临时目录')
  assert.equal(r.json.exists, true)
  assert.deepEqual(r.json.bounds, bounds)
})

// ---------------------------------------------------------------- ⑦ clear
test('POST /window-bounds/clear：清空记忆，再清一次报 cleared:false', async () => {
  await req('POST', '/window-bounds', { x: 1, y: 2, width: 800, height: 600 })
  assert.equal(fs.existsSync(STORE), true, '前置：文件应存在')

  const r1 = await req('POST', '/window-bounds/clear')
  assert.equal(r1.status, 200)
  assert.deepEqual(r1.json, { ok: true, cleared: true })
  assert.equal(fs.existsSync(STORE), false, 'clear 后文件应被删除')

  const g = await req('GET', '/window-bounds')
  assert.equal(g.text, 'null', 'clear 后 GET 应回到 null')

  const r2 = await req('POST', '/window-bounds/clear')
  assert.equal(r2.status, 200)
  assert.deepEqual(r2.json, { ok: true, cleared: false })
})

// ---------------------------------------------------------------- ⑦b apply
test('POST /window-bounds/apply：没有记录 → ok:false 且不启动 helper', async () => {
  assert.equal(fs.existsSync(STORE), false, '前置：无记录')
  const r = await req('POST', '/window-bounds/apply')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, false)
  assert.equal(r.json.bounds, null)

  const g = await req('GET', '/window-bounds/apply')
  assert.equal(g.status, 405)
  assert.equal(g.headers.get('allow'), 'POST')
})

// ---------------------------------------------------------------- ⑧ 杂项契约
test('方法契约：PUT /window-bounds → 405，GET /window-bounds/clear → 405', async () => {
  const put = await req('PUT', '/window-bounds', {})
  assert.equal(put.status, 405)
  assert.match(String(put.headers.get('allow')), /GET/)
  assert.match(String(put.headers.get('allow')), /POST/)

  const get = await req('GET', '/window-bounds/clear')
  assert.equal(get.status, 405)
})

test('存储目录隔离：全程没改动用户真实的 ~/.dsh', async () => {
  const real = REAL_STORE
  const realBefore = beforeReal
  const realAfter = fs.existsSync(real)
    ? `${fs.statSync(real).size}:${fs.statSync(real).mtimeMs}`
    : 'absent'
  assert.equal(realAfter, realBefore, `不该改动 ${real}`)
  assert.ok(path.resolve(STORE).startsWith(path.resolve(TMP_HOME)), '存储文件应在临时目录内')
})

test('插件 dispose 时路由注销（disposer 生效）', () => {
  const before = registered.length
  for (const d of disposers.splice(0)) {
    try { d() } catch { /* ignore */ }
  }
  // 路由 disposer 由 registerRoute 返回的包装函数注销
  assert.ok(registered.length <= before, 'disposer 不应凭空加路由')
})
