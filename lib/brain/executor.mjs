// Node bridge to the native Swift execution helper (native/executor/NicoExec.swift).
// The helper is spawned lazily on the first call (i.e. after the hotkey is
// released and a task actually starts) and killed by close(). Protocol: one
// JSON request line on stdin, one JSON response line on stdout.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_HELPER = fileURLToPath(new URL('../../native/executor/nico-exec', import.meta.url))
export const HELPER_SOURCE = fileURLToPath(new URL('../../native/executor/NicoExec.swift', import.meta.url))
export const MODES = ['background', 'drive', 'dry-run', 'guide']

// Installed packages (npm tarball / GitHub) ship the Swift source, not the
// binary. Compile it on first use into the writable runtime dir, mirroring
// how the bubble helper is built (lib/index.js compileBubble). Best effort:
// returns the binary path or null; callers then fall back to the clear
// "helper not found" error.
export function buildHelperIfNeeded({ src = HELPER_SOURCE, rtDir = null, force = false, spawnSyncImpl = spawnSync } = {}) {
  try {
    if (!existsSync(src)) return null
    const dir = rtDir || process.env.NICO_RT_ROOT || join(process.env.NICO_HOME || join(homedir(), '.dsh', 'nico'), 'rt')
    mkdirSync(dir, { recursive: true })
    const out = join(dir, 'nico-exec')
    if (!force && existsSync(out) && statSync(out).mtimeMs >= statSync(src).mtimeMs) return out
    const args = ['-O', '-swift-version', '5', '-parse-as-library', src, '-o', out]
    let r = spawnSyncImpl('swiftc', args, { encoding: 'utf8', timeout: 180000 })
    if (r?.error || r?.status !== 0) r = spawnSyncImpl('/usr/bin/swiftc', args, { encoding: 'utf8', timeout: 180000 })
    if (r?.status === 0 && existsSync(out)) return out
    return null
  } catch { return null }
}

// Verbs after which a fresh screenshot and element table should be fetched.
const REFRESH_VERBS = new Set(['click', 'move', 'drag', 'scroll', 'type', 'press', 'hold', 'release', 'wait', 'open', 'focus', 'inspect'])

function abortError() {
  const e = new Error('This operation was aborted')
  e.name = 'AbortError'
  return e
}

