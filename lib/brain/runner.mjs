// Voice → brain glue: one utterance in, one reply out. Tries the zero-model
// instant matcher first (after capturing a fresh frame only when the command
// needs screen coordinates), otherwise runs the streaming planner over the
// native executor. The helper is spawned lazily by the first actual task, so
// nothing touches the screen while the hotkey is held or idle.
import { homedir } from 'node:os'
import { join } from 'node:path'
import { matchInstant } from './instant.mjs'
import { runTask } from './loop.mjs'
import { createGate } from './gate.mjs'
import { createNativeExecutor, MODES } from './executor.mjs'
import { createDecider } from './decider.mjs'
import { missingPermissions, permissionMessage, openPermissionSettings } from './permission.mjs'
import { createFrameStream } from './frame-stream.mjs'

// Requests that need files, shell or long-running knowledge work belong to the
// DSH session (the long-tail escape hatch); the planner only drives the UI.
const LONG_TAIL = /(终端|命令行|shell|git\b|npm\b|pip\b|运行.{0,8}(脚本|命令)|写(一个|个)?(脚本|文件)|创建(一个|个)?文件|删除(这个|那个)?文件|重命名|解压|压缩包|查看(日志|文件夹)|改代码|跑测试)/i

export function isLongTailRequest(text) {
  return LONG_TAIL.test(String(text ?? ''))
}

export function instantToCommand(action, frame) {
  if (!action) return null
  if (action.verb === 'press') return { verb: 'press', key: action.key }
  if (action.verb === 'open') return { verb: 'open', text: action.text }
  if (action.verb === 'type') return { verb: 'type', text: action.text }
  if (action.verb === 'scroll') {
    if (!frame || !frame.width || !frame.height) return null
    const amountPx = action.amount === 'end' ? 5000 : action.amount === 'little' ? 140 : 500
    const dir = action.direction || 'down'
    const dx = dir === 'left' ? -amountPx : dir === 'right' ? amountPx : 0
    const dy = dir === 'down' ? -amountPx : dir === 'up' ? amountPx : 0
    return { verb: 'scroll', x: Math.round(frame.width / 2), y: Math.round(frame.height / 2), dx, dy }
  }
  return null
}

