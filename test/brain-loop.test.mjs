import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTask } from '../lib/brain/loop.mjs'
import { createGate } from '../lib/brain/gate.mjs'

const frame = { width: 1000, height: 800, t: 10 }
const never = () => new Promise(() => {})

test('a command executes while the planner is still streaming', { timeout: 2000 }, async () => {
  let resolveExecuted
  const executed = new Promise((r) => { resolveExecuted = r })
  const events = []
  async function* plan() {
    yield 'click 10 10\n'
    await executed
    yield 'done "clicked"\n'
  }
  const result = await runTask({
    task: 'click the thing', frame, plan,
    execute: async (cmd) => { events.push('exec:' + cmd.verb); resolveExecuted(); return { ok: true, summary: 'clicked' } },
    onEvent: (e) => events.push(e.type + (e.cmd ? ':' + e.cmd.verb : '')),
  })
  assert.equal(result.ok, true)
  assert.equal(result.reason, 'done')
  assert.equal(result.summary, 'clicked')
  assert.ok(events.indexOf('dispatch:click') < events.indexOf('command:done'), 'dispatch must precede the done line: ' + events.join(','))
  const click = result.commands.find((c) => c.verb === 'click')
  assert.equal(click.status, 'ok')
  assert.ok(click.lineDone <= click.gateStart)
  assert.ok(click.gateStart <= click.gateDone)
  assert.ok(click.gateDone <= click.dispatch)
  assert.ok(click.dispatch <= click.settled)
})

test('a line split across chunks is still executed, and results are serialized', { timeout: 2000 }, async () => {
  let active = 0, maxActive = 0
  const ran = []
  async function* plan() {
    yield 'click 1'
    yield ' 1\n'
    yield 'click 2 2\nclick 3 3\n'
    yield 'done "all done"\n'
  }
  const result = await runTask({
    task: 'clicks', frame, plan,
    execute: async (cmd) => {
      active++; maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 12))
      ran.push([cmd.x, cmd.y])
      active--
      return { ok: true, summary: 'moved' }
    },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(ran, [[1, 1], [2, 2], [3, 3]])
  assert.equal(maxActive, 1, 'executor must never overlap')
})

