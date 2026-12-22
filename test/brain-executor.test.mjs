import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createNativeExecutor } from '../lib/brain/executor.mjs'
import { parseLine } from '../lib/brain/grammar.mjs'

const fake = fileURLToPath(new URL('../scripts/fake-executor.mjs', import.meta.url))
function makeHelper() {
  const dir = mkdtempSync(join(tmpdir(), 'nico-exec-test-'))
  const helper = join(dir, 'fake-exec')
  writeFileSync(helper, '#!' + process.execPath + '\nimport ' + JSON.stringify('file://' + fake) + '\n')
  chmodSync(helper, 0o755)
  return { dir, helper, log: join(dir, 'log.jsonl') }
}
function make(opts = {}) {
  const { dir, helper, log } = makeHelper()
  delete process.env.FAKE_EXEC_LOG
  process.env.FAKE_EXEC_LOG = log
  const exec = createNativeExecutor({ helperPath: helper, captureDir: join(dir, 'frames'), ...opts })
  return { exec, dir, log, helper }
}
function readLog(log) {
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

test('the helper is not spawned until the first call', { timeout: 5000 }, async () => {
  const { exec } = make()
  assert.equal(exec.child, null)
  const st = await exec.status()
  assert.equal(st.accessibility, true)
  assert.ok(exec.child)
  await exec.close()
  assert.equal(exec.child, null)
})

test('execute click sends the command/mode/frame and refreshes frame and elements', { timeout: 5000 }, async () => {
  const { exec, log } = make({ mode: 'drive', settleMs: 120 })
  try {
    const frame = { width: 1000, height: 800, scale: 1, originX: 0, originY: 0, path: '/tmp/none.jpg' }
    const out = await exec.execute({ verb: 'click', x: 10, y: 20, button: 'left', count: 1 }, { frame })
    assert.equal(out.ok, true)
    assert.match(out.summary, /did click drive/)
    assert.ok(out.frame && typeof out.frame.path === 'string')
    assert.ok(existsSync(out.frame.path), 'fresh frame file was written')
    assert.equal(out.frame.width, 1000)
    assert.equal(typeof out.frame.t, 'number')
    assert.ok(out.elements instanceof Map)
    assert.equal(out.elements.get(1).title, 'Search')
    const calls = readLog(log).map((c) => c.method)
    assert.deepEqual(calls, ['execute', 'capture', 'elements'])
    const ex = readLog(log)[0]
    assert.equal(ex.params.settleMs, 120)
    assert.equal(ex.params.mode, 'drive')
    assert.equal(ex.params.frame.width, 1000)
    assert.equal(ex.params.cmd.x, 10)
  } finally { await exec.close() }
})

test('dry-run and guide never refresh; a failed action returns ok:false with the summary', { timeout: 5000 }, async () => {
  const a = make({ mode: 'dry-run' })
  try {
    const out = await a.exec.execute({ verb: 'click', x: 1, y: 2 }, { frame: { width: 1000, height: 800 } })
    assert.equal(out.ok, true)
    assert.equal(out.frame, undefined)
    assert.equal(out.elements, undefined)
  } finally { await a.exec.close() }
  const b = make({ mode: 'background' })
  try {
    const out = await b.exec.execute({ verb: 'type', text: 'FAIL' }, { frame: { width: 1000, height: 800 } })
    assert.equal(out.ok, false)
    assert.equal(out.frame, undefined)
    assert.match(out.summary, /element missing/)
  } finally { await b.exec.close() }
})

test('elements() is directly usable as the grammar element table', { timeout: 5000 }, async () => {
  const { exec } = make()
  try {
    const { elements, app } = await exec.elements()
    assert.equal(app.name, 'FixtureApp')
    assert.equal(parseLine('press #1', { elements, width: 1000, height: 800 }).kind, 'command')
    assert.equal(parseLine('press #2', { elements, width: 1000, height: 800 }).kind, 'rejected')
  } finally { await exec.close() }
})

test('calls are serialized in issue order even if fired concurrently', { timeout: 5000 }, async () => {
  const { exec, log } = make({ mode: 'background', settleMs: 0 })
  try {
    const p1 = exec.execute({ verb: 'move', x: 1, y: 1 }, { frame: { width: 1000, height: 800 } })
    const p2 = exec.execute({ verb: 'move', x: 2, y: 2 }, { frame: { width: 1000, height: 800 } })
    const [a, b] = await Promise.all([p1, p2])
    assert.equal(a.ok, true); assert.equal(b.ok, true)
    const ex = readLog(log).filter((c) => c.method === 'execute').map((c) => c.params.cmd.x)
    assert.deepEqual(ex, [1, 2])
    const calls = readLog(log).map((c) => c.method)
    assert.deepEqual(calls, ['execute', 'capture', 'elements', 'execute', 'capture', 'elements'])
  } finally { await exec.close() }
})

test('abort rejects a pending call promptly and the executor keeps working afterwards', { timeout: 5000 }, async () => {
  process.env.FAKE_EXEC_DELAY_MS = '400'
  const { exec } = make()
  try {
    const ac = new AbortController()
    const p = exec.status(ac.signal)
    setTimeout(() => ac.abort(), 30)
    const t0 = Date.now()
    await assert.rejects(p, (e) => e.name === 'AbortError')
    assert.ok(Date.now() - t0 < 350, 'rejected before the helper reply arrives')
    // wait for the late response to be swallowed, then a new call succeeds
    await new Promise((r) => setTimeout(r, 600))
    delete process.env.FAKE_EXEC_DELAY_MS
    const st = await exec.status()
    assert.equal(st.accessibility, true)
  } finally {
    delete process.env.FAKE_EXEC_DELAY_MS
    await exec.close()
  }
})

test('a pre-aborted signal never writes a request', { timeout: 5000 }, async () => {
  const { exec, log } = make()
  try {
    await exec.status()
    const before = readLog(log).length
    const ac = new AbortController(); ac.abort()
    await assert.rejects(exec.status(ac.signal), (e) => e.name === 'AbortError')
    assert.equal(readLog(log).length, before)
  } finally { await exec.close() }
})

test('a missing helper fails clearly; a crashing helper rejects pending calls', { timeout: 5000 }, async () => {
  const { exec } = make({ helperPath: '/tmp/nico-no-such-helper-xyz' })
  await assert.rejects(exec.status(), /native executor helper not found/)
  const b = make()
  process.env.FAKE_EXEC_CRASH = '1'
  try {
    await b.exec.status()
    await assert.rejects(b.exec.capture(), /native executor exited.*|EPIPE|write/)
    // executor recovers on a fresh child after the crash
    delete process.env.FAKE_EXEC_CRASH
    const st = await b.exec.status()
    assert.equal(st.accessibility, true)
  } finally {
    delete process.env.FAKE_EXEC_CRASH
    await b.exec.close()
  }
})

test('the real compiled helper exists and answers status when present', { timeout: 15000 }, async () => {
  const real = fileURLToPath(new URL('../native/executor/nico-exec', import.meta.url))
  if (!existsSync(real)) return
  const exec = createNativeExecutor({ helperPath: real })
  try {
    const st = await exec.status()
    assert.equal(typeof st.accessibility, 'boolean')
    assert.equal(typeof st.screenRecording, 'boolean')
    assert.ok(st.pid > 0)
  } finally { await exec.close() }
})

test('frames carry the frontmost app and a changed frontmost app blocks the command', { timeout: 5000 }, async () => {
  const { exec, log } = make({ mode: 'drive', settleMs: 0 })
  let frame
  try {
    frame = await exec.capture()
    assert.equal(frame.app.bundleId, 'dev.nico.fixture')
    // same app: the helper receives expectedApp = the frame's bundle id
    const ok = await exec.execute({ verb: 'press', key: 'Return' }, { frame })
    assert.equal(ok.ok, true)
    const sent = readLog(log).find((c) => c.method === 'execute')
    assert.equal(sent.params.expectedApp, 'dev.nico.fixture')
    assert.equal(sent.params.frame.app.name, 'FixtureApp')
  } finally { await exec.close() }
  // user switched app after the frame was taken (new helper process sees the other frontmost app)
  process.env.FAKE_EXEC_FRONT_APP = 'com.other.app'
  const second = make({ mode: 'drive', settleMs: 0 })
  try {
    const refused = await second.exec.execute({ verb: 'press', key: 'Return' }, { frame })
    assert.equal(refused.ok, false)
    assert.match(refused.summary, /frontmost app changed/)
    assert.equal(refused.frame, undefined, 'no refresh after a refused command')
  } finally {
    delete process.env.FAKE_EXEC_FRONT_APP
    await second.exec.close()
  }
})

test('real helper enforces expectedApp from params (not from cmd)', { timeout: 30000 }, async (t) => {
  const real = fileURLToPath(new URL('../native/executor/nico-exec', import.meta.url))
  if (!existsSync(real)) { t.skip('helper not built'); return }
  const exec = createNativeExecutor({ helperPath: real, mode: 'background' })
  try {
    let frame
    try { frame = await exec.capture() } catch (e) { t.skip('no screen capture permission: ' + e.message); return }
    if (!frame.app?.bundleId && !frame.app?.name) { t.skip('no frontmost app metadata'); return }
    // A frame that claims a different app must be refused before any mode logic.
    const stale = { ...frame, app: { ...frame.app, bundleId: 'com.example.not-frontmost', name: 'NotFrontmost' } }
    const blocked = await exec.execute({ verb: 'scroll', x: 10, y: 10, dx: 0, dy: -1 }, { frame: stale })
    assert.equal(blocked.ok, false)
    assert.match(blocked.summary, /frontmost app changed/)
    // With the real frame the guard passes and the background-mode refusal is different.
    const passedGuard = await exec.execute({ verb: 'scroll', x: 10, y: 10, dx: 0, dy: -1 }, { frame })
    assert.equal(passedGuard.ok, false)
    assert.match(passedGuard.summary, /needs drive mode/)
  } finally { await exec.close() }
})

test('a request with no reply rejects after timeoutMs and the bridge keeps working', { timeout: 5000 }, async () => {
  process.env.FAKE_EXEC_HANG = 'click'
  // 400ms (not 120ms): under a loaded full-suite run the fake helper's initial
  // status round-trip can exceed 120ms before the hanging request is even sent.
  const { exec } = make({ timeoutMs: 400, mode: 'drive' })
  try {
    await exec.status()
    const t0 = Date.now()
    await assert.rejects(
      exec.execute({ verb: 'click', x: 1, y: 1 }, { frame: { width: 1000, height: 800 } }),
      (e) => e.code === 'EXECUTOR_TIMEOUT' && /timed out after 400ms/.test(e.message),
    )
    assert.ok(Date.now() - t0 < 1800, 'timed out promptly')
    delete process.env.FAKE_EXEC_HANG
    const ok = await exec.execute({ verb: 'move', x: 2, y: 2 }, { frame: { width: 1000, height: 800 } })
    assert.equal(ok.ok, true)
  } finally {
    delete process.env.FAKE_EXEC_HANG
    await exec.close()
  }
})

test('a spawn error (EACCES) rejects pending calls and clears the child so a later call recovers', { timeout: 5000 }, async () => {
  const { dir, helper } = makeHelper()
  chmodSync(helper, 0o644) // not executable
  const exec = createNativeExecutor({ helperPath: helper, captureDir: join(dir, 'frames'), timeoutMs: 500 })
  try {
    await assert.rejects(exec.status(), (e) => /EACCES|permission denied/i.test(e.message))
    assert.equal(exec.child, null, 'child cleared after spawn error')
    chmodSync(helper, 0o755)
    const st = await exec.status()
    assert.equal(st.accessibility, true, 'recovers on the next call')
  } finally { await exec.close() }
})

test('a helper hard-blocked in Atomics.wait is killed on timeout and the bridge recovers', { timeout: 5000 }, async () => {
  const { dir } = makeHelper()
  const blocker = join(dir, 'blocking-exec')
  writeFileSync(blocker, '#!/usr/bin/env node\n' + [
    "const rl = require('node:readline').createInterface({ input: process.stdin })",
    "rl.on('line', (line) => {",
    "  const req = JSON.parse(line)",
    "  if (req.method === 'quit') return",
    "  process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { accessibility: true, pid: process.pid } }) + '\\n')",
    "  if (req.method === 'execute') { const a = new Int32Array(new SharedArrayBuffer(4)); Atomics.wait(a, 0, 0, 30000) }",
    "})",
  ].join('\n') + '\n')
  chmodSync(blocker, 0o755)
  const exec = createNativeExecutor({ helperPath: blocker, timeoutMs: 150, mode: 'drive', captureDir: join(dir, 'frames') })
  try {
    const st = await exec.status()
    assert.ok(st.pid > 0)
    const firstPid = st.pid
    await assert.rejects(
      exec.execute({ verb: 'click', x: 1, y: 1 }, { frame: { width: 1000, height: 800 } }),
      (e) => e.code === 'EXECUTOR_TIMEOUT',
    )
    assert.equal(exec.child, null, 'blocked helper dropped after timeout')
    // after the timeout kill, the bridge must be usable again (new helper process)
    const st2 = await exec.status()
    assert.equal(st2.accessibility, true)
    assert.notEqual(st2.pid, firstPid, 'recovered via a fresh helper process')
  } finally { await exec.close() }
})

test('the installed package compiles its packaged Swift source on first use when the binary is missing', { timeout: 10000 }, async () => {
  const { buildHelperIfNeeded } = await import('../lib/brain/executor.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'nico-exec-autobuild-'))
  const src = join(dir, 'Fake.swift')
  writeFileSync(src, '// swift source')
  const outDir = join(dir, 'rt')
  const calls = []
  const fakeSpawn = (cmd, args) => {
    calls.push(cmd)
    if (cmd === 'swiftc') return { status: 127, error: new Error('ENOENT') }
    const i = args.indexOf('-o')
    writeFileSync(args[i + 1], '#!/bin/sh\nexit 0\n')
    return { status: 0, stdout: '', stderr: '' }
  }
  const built = buildHelperIfNeeded({ src, rtDir: outDir, force: true, spawnSyncImpl: fakeSpawn })
  assert.equal(built, join(outDir, 'nico-exec'))
  assert.equal(calls.length, 2, 'falls back to /usr/bin/swiftc when swiftc is not on PATH')
  assert.equal(calls[1], '/usr/bin/swiftc')
  // second call reuses the fresh binary (mtime >= src)
  const callsBefore = calls.length
  const again = buildHelperIfNeeded({ src, rtDir: outDir, spawnSyncImpl: fakeSpawn })
  assert.equal(again, built)
  assert.equal(calls.length, callsBefore, 'no recompilation when the binary is up to date')
})

test('an executor with a missing helper and autoBuild compiles via the injected builder and then runs', { timeout: 5000 }, async () => {
  const { dir, helper, log } = makeHelper()
  const built = join(dir, 'built-exec')
  writeFileSync(built, '#!' + process.execPath + '\nimport ' + JSON.stringify('file://' + fake) + '\n')
  chmodSync(built, 0o755)
  let builds = 0
  const exec = createNativeExecutor({ helperPath: join(dir, 'does-not-exist'), autoBuild: true, buildHelper: () => { builds++; return built }, timeoutMs: 3000 })
  try {
    const st = await exec.status()
    assert.equal(st.accessibility, true)
    assert.equal(builds, 1)
    await exec.close()
  } finally {
    delete process.env.FAKE_EXEC_LOG
  }
})

test('the real helper resolves Lark / 飞书 to /Applications/LarkSuite.app and rejects Luck', { timeout: 20000 }, async (t) => {
  const real = fileURLToPath(new URL('../native/executor/nico-exec', import.meta.url))
  if (!existsSync(real)) { t.skip('helper not built'); return }
  if (!existsSync('/Applications/LarkSuite.app')) { t.skip('LarkSuite is not installed on this machine'); return }
  const exec = createNativeExecutor({ helperPath: real, timeoutMs: 30000 })
  try {
    const a = await exec.resolveApp('Lark')
    assert.equal(a.found, true)
    assert.match(a.path, /\/Applications\/LarkSuite\.app$/)
    assert.equal(a.bundleId, 'com.larksuite.larkApp')
    const b = await exec.resolveApp('飞书')
    assert.equal(b.found, true)
    assert.equal(b.path, a.path)
    const c = await exec.resolveApp('LarkSuite')
    assert.equal(c.found, true)
    assert.equal((await exec.resolveApp('Luck')).found, false)
  } finally { await exec.close() }
})

test('the real helper lists installed apps with names and bundle ids', { timeout: 20000 }, async (t) => {
  const real = fileURLToPath(new URL('../native/executor/nico-exec', import.meta.url))
  if (!existsSync(real)) { t.skip('helper not built'); return }
  const exec = createNativeExecutor({ helperPath: real, timeoutMs: 30000 })
  try {
    const apps = await exec.listApps()
    assert.ok(apps.length > 0)
    assert.ok(apps.every((a) => typeof a.name === 'string' && typeof a.path === 'string'))
    if (existsSync('/Applications/LarkSuite.app')) {
      const lark = apps.find((a) => a.bundleId === 'com.larksuite.larkApp')
      assert.ok(lark, 'Lark is listed')
      assert.equal(lark.name, 'Lark')
    }
  } finally { await exec.close() }
})
