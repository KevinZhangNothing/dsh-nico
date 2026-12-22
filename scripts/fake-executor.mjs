// Fake native executor used by tests: same JSON-lines protocol as NicoExec.
import { appendFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const logPath = process.env.FAKE_EXEC_LOG || ''
const delayMs = Number(process.env.FAKE_EXEC_DELAY_MS || 0)
const mode = process.env.FAKE_EXEC_MODE || ''
const write = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const log = (o) => { if (logPath) appendFileSync(logPath, JSON.stringify(o) + '\n') }
let n = 0

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  const { id, method, params = {} } = req
  log({ method, params, mode })
  if (method === 'quit') { write({ id, ok: true, result: { bye: true } }); rl.close(); return }
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs))
  if (process.env.FAKE_EXEC_CRASH && method === 'capture') { process.exit(3) }
  if (method === 'watch') { write({ id, ok: true, result: { watching: true } }); if (process.env.FAKE_EXEC_EMIT_EVENT) setTimeout(() => write({ event: process.env.FAKE_EXEC_EMIT_EVENT }), Number(process.env.FAKE_EXEC_EMIT_DELAY_MS || 30)); return }
  if (method === 'unwatch') { write({ id, ok: true, result: { watching: false } }); return }
  if (method === 'listApps') { write({ id, ok: true, result: { apps: [{ name: 'FixtureApp', displayName: 'Fixture App', file: 'FixtureApp.app', aliases: ['FixtureApp', 'Fixture App'], bundleId: 'dev.nico.fixture', path: '/Applications/FixtureApp.app' }] } }); return }
  if (method === 'resolveApp') { write({ id, ok: true, result: params.name === 'Missing' ? { found: false } : { found: true, path: '/Applications/Fixture.app', bundleId: 'dev.nico.fixture', name: params.name } }); return }
  if (method === 'status') { write({ id, ok: true, result: { accessibility: true, screenRecording: true, postEvents: true, pid: process.pid } }); return }
  if (method === 'capture') {
    writeFileSync(params.path || '/tmp/fake-frame.jpg', 'JPEG')
    write({ id, ok: true, result: { path: params.path, width: 1000, height: 800, scale: 1, originX: 0, originY: 0, app: { name: 'FixtureApp', bundleId: 'dev.nico.fixture' } } })
    return
  }
  if (method === 'elements') {
    write({ id, ok: true, result: { app: { name: 'FixtureApp' }, elements: [{ id: 1, role: 'AXButton', title: 'Search', enabled: true }, { id: 2, role: 'AXButton', title: 'Send', enabled: false }] } })
    return
  }
  if (method === 'execute') {
    const cmd = params.cmd || {}
    if (params.expectedApp && process.env.FAKE_EXEC_FRONT_APP && process.env.FAKE_EXEC_FRONT_APP !== params.expectedApp) {
      write({ id, ok: true, result: { ok: false, summary: 'frontmost app changed since the frame was taken (expected ' + params.expectedApp + ', got ' + process.env.FAKE_EXEC_FRONT_APP + '); command skipped' } })
      return
    }
    if (process.env.FAKE_EXEC_HANG === cmd.verb) { n++; log({ hang: true, n }); return }
    if (cmd.text === 'FAIL') { write({ id, ok: true, result: { ok: false, summary: 'element missing' } }); return }
    if (cmd.el === 1 && process.env.FAKE_EXEC_HANG === 'el') { return }
    write({ id, ok: true, result: { ok: true, summary: 'did ' + cmd.verb + ' ' + (params.mode || '') } })
    return
  }
  write({ id, ok: false, error: 'unknown method ' + method })
})
// Test fixture for lib/brain/executor.mjs: speaks the NicoExec JSON-lines protocol.