export function createNativeExecutor(options = {}) {
  let helperPath = options.helperPath || DEFAULT_HELPER
  const mode = options.mode || 'background'
  if (!MODES.includes(mode)) throw new TypeError('unknown executor mode: ' + mode)
  const settleMs = options.settleMs ?? 300
  const captureDir = options.captureDir || join(tmpdir(), 'nico-frames-' + process.pid)
  const quality = options.quality ?? 0.6
  const limit = options.limit ?? 200
  const spawnImpl = options.spawn || nodeSpawn
  const keepFrames = options.keepFrames ?? 4
  const scope = options.scope || '' // allowed apps (bundle id or name, comma separated); '' = any
  const timeoutMs = options.timeoutMs ?? 30000 // per-request deadline; a hung helper becomes an error, not a hang

  let child = null
  let stdoutBuf = ''
  let stderrBuf = ''
  let nextId = 1
  let closed = false
  let queue = Promise.resolve()
  let execQueue = Promise.resolve()
  let frameSeq = 0
  const pending = new Map() // id -> { resolve, reject, cleanup }
  const ignored = new Set()
  const eventListeners = new Set()
  if (typeof options.onEvent === 'function') eventListeners.add(options.onEvent)

  function failAll(err) {
    for (const [, p] of pending) { p.cleanup(); p.reject(err) }
    pending.clear()
  }

  function ensureChild() {
    if (child) return child
    if (closed) throw new Error('executor is closed')
    if (!existsSync(helperPath)) {
      // Default install path: compile the packaged Swift source once on demand.
      if (options.autoBuild === true || !options.helperPath) {
        const built = (options.buildHelper || buildHelperIfNeeded)()
        if (built) helperPath = built
      }
      if (!existsSync(helperPath)) {
        throw new Error('native executor helper not found: ' + helperPath + ' (run node scripts/build-executor.mjs)')
      }
    }
    stdoutBuf = ''
    stderrBuf = ''
    // Array form: no shell is involved. stdin/stdout are dedicated pipes.
    const c = spawnImpl(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    child = c
    c.stdout.setEncoding('utf8')
    c.stdout.on('data', (chunk) => {
      stdoutBuf += chunk
      let i
      while ((i = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, i).trim()
        stdoutBuf = stdoutBuf.slice(i + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg && msg.id === undefined && typeof msg.event === 'string') {
          // Asynchronous event from the helper (e.g. the input watch): no id.
          for (const fn of [...eventListeners]) { try { fn(msg) } catch {} }
          continue
        }
        const id = msg?.id
        if (ignored.has(id)) { ignored.delete(id); continue }
        const p = pending.get(id)
        if (!p) continue
        pending.delete(id)
        p.cleanup()
        if (msg.ok === true) p.resolve(msg.result)
        else p.reject(new Error(msg.error || 'native executor error'))
      }
    })
    c.stderr.setEncoding('utf8')
    c.stderr.on('data', (chunk) => { stderrBuf = (stderrBuf + chunk).slice(-4000) })
    c.on('error', (err) => {
      // A spawn error (e.g. EACCES) emits 'error' and may never emit 'exit':
      // drop the child so the next call spawns a fresh one. Stale children
      // (already replaced or killed after a timeout) must not touch new calls.
      if (child !== c) return
      child = null
      failAll(err)
    })
    c.on('exit', (code, signal) => {
      if (child !== c) return   // killed/replaced child: its pending calls were already failed
      child = null
      const tail = stderrBuf.trim().split('\n').slice(-3).join(' | ')
      failAll(new Error('native executor exited (code ' + code + (signal ? ', ' + signal : '') + ')' + (tail ? ': ' + tail : '')))
    })
    return c
  }

  function call(method, params = {}, signal) {
    if (signal?.aborted) return Promise.reject(abortError())
    const run = () => new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(abortError()); return }
      let c
      try { c = ensureChild() } catch (e) { reject(e); return }
      const id = nextId++
      let timer = null
      const onAbort = () => {
        if (!pending.has(id)) return
        pending.delete(id)
        ignored.add(id)
        reject(abortError())
      }
      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort)
        if (timer) { clearTimeout(timer); timer = null }
      }
      pending.set(id, { resolve, reject, cleanup })
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          cleanup()
          const e = new Error('native executor request timed out after ' + timeoutMs + 'ms (' + method + ')')
          e.code = 'EXECUTOR_TIMEOUT'
          // A wedged helper is useless: kill it so the next call starts fresh.
          // failAll first so every other pending call gets a clear error too.
          const c = child
          if (c) {
            child = null
            try { c.kill('SIGKILL') } catch {}
            failAll(e)
            queue = Promise.resolve()
            execQueue = Promise.resolve()
          }
          reject(e)
        }, timeoutMs)
        timer.unref?.()
      }
      try {
        c.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      } catch (e) {
        pending.delete(id); cleanup(); reject(e)
      }
    })
    const p = queue.then(run, run)
    queue = p.then(() => {}, () => {})
    return p
  }

  function frameFile() {
    mkdirSync(captureDir, { recursive: true })
    frameSeq++
    const file = join(captureDir, 'frame-' + frameSeq + '.jpg')
    // Prune old frames beyond keepFrames.
    try {
      const files = readdirSync(captureDir).filter((f) => /^frame-\d+\.jpg$/.test(f))
        .map((f) => ({ f, m: statSync(join(captureDir, f)).mtimeMs })).sort((a, b) => a.m - b.m)
      while (files.length >= keepFrames) { const old = files.shift(); rmSync(join(captureDir, old.f), { force: true }) }
    } catch {}
    return file
  }

  async function capture(signal) {
    const path = frameFile()
    const r = await call('capture', { path, quality }, signal)
    return { path: r.path, width: r.width, height: r.height, scale: r.scale, originX: r.originX, originY: r.originY, app: r.app || {}, t: Date.now() }
  }

  async function elements(signal, elLimit = limit) {
    const r = await call('elements', { limit: elLimit }, signal)
    const map = new Map()
    for (const row of r.elements || []) map.set(row.id, row)
    return { app: r.app || {}, elements: map }
  }

  function execute(cmd, ctx = {}) {
    // Serialize the whole action + refresh sequence, not just the RPC.
    const run = () => executeInner(cmd, ctx)
    const p = execQueue.then(run, run)
    execQueue = p.then(() => {}, () => {})
    return p
  }

  async function executeInner(cmd, ctx = {}) {
    const verb = cmd?.verb
    const signal = ctx?.signal
    if (verb === 'say' || verb === 'done' || verb === 'note' || verb === 'task') {
      return { ok: true, summary: verb + ' (not a physical action)' }
    }
    const frame = ctx?.frame || {}
    // The planner planned from ctx.frame; if the user switched apps since then,
    // the helper refuses the input instead of acting on the wrong window.
    const expectedApp = frame?.app?.bundleId || frame?.app?.name || ''
    const res = await call('execute', { cmd, mode, frame, settleMs, scope, expectedApp }, signal)
    const out = { ok: res.ok !== false, summary: res.summary || '' }
    if (out.ok && REFRESH_VERBS.has(verb) && mode !== 'dry-run' && mode !== 'guide') {
      const nextFrame = await capture(signal)
      const nextEls = await elements(signal)
      out.frame = nextFrame
      out.elements = nextEls.elements
      out.app = nextEls.app
      out.settled = true
    }
    return out
  }

  async function close() {
    if (closed) return
    closed = true
    const c = child
    if (!c) return
    child = null
    failAll(new Error('executor closed'))
    try { c.stdin.write(JSON.stringify({ id: nextId++, method: 'quit', params: {} }) + '\n'); c.stdin.end() } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { c.kill('SIGKILL') } catch {} resolve() }, 500)
      c.once('exit', () => { clearTimeout(t); resolve() })
    })
  }

  return {
    get mode() { return mode },
    get settleMs() { return settleMs },
    get child() { return child },
    start() { ensureChild(); return true },
    status(signal) { return call('status', {}, signal) },
    resolveApp(name, signal) { return call('resolveApp', { name }, signal) },
    async listApps(signal) { const r = await call('listApps', {}, signal); return Array.isArray(r?.apps) ? r.apps : [] },
    watch(params = {}, signal) { return call('watch', params, signal) },
    unwatch(signal) { return call('unwatch', {}, signal) },
    onEvent(fn) { if (typeof fn === 'function') eventListeners.add(fn); return () => eventListeners.delete(fn) },
    capture,
    elements,
    execute,
    close,
  }
}