import test from 'node:test'
import assert from 'node:assert/strict'
import { runTask } from '../lib/brain/loop.mjs'
import { parseLine } from '../lib/brain/grammar.mjs'
import { matchInstant } from '../lib/brain/instant.mjs'

const frame = { width: 1000, height: 800, t: 1 }
const never = () => new Promise(() => {})
const within = (p, ms = 300) => Promise.race([p, new Promise((r) => setTimeout(() => r('HUNG'), ms).unref?.())])

function abortable(plan, opts) {
  const ac = new AbortController()
  const running = runTask({ task: 't', frame, plan, signal: ac.signal, ...opts(ac) })
  return { ac, running }
}

test('abort returns promptly while a safety gate decision is pending', { timeout: 2000 }, async () => {
  let gateEntered
  const entered = new Promise((r) => { gateEntered = r })
  async function* plan() { yield 'click 1 1\n'; await never() }
  const { ac, running } = abortable(plan, (ac) => ({
    gate: async () => { gateEntered(); setTimeout(() => ac.abort(), 20); return never() },
    execute: async () => ({ ok: true }),
  }))
  await entered
  const result = await within(running)
  assert.notEqual(result, 'HUNG', 'runTask must return after abort even if the gate never settles')
  assert.equal(result.reason, 'aborted')
  assert.equal(result.ok, false)
})

test('abort returns promptly while a confirmation prompt is pending', { timeout: 2000 }, async () => {
  let confirmEntered
  const entered = new Promise((r) => { confirmEntered = r })
  async function* plan() { yield 'click 1 1\n'; await never() }
  const { ac, running } = abortable(plan, (ac) => ({
    gate: () => ({ verdict: 'confirm', reason: 'risky' }),
    confirm: async () => { confirmEntered(); setTimeout(() => ac.abort(), 20); return never() },
    execute: async () => ({ ok: true }),
  }))
  await entered
  const result = await within(running)
  assert.notEqual(result, 'HUNG', 'runTask must return after abort while confirm is pending')
  assert.equal(result.reason, 'aborted')
})

test('abort returns promptly even if the executor ignores its signal', { timeout: 2000 }, async () => {
  let execEntered
  const entered = new Promise((r) => { execEntered = r })
  async function* plan() { yield 'click 1 1\n'; await never() }
  const { ac, running } = abortable(plan, (ac) => ({
    gate: () => ({ verdict: 'allow' }),
    execute: async () => { execEntered(); setTimeout(() => ac.abort(), 20); return never() },
  }))
  await entered
  const result = await within(running)
  assert.notEqual(result, 'HUNG', 'runTask must return after abort even when execute hangs')
  assert.equal(result.reason, 'aborted')
  const click = result.commands.find((c) => c.verb === 'click')
  assert.equal(click.status, 'aborted')
})

test('abort is delivered in the gate context and stops later queued commands', { timeout: 2000 }, async () => {
  const ran = []
  let gateSignal = null
  const ac = new AbortController()
  async function* plan() { yield 'click 1 1\nclick 2 2\nclick 3 3\n'; await never() }
  const running = runTask({
    task: 't', frame, plan, signal: ac.signal,
    gate: async (cmd, ctx) => { gateSignal = ctx.signal; if (cmd.x === 1) return { verdict: 'allow' }; return never() },
    execute: async (cmd) => { ran.push(cmd.x); return { ok: true } },
  })
  await new Promise((r) => setTimeout(r, 30))
  ac.abort()
  const result = await within(running)
  assert.notEqual(result, 'HUNG')
  assert.equal(result.reason, 'aborted')
  assert.equal(gateSignal, ac.signal)
  assert.deepEqual(ran, [1])
})

test('a reply with only meta commands is no-progress, not max-turns', { timeout: 2000 }, async () => {
  async function* plan() { yield 'say "still here"\nnote "thinking"\ntask add 1\n' }
  const result = await runTask({ task: 't', frame, plan, maxTurns: 3, execute: async () => ({ ok: true }) })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'no-progress')
  assert.equal(result.turns, 1)
  assert.deepEqual(result.spoken, ['still here'])
  assert.deepEqual(result.notes, ['thinking'])
})

test('disabled elements are rejected for every element verb', () => {
  const elements = new Map([[4, { id: 4, enabled: false }], [3, { id: 3, enabled: true }]])
  for (const line of ['press #4', 'click #4', 'focus #4', 'type #4 "hi"', 'point #4 "x"']) {
    assert.equal(parseLine(line, { ...frame, elements }).kind, 'rejected', line)
  }
  assert.equal(parseLine('click #3', { ...frame, elements }).kind, 'command')
})

test('copy respects the bottom-right bounds like inspect', () => {
  assert.equal(parseLine('copy 990 790 100 100', frame).kind, 'rejected')
  assert.equal(parseLine('copy 10 10 100 100', frame).kind, 'command')
})

test('repeat-scroll phrases are instant and reuse the previous direction', () => {
  assert.deepEqual(matchInstant('再滚一点').action, { verb: 'scroll', direction: 'down', amount: 'little', repeat: true })
  assert.deepEqual(matchInstant('再往下滚一点').action, { verb: 'scroll', direction: 'down', amount: 'little', repeat: true })
  assert.deepEqual(matchInstant('再往上滚一点').action, { verb: 'scroll', direction: 'up', amount: 'little', repeat: true })
  const last = { action: { verb: 'scroll', direction: 'up', amount: 'page' } }
  assert.equal(matchInstant('再滚一点', { last }).action.direction, 'up')
  assert.equal(matchInstant('再滚一点然后截图'), null)
})