test('lines after done never execute and the stream is closed early', { timeout: 2000 }, async () => {
  const ran = []
  let closedEarly = false
  async function* plan() {
    try {
      yield 'click 4 4\ndone "done here"\nclick 5 5\n'
      yield 'click 6 6\n'
    } finally { closedEarly = true }
  }
  const result = await runTask({
    task: 'click', frame, plan,
    execute: async (cmd) => { ran.push([cmd.x, cmd.y]); return { ok: true } },
  })
  assert.deepEqual(ran, [[4, 4]])
  assert.equal(result.summary, 'done here')
  assert.equal(result.ok, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(closedEarly, true, 'the generator should be closed rather than drained after done')
})

test('a rejected command skips the rest of its reply, then the next turn can recover', { timeout: 2000 }, async () => {
  const seen = []
  const ran = []
  async function* plan(ctx) {
    seen.push({ turn: ctx.turn, history: ctx.history.map((h) => h.text) })
    if (ctx.turn === 1) yield 'click 99999 0\ndone "must not run"\nclick 1 1\n'
    else yield 'move 2 2\ndone "fixed"\n'
  }
  const result = await runTask({
    task: 'click', frame, plan,
    execute: async (cmd) => { ran.push(cmd.verb); return { ok: true } },
  })
  assert.equal(result.ok, true)
  assert.equal(result.turns, 2)
  assert.equal(result.reason, 'done')
  assert.deepEqual(ran, ['move'])
  assert.equal(seen.length, 2)
  assert.ok(seen[1].history.some((t) => /Rejected: click 99999 0/.test(t)))
  assert.deepEqual(result.commands.map((c) => c.verb), ['move', 'done'])
})

test('the safety gate runs as soon as a line arrives, before the stream ends', { timeout: 2000 }, async () => {
  let resolveGate
  const gateStarted = new Promise((r) => { resolveGate = r })
  const order = []
  async function* plan() {
    yield 'click 10 10\n'
    await gateStarted
    yield 'done "ok"\n'
  }
  const result = await runTask({
    task: 'click', frame, plan,
    gate: async (cmd) => { order.push('gate:' + cmd.verb); resolveGate(); return { verdict: 'allow' } },
    execute: async () => { order.push('exec'); return { ok: true } },
  })
  assert.equal(result.ok, true)
  assert.deepEqual(order, ['gate:click', 'exec'])
})

test('gate deny and unconfirmed confirm never reach the executor; an explicitly confirmed one does', { timeout: 2000 }, async () => {
  const ran = []
  const confirmCalls = []
  const gate = createGate({ decide: (cmd) => {
    if (cmd.verb === 'click') return { verdict: 'deny', reason: 'not allowed' }
    if (cmd.verb === 'press') return { verdict: 'confirm', reason: 'risky' }
    return { verdict: 'allow' }
  } })
  async function* plan() { yield 'click 1 1\npress Cmd+Q\nmove 3 3\nsay "hi"\ndone "ok"\n' }
  const result = await runTask({
    task: 'mixed', frame, plan, gate,
    execute: async (cmd) => { ran.push(cmd.verb); return { ok: true } },
    confirm: async (cmd, decision) => { confirmCalls.push(cmd.verb); return false },
  })
  assert.deepEqual(ran, ['move'])
  assert.deepEqual(confirmCalls, ['press'])
  assert.equal(result.ok, true)
  assert.deepEqual(result.spoken, ['hi'])
  const statuses = Object.fromEntries(result.commands.filter((c) => c.verb !== 'say' && c.verb !== 'done').map((c) => [c.verb, c.status]))
  assert.equal(statuses.click, 'denied')
  assert.equal(statuses.press, 'confirm-required')
  assert.equal(statuses.move, 'ok')
  assert.equal(result.commands.find((c) => c.verb === 'click').dispatch, undefined)

  // With a confirmer that accepts, the same press runs.
  ran.length = 0
  async function* plan2() { yield 'press Cmd+Q\ndone "ok"\n' }
  const result2 = await runTask({
    task: 'quit', frame, plan: plan2, gate,
    execute: async (cmd) => { ran.push(cmd.verb); return { ok: true } },
    confirm: async () => true,
  })
  assert.deepEqual(ran, ['press'])
  assert.equal(result2.ok, true)
})

test('gate errors fail closed', { timeout: 2000 }, async () => {
  const ran = []
  async function* plan() { yield 'click 1 1\ndone "ok"\n' }
  const result = await runTask({
    task: 'x', frame, plan,
    gate: async () => { throw new Error('gate down') },
    execute: async () => { ran.push(1); return { ok: true } },
  })
  assert.deepEqual(ran, [])
  assert.equal(result.ok, true)
  assert.equal(result.commands.find((c) => c.verb === 'click').status, 'denied')
})

test('multi-turn: fresh frames and results flow into the next plan call', { timeout: 2000 }, async () => {
  const framesSeen = []
  const histories = []
  async function* plan(ctx) {
    framesSeen.push(ctx.frame)
    histories.push(ctx.history)
    if (ctx.turn === 1) yield 'move 10 10\n'
    else yield 'done "second turn done"\n'
  }
  const frame2 = { width: 640, height: 480, t: 250 }
  const result = await runTask({
    task: 'move and finish', frame, plan,
    execute: async () => ({ ok: true, summary: 'new screen', frame: frame2, elements: new Map() }),
  })
  assert.equal(result.ok, true)
  assert.equal(result.turns, 2)
  assert.equal(framesSeen.length, 2)
  assert.equal(framesSeen[0], frame)
  assert.equal(framesSeen[1], frame2)
  assert.ok(histories[1].some((h) => h.role === 'assistant'))
  assert.ok(histories[1].some((h) => h.role === 'tool' && /move 10 10/.test(h.text)))
})

test('a failing executor is recorded and the planner can recover', { timeout: 2000 }, async () => {
  const seen = []
  async function* plan(ctx) {
    if (ctx.turn === 1) yield 'click 1 1\n'
    else { seen.push(ctx.history); yield 'done "retried"\n' }
  }
  const result = await runTask({
    task: 'click', frame, plan,
    execute: async () => { throw new Error('no such app') },
  })
  assert.equal(result.ok, true)
  assert.equal(result.commands[0].status, 'error')
  assert.ok(seen[0].some((h) => /no such app/.test(h.text)))
})

test('abort stops the run even if the stream never yields again', { timeout: 2000 }, async () => {
  const ac = new AbortController()
  async function* plan() {
    yield 'move 1 1\n'
    await never()
  }
  const result = await runTask({
    task: 'move', frame, plan, signal: ac.signal,
    execute: async () => { ac.abort(); return { ok: true } },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'aborted')
})

test('maxTurns bounds a planner that never writes done', { timeout: 2000 }, async () => {
  async function* plan() { yield 'wait 1\n' }
  const result = await runTask({
    task: 'wait', frame, plan, maxTurns: 2,
    execute: async () => ({ ok: true }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'max-turns')
  assert.equal(result.turns, 2)
  assert.equal(result.commands.length, 2)
})

test('a reply with no commands is no-progress, and a throwing plan is an error', { timeout: 2000 }, async () => {
  async function* prose() { yield 'I think you should click the button.\n' }
  const a = await runTask({ task: 'x', frame, plan: prose, execute: async () => ({ ok: true }) })
  assert.equal(a.ok, false); assert.equal(a.reason, 'no-progress'); assert.equal(a.turns, 1)
  async function* bad() { yield 'click 1 1\n'; throw new Error('stream died') }
  const b = await runTask({ task: 'x', frame, plan: bad, execute: async () => ({ ok: true }) })
  assert.equal(b.ok, false); assert.equal(b.reason, 'error'); assert.match(b.error, /stream died/)
})

test('six-clock log is persisted as JSONL', { timeout: 2000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nico-brain-log-'))
  const logPath = join(dir, 'tasks.jsonl')
  let clock = 0
  async function* plan() { clock += 5; yield 'click 10 10\n'; clock += 5; yield 'done "ok"\n' }
  const result = await runTask({
    task: 'logged', frame, plan, logPath,
    now: () => clock,
    execute: async () => { clock += 7; return { ok: true, summary: 'clicked' } },
  })
  assert.equal(result.ok, true)
  const line = JSON.parse(readFileSync(logPath, 'utf8').trim())
  assert.equal(line.task, 'logged')
  assert.equal(line.ok, true)
  assert.equal(line.reason, 'done')
  assert.equal(line.commands[0].verb, 'click')
  for (const k of ['observed', 'lineStart', 'lineDone', 'queued', 'gateStart', 'gateDone', 'dispatch', 'settled']) {
    assert.equal(typeof line.commands[0][k], 'number', k)
  }
  assert.equal(line.commands[0].observed, 10)
  assert.ok(line.commands[0].lineDone < line.commands[0].settled)
})

test('a changed frame sampled between turns is used for the next planning turn', { timeout: 2000 }, async () => {
  const freshFrame = { width: 1000, height: 800, t: 999 }
  const seen = []
  async function* plan(ctx) {
    seen.push(ctx.frame?.t)
    if (ctx.turn === 1) yield 'move 1 1\n'
    else yield 'done "ok"\n'
  }
  let sampled = 0
  const result = await runTask({ task: 'move', frame: { width: 1000, height: 800, t: 10 }, plan, execute: async () => ({ ok: true }), betweenFrames: async () => { sampled++; return freshFrame } })
  assert.equal(result.ok, true)
  assert.equal(sampled, 1, 'betweenFrames called once between turn 1 and 2 (not before turn 1)')
  assert.deepEqual(seen, [10, 999])
})

test('a stale between-turn frame (older than current) is ignored', { timeout: 2000 }, async () => {
  const seen = []
  async function* plan(ctx) { seen.push(ctx.frame?.t); if (ctx.turn === 1) yield 'move 1 1\n'; else yield 'done "ok"\n' }
  // the executed action returns a frame newer than the between-turn sample
  await runTask({ task: 'move', frame: { width: 1000, height: 800, t: 10 }, plan, execute: async () => ({ ok: true, frame: { width: 1000, height: 800, t: 50 } }), betweenFrames: async () => ({ width: 1000, height: 800, t: 20 }) })
  assert.deepEqual(seen, [10, 50])
})
