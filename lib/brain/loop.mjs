// Streaming planner loop (Freefall-style, initiated by the push-to-talk
// release). One planner turn streams line commands; every complete line is
// dispatched immediately, serialized through the executor, with the safety
// gate assessed as soon as the line arrives. Results and fresh frames flow
// into the next planning turn until the model writes done.
import { LineParser } from './line-parser.mjs'
import { createGate } from './gate.mjs'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

function round1(n) { return Math.round(n * 10) / 10 }

export function normalizeDecision(r) {
  if (!r || typeof r !== 'object' || !['allow', 'confirm', 'deny'].includes(r.verdict)) {
    return { verdict: 'deny', reason: 'gate returned an unknown verdict' }
  }
  return { verdict: r.verdict, reason: typeof r.reason === 'string' ? r.reason : '' }
}

async function nextWithAbort(iterator, signal) {
  if (!signal) {
    try { return { ok: true, result: await iterator.next() } } catch (error) { return { ok: false, error } }
  }
  if (signal.aborted) return { aborted: true }
  let onAbort
  const abortP = new Promise((resolve) => { onAbort = () => resolve({ aborted: true }) })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const nextP = Promise.resolve().then(() => iterator.next())
    const mapped = nextP.then((result) => ({ ok: true, result }), (error) => ({ ok: false, error }))
    // If abort wins the race this next() may still settle later: swallow it.
    nextP.catch(() => {})
    return await Promise.race([mapped, abortP])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function closeIterator(iterator) {
  try {
    const r = iterator && typeof iterator.return === 'function' ? iterator.return() : null
    if (r && typeof r.catch === 'function') r.catch(() => {})
  } catch {}
}

const ABORTED = Symbol('aborted')

// Race a promise against the task signal. If abort wins, the underlying
// promise keeps whatever cleanup it can do (receivers get the signal in their
// context) but the loop stops waiting for it and runTask returns promptly.
export function withAbort(promise, signal) {
  const p = Promise.resolve(promise)
  if (!signal) return p
  if (signal.aborted) { p.catch(() => {}); return Promise.resolve(ABORTED) }
  let onAbort
  const aborted = new Promise((resolve) => { onAbort = () => resolve(ABORTED) })
  p.catch(() => {})
  signal.addEventListener('abort', onAbort, { once: true })
  return Promise.race([p, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

export async function runTask(options = {}) {
  const {
    task = '', plan, execute, gate, confirm = null, frame = null, elements = null,
    maxTurns = 12, signal, onEvent, logPath = null,
    now = () => performance.now(),
  } = options
  if (typeof plan !== 'function') throw new TypeError('runTask: plan must be a function')
  if (typeof execute !== 'function') throw new TypeError('runTask: execute must be a function')
  const gateObj = !gate ? createGate() : (typeof gate === 'function' ? { assess: gate } : gate)
  if (!gateObj || typeof gateObj.assess !== 'function') throw new TypeError('runTask: gate must provide assess()')

  const t0 = now()
  const stamp = () => round1(now() - t0)
  const aborted = () => signal?.aborted === true

  const history = []
  const log = {
    task, startedAt: new Date().toISOString(), ok: false, reason: 'no-progress',
    turns: 0, summary: '', spoken: [], notes: [], commands: [], history: [],
  }
  let summary = ''
  let finalReason = null
  let errorText = null
  let currentFrame = frame
  let currentElements = elements
  let turn = 0

  const emit = (type, data = {}) => {
    if (typeof onEvent !== 'function') return
    try { onEvent({ type, ...data, at: stamp() }) } catch {}
  }
  // Optional source of the newest screen frame (change-gated sampler). At the
  // start of each new planning turn the freshest frame is used when it is
  // newer than the one in hand.
  const between = options.betweenFrames || null

  try {
    for (turn = 1; turn <= maxTurns; turn++) {
      log.turns = turn
      if (aborted()) { finalReason = 'aborted'; break }
      if (turn > 1 && typeof between === 'function') {
        try {
          const fresh = await between()
          if (fresh && (currentFrame?.t == null || fresh.t > currentFrame.t)) {
            currentFrame = fresh
            if (currentElements == null) currentElements = null
            emit('fresh-frame', { turn, t: fresh.t })
          }
        } catch {}
      }

      const parser = new LineParser({
        width: currentFrame?.width ?? undefined,
        height: currentFrame?.height ?? undefined,
        elements: currentElements,
      })
      const turnContext = { task, turn, frame: currentFrame, app: currentFrame?.app ?? null, elements: currentElements, signal }
      let turnText = ''
      let sawCommand = false
      let sawAction = false
      let sawRejected = false
      let sawDone = false
      let lineStart = null

      // Per-turn queue: the dispatcher starts as soon as a command lands.
      const pending = []
      let closed = false
      let notify = null
      const wake = () => { if (notify) { const n = notify; notify = null; n() } }
      const waitForWork = () => new Promise((resolve) => { notify = resolve })

      const dispatcher = (async () => {
        for (;;) {
          if (aborted()) break
          while (pending.length === 0 && !closed) {
            const woke = await withAbort(waitForWork(), signal)
            if (woke === ABORTED || aborted()) break
          }
          if (aborted()) break
          if (pending.length === 0 && closed) break
          const item = pending.shift()
          const { cmd, timing } = item
          let decision
          try {
            const raw = await withAbort(item.decision, signal)
            if (raw === ABORTED || aborted()) { timing.status = 'aborted'; emit('skipped', { cmd, index: timing.index, status: 'aborted' }); break }
            decision = normalizeDecision(raw)
          } catch (e) {
            if (aborted()) { timing.status = 'aborted'; emit('skipped', { cmd, index: timing.index, status: 'aborted' }); break }
            decision = { verdict: 'deny', reason: 'gate error: ' + (e?.message || e) }
          }
          timing.gateDone = stamp()
          timing.verdict = decision.verdict
          if (decision.verdict === 'deny') {
            timing.status = 'denied'
            if (decision.reason) timing.reason = decision.reason
            history.push({ role: 'tool', text: 'Safety gate denied: ' + cmd.raw + ' (' + (decision.reason || 'no reason') + ')' })
            emit('denied', { cmd, index: timing.index, reason: decision.reason })
            continue
          }
          if (decision.verdict === 'confirm') {
            let confirmed = false
            if (typeof confirm === 'function') {
              try {
                const c = await withAbort(Promise.resolve().then(() => confirm(cmd, decision, { ...turnContext })), signal)
                if (c === ABORTED || aborted()) { timing.status = 'aborted'; emit('skipped', { cmd, index: timing.index, status: 'aborted' }); break }
                confirmed = c === true
              } catch { confirmed = false }
            }
            if (!confirmed) {
              timing.status = 'confirm-required'
              if (decision.reason) timing.reason = decision.reason
              history.push({ role: 'tool', text: 'Not run (needs confirmation): ' + cmd.raw + ' (' + (decision.reason || 'confirmation required') + ')' })
              emit('confirm-required', { cmd, index: timing.index, reason: decision.reason })
              continue
            }
          }
          if (aborted()) { timing.status = 'aborted'; break }
          timing.dispatch = stamp()
          emit('dispatch', { cmd, index: timing.index, turn })
          let result
          try {
            const r = await withAbort(Promise.resolve().then(() => execute(cmd, { task, frame: currentFrame, elements: currentElements, turn, signal })), signal)
            if (r === ABORTED || aborted()) { timing.status = 'aborted'; timing.dispatched = true; break }
            result = r
          } catch (e) {
            if (aborted()) { timing.status = 'aborted'; break }
            result = { ok: false, summary: 'executor error: ' + (e?.message || e) }
          }
          if (!result || typeof result !== 'object') result = { ok: false, summary: 'executor returned no result' }
          timing.settled = stamp()
          timing.status = result.ok === false ? 'error' : 'ok'
          if (result.summary) timing.summary = String(result.summary).slice(0, 2000)
          if (result.frame != null) currentFrame = result.frame
          if (result.elements !== undefined) currentElements = result.elements
          history.push({
            role: 'tool',
            text: (result.ok === false ? 'Action failed: ' : 'Action: ') + cmd.raw +
              (result.summary ? ' -> ' + String(result.summary) : ''),
          })
          emit('result', { cmd, index: timing.index, ok: result.ok !== false, summary: result.summary })
        }
        // Mark anything still queued after an abort as skipped.
        for (const item of pending.splice(0)) {
          if (item.timing.status === 'pending') {
            item.timing.status = 'aborted'
            emit('skipped', { cmd: item.cmd, index: item.timing.index, status: 'aborted' })
          }
          try { Promise.resolve(item.decision).catch(() => {}) } catch {}
        }
      })()

      const handle = (parsed) => {
        for (const p of parsed) {
          if (p.kind === 'ignored') { emit('ignored', { raw: p.raw, reason: p.reason }); continue }
          if (p.kind === 'rejected') {
            sawRejected = true
            history.push({ role: 'tool', text: 'Rejected: ' + p.raw + ' — ' + p.reason })
            emit('rejected', { raw: p.raw, reason: p.reason })
            continue
          }
          sawCommand = true
          const timing = {
            index: log.commands.length + 1, verb: p.verb, raw: p.raw, turn,
            observed: currentFrame?.t ?? null, lineStart, lineDone: stamp(), queued: stamp(), status: 'pending',
          }
          log.commands.push(timing)
          emit('command', { cmd: p, index: timing.index, turn })
          if (p.verb === 'done') {
            sawDone = true
            summary = p.summary || ''
            timing.status = 'done'
            continue
          }
          if (p.verb === 'say') {
            log.spoken.push(p.text)
            timing.status = 'meta'
            emit('say', { text: p.text })
            continue
          }
          if (p.verb === 'note') {
            log.notes.push(p.text)
            timing.status = 'meta'
            history.push({ role: 'note', text: p.text })
            emit('note', { text: p.text })
            continue
          }
          if (p.verb === 'task') {
            timing.status = 'meta'
            history.push({ role: 'note', text: 'task ' + p.text })
            emit('task', { text: p.text })
            continue
          }
          // Physical or visual command: gate assessment starts now, even while
          // the model is still writing the rest of this turn.
          sawAction = true
          timing.gateStart = stamp()
          const decision = Promise.resolve().then(() => gateObj.assess(p, { ...turnContext }))
          decision.catch(() => {})
          pending.push({ cmd: p, timing, decision })
          wake()
        }
      }

      let iterator = null
      let planError = null
      try {
        iterator = plan({ task, frame: currentFrame, app: currentFrame?.app ?? null, elements: currentElements, history: history.slice(), turn, signal })
        if (!iterator || typeof iterator[Symbol.asyncIterator] !== 'function' || typeof iterator.next !== 'function') {
          throw new TypeError('plan must return an async iterable of text chunks')
        }
      } catch (e) { planError = e }

      if (!planError) {
        try {
          for (;;) {
            const step = await nextWithAbort(iterator, signal)
            if (step.aborted) break
            if (!step.ok) throw step.error
            if (step.result.done) break
            const value = step.result.value
            if (value == null) continue
            const chunk = String(value)
            turnText += chunk
            if (chunk.trim()) emit('text', { turn, text: chunk })
            if (!parser.buffer.trim() && chunk.trim()) lineStart = stamp()
            const parsed = parser.feed(chunk)
            handle(parsed)
            if (!parser.buffer.trim()) lineStart = null
            if (parser.done) break   // done ends the reply; no need to read more
          }
        } catch (e) { planError = e }
        if (!planError && !aborted() && !parser.done) {
          try { handle(parser.flush()) } catch (e) { planError = e }
        }
      }

      closed = true
      wake()
      await withAbort(dispatcher, signal)
      closeIterator(iterator)

      if (planError) {
        errorText = planError?.message || String(planError)
        finalReason = 'error'
        emit('error', { message: errorText })
        break
      }
      if (aborted()) { finalReason = 'aborted'; break }
      if (turnText.trim()) history.push({ role: 'assistant', text: turnText })
      if (sawDone) { finalReason = 'done'; break }
      if (!sawAction && !sawRejected) { finalReason = 'no-progress'; break }
      if (turn === maxTurns) { finalReason = 'max-turns'; break }
    }
    if (finalReason == null) finalReason = aborted() ? 'aborted' : 'max-turns'
  } catch (e) {
    errorText = e?.message || String(e)
    finalReason = 'error'
    emit('error', { message: errorText })
  }

  log.ok = finalReason === 'done'
  log.reason = finalReason
  log.summary = summary
  log.endedAt = new Date().toISOString()
  log.elapsedMs = stamp()
  log.history = history
  if (errorText) log.error = errorText
  if (logPath) {
    try {
      mkdirSync(dirname(logPath), { recursive: true })
      const { history: _h, ...persisted } = log
      appendFileSync(logPath, JSON.stringify({ ...persisted, history: history.slice(-20) }) + '\n')
    } catch {}
  }
  return { ...log }
}