export function createBrainRunner(options = {}) {
  // Config leaves may arrive as live references ({ get() }); unwrap defensively.
  const rawMode = options.mode && typeof options.mode === 'object' && typeof options.mode.get === 'function' ? options.mode.get() : options.mode
  const mode = rawMode || process.env.NICO_BRAIN_MODE || 'drive'
  if (!MODES.includes(mode)) throw new TypeError('unknown brain mode: ' + mode)
  const planner = options.planner || null
  const maxTurns = options.maxTurns ?? Number(process.env.NICO_BRAIN_MAX_TURNS || 12)
  const logPath = options.logPath === undefined ? join(process.env.NICO_HOME || homedir(), '.dsh', 'nico', 'tasks.jsonl') : options.logPath
  // The safety gate consults the injected (fast model) risk decider when given;
  // createGate already fails closed on unknown answers and errors.
  const gate = options.gate || createGate({ decide: options.riskModel || options.decide })
  const confirm = options.confirm || (() => false) // no confirmation UI yet: fail closed
  const decider = options.decider || createDecider({ completeModel: options.completeModel, addressed: options.addressedModel })
  const longTail = options.longTail || isLongTailRequest
  const executorOptions = { ...(options.executor || {}) }
  if (!executorOptions.mode) executorOptions.mode = mode
  let executor = null
  let last = null
  let betweenFrames = null

  const getExecutor = () => {
    if (!executor) executor = options.executorInstance || createNativeExecutor(executorOptions)
    return executor
  }

  async function runInstant(text, { signal, onProgress }) {
    const frame0 = getExecutor()
    // Commands that need a point on screen request the frame first; key/open/type don't.
    let frame = null
    let elements = null
    const pre = matchInstant(text, { last })
    if (!pre || !pre.action) return null
    const needsFrame = pre.action.verb === 'scroll' || pre.action.repeat
    if (needsFrame) {
      frame = await frame0.capture(signal)
      const el = await frame0.elements(signal)
      elements = el.elements
      // viewport centre sanity: never act on a frame that is not the requested app
    }
    const cmd = instantToCommand(pre.action, frame)
    if (!cmd) return null
    // extra safety for scroll: need a frame
    if (cmd.verb === 'scroll' && !frame) return null
    // A spoken app name can be an ASR mishearing ("Luck" for "Lark"). Only
    // fast-path an open whose target really is an installed app; otherwise
    // let the planner resolve it against the installed-apps list (or ask).
    if (cmd.verb === 'open' && typeof frame0.resolveApp === 'function') {
      let found = null
      try { found = await frame0.resolveApp(cmd.text, signal) } catch {}
      if (!found || found.found !== true) {
        if (planner) return null
        return { handled: true, ok: false, reply: '没有找到叫“' + String(cmd.text).slice(0, 30) + '”的应用，请再说一次准确的名字。', reason: 'app-not-found', via: 'instant' }
      }
      if (found.name) cmd.text = found.name
    }
    const decision = await gate.assess(cmd, { task: text, frame, elements, signal })
    if (decision.verdict !== 'allow') {
      return { handled: true, ok: false, reply: decision.reason || '这个操作需要确认。', reason: 'gated', via: 'instant' }
    }
    onProgress?.({ kind: 'tool', callId: 'instant-1', tool: cmd.verb, input: { command: text } })
    const res = await getExecutor().execute(cmd, { frame, elements, signal })
    onProgress?.({ kind: 'tool-result', callId: 'instant-1', status: res.ok ? 'ok' : 'error' })
    if (res.ok) last = { action: { ...pre.action } }
    return { handled: true, ok: res.ok !== false, reply: res.ok === false ? '没做成：' + (res.summary || '操作失败') : '好了。', reason: res.ok === false ? 'executor-error' : 'instant', via: 'instant', commands: [{ verb: cmd.verb, raw: text, status: res.ok ? 'ok' : 'error' }] }
  }

  async function run(text, { signal: externalSignal, onProgress } = {}) {
    if (!text || !String(text).trim()) return { handled: true, ok: true, reply: '', via: 'empty' }
    if (longTail(text)) return { handled: false, reason: 'long-tail' }
    // Internal abort: driven by the caller's signal or by the input watch (Esc
    // twice = stop, any other human input = pause). Cleaning up the caller's
    // listener and the helper watch happens in finally below.
    const taskAc = new AbortController()
    let stopReason = null
    const onExternalAbort = () => { if (!stopReason) stopReason = 'caller'; taskAc.abort() }
    if (externalSignal) {
      if (externalSignal.aborted) taskAc.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const sig = taskAc.signal
    let offWatch = null
    let watching = false
    let frameStream = null
    try {
      // Permission check before ANY screen access or input — instant commands
      // included. A clear, actionable reply instead of an opaque screencapture
      // / AX error. Advisory for old helpers/fakes without status(): they skip.
      if (options.checkPermissions !== false) {
        try {
          const st = await getExecutor().status(sig)
          const missing = missingPermissions(st, { mode })
          if (missing.length) {
            if (options.openSettingsOnMissing) for (const k of [...new Set(missing)]) openPermissionSettings(k)
            return { handled: true, ok: false, reply: permissionMessage(missing), reason: 'permission', missing, via: 'permission' }
          }
        } catch { /* advisory only */ }
      }
      const quick = await runInstant(text, { signal: sig, onProgress })
      if (quick) return quick
      if (!planner) return { handled: false }
      const ex = getExecutor()
      // Input watch: active only while this task runs. Events from the helper
      // carry no id; a stop/pause aborts the task at the next await boundary.
      try {
        if (typeof ex.watch === 'function') {
          await ex.watch({ escWindowMs: 600, moveThresholdPx: 40 }, sig)
          watching = true
          offWatch = typeof ex.onEvent === 'function' ? ex.onEvent((ev) => {
            if (sig.aborted) return
            if (ev && ev.event === 'stop') { stopReason = 'stop'; taskAc.abort() }
            else if (ev && ev.event === 'input') { stopReason = 'input'; taskAc.abort() }
          }) : null
        }
      } catch { /* watch is optional: an old helper or a fake never blocks the task */ }
      let installedApps = null
      try { if (typeof ex.listApps === 'function') installedApps = await ex.listApps(sig) } catch {}
      const frame = await ex.capture(sig)
      const { elements, app } = await ex.elements(sig)
      // During the task only: sample the screen between actions; keep the
      // newest changed frame for the next planning turn (never while idle).
      const stream = options.frameStreamInstance || (options.frameStream === false ? null : createFrameStream({
        capture: () => ex.capture(),
        intervalMs: options.frameIntervalMs ?? 700,
        onChange: (f) => { try { options.onFreshFrame?.(f) } catch {} },
      }))
      frameStream = stream
      if (stream) { stream.start(frame); betweenFrames = () => stream.latest }
      let commandSeq = 0
      const callIds = new Map()
      const result = await runTask({
        task: text,
        plan: (ctx) => planner({ ...ctx, installedApps }),
        execute: (cmd, ctx) => ex.execute(cmd, ctx),
        gate,
        confirm,
        frame,
        elements: elements,
        maxTurns,
        signal: sig,
        betweenFrames: betweenFrames,
        logPath: logPath || null,
        onEvent: (ev) => {
          if (!onProgress) return
          if (ev.type === 'command' && ev.cmd) {
            commandSeq++
            const id = 'brain-' + ev.index
            callIds.set(ev.index, id)
            onProgress({ kind: 'tool', callId: id, tool: ev.cmd.verb, input: { command: ev.cmd.raw } })
          } else if (ev.type === 'result' || ev.type === 'denied' || ev.type === 'confirm-required' || ev.type === 'skipped') {
            const id = callIds.get(ev.index) || ('brain-' + ev.index)
            onProgress({ kind: 'tool-result', callId: id, status: ev.type === 'result' ? (ev.ok ? 'ok' : 'error') : 'denied' })
          }
        },
      })
      if (sig.aborted || result.reason === 'aborted') {
        const reply = stopReason === 'stop' ? '已停止。' : stopReason === 'input' ? '检测到你在操作，已暂停。' : '已停止。'
        return { handled: true, ok: false, reply, reason: 'aborted', via: 'planner', stopReason }
      }
      const anyActed = (result.commands || []).some((c) => c.dispatch != null || c.status === 'ok' || c.status === 'error')
      if (result.reason === 'error' && !anyActed) {
        // No command ran and the model stream failed: hand the whole utterance
        // to the caller's DSH session fallback instead of swallowing it.
        return { handled: false, error: String(result.error || 'model error') }
      }
      const reply = result.summary || result.spoken.at(-1) || (result.ok ? '好了。' : '没完成。')
      const completion = await decider.isComplete({ ...result, task: text })
      if (result.ok && result.turns >= 1) last = null
      return { handled: true, ok: result.ok !== false, reply, reason: result.reason, via: 'planner', commands: result.commands.map((c) => ({ verb: c.verb, raw: c.raw, status: c.status })), turns: result.turns, done: completion.done === true }
    } catch (e) {
      if (e?.name === 'AbortError' || sig.aborted) return { handled: true, ok: false, reply: stopReason === 'input' ? '检测到你在操作，已暂停。' : '已停止。', reason: 'aborted', via: 'error', stopReason }
      return { handled: false, error: String(e?.message || e) }
    } finally {
      try { frameStream?.stop() } catch {}
      betweenFrames = null
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
      try { offWatch?.() } catch {}
      if (watching) {
        try {
          await Promise.race([getExecutor().unwatch(), new Promise((r) => setTimeout(r, 1500))])
        } catch {}
      }
    }
  }

  return {
    run,
    get last() { return last },
    get executor() { return executor },
    get plannerAvailable() { return !!planner },
    async close() { try { betweenFrames = null } catch {}
      if (executor) { await executor.close(); executor = null } },
  }
}