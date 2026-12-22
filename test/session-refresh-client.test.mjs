import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadClient({ fetchImpl, sessions }) {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  let reg
  const timers = []
  const intervals = []
  const ctx = {
    configForms: { get: () => ({}), whileServed: (ns, fn) => fn() },
    slots: { inject: (name, fn) => fn(), register: () => ({}) },
    effect: (fn) => { const d = fn(); if (typeof d === 'function') ctx.disposers.push(d) },
    disposers: [],
    get: (name) => (name === 'sessions' ? sessions : null),
    sessions,
    remote: { models: { catalog: async () => ({ ok: true, value: {} }) } },
  }
  const fakeReact = { createElement: () => null, useState: () => [null, () => {}], useEffect: () => {}, useCallback: (f) => f, useRef: () => ({ current: null }) }
  const window = { __ModuleLoader__: { load(v) { reg = v } } }
  vm.runInNewContext(source, {
    window, fetch: fetchImpl,
    setInterval: (fn, ms) => { intervals.push([fn, ms]); const t = { unref() {} }; timers.push(t); return t },
    clearInterval: () => {},
    AbortSignal, console, setTimeout, clearTimeout,
  })
  const mod = reg.factory((id) => { if (id === 'react') return fakeReact; return {} })
  mod.apply(ctx)
  return { ctx, intervals }
}

const settle = async () => { await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)) }

function jsonFetch(seqs) {
  let i = 0
  const calls = []
  const fn = async (url, init) => {
    calls.push(url)
    const seq = i < seqs.length ? seqs[i++] : seqs[seqs.length - 1]
    return { ok: true, json: async () => ({ seq }) }
  }
  fn.calls = calls
  return fn
}

test('the client polls the host sequence and calls sessions.refresh() only when it changes', async () => {
  let refreshes = 0
  const sessions = { refresh: async () => { refreshes++ } }
  const fetchImpl = jsonFetch([5, 5, 6, 6, 9])
  const { intervals } = loadClient({ fetchImpl, sessions })
  assert.equal(intervals.length, 1)
  const [tick, ms] = intervals[0]
  assert.equal(ms, 1000)
  await settle()
  assert.equal(refreshes, 0, 'initial response only records the baseline (seq 5)')
  await tick(); assert.equal(refreshes, 0, 'unchanged seq does not refresh')
  await tick(); assert.equal(refreshes, 1, 'changed seq triggers one refresh (6)')
  await tick(); assert.equal(refreshes, 1, 'same seq again does not refresh')
  await tick(); assert.equal(refreshes, 2, 'another change triggers again (9)')
  assert.ok(fetchImpl.calls.every((u) => u === '/dsh-nico/session-refresh/seq'))
  assert.equal(fetchImpl.calls.length, 5)
})

test('polling ignores fetch failures, non-ok responses and malformed bodies', async () => {
  let refreshes = 0
  const sessions = { refresh: async () => { refreshes++ } }
  const responses = [
    async () => { throw new Error('offline') },
    async () => ({ ok: false, json: async () => ({ seq: 99 }) }),
    async () => ({ ok: true, json: async () => ({ seq: 'nope' }) }),
    async () => ({ ok: true, json: async () => ({ seq: 1 }) }),
    async () => ({ ok: true, json: async () => ({ seq: 2 }) }),
  ]
  let i = 0
  const fetchImpl = async () => responses[Math.min(i++, responses.length - 1)]()
  const { intervals } = loadClient({ fetchImpl, sessions })
  const tick = intervals[0][0]
  await settle()          // initial tick consumed the throwing fetch
  await tick(); assert.equal(refreshes, 0)   // ok:false ignored
  await tick(); assert.equal(refreshes, 0)   // malformed seq ignored
  await tick(); assert.equal(refreshes, 0, 'first valid seq becomes baseline (1)')
  await tick(); assert.equal(refreshes, 1, 'later change refreshes (2)')
  await tick(); assert.equal(refreshes, 1, 'unchanged again')
})

test('a missing sessions service or refresh method is tolerated', async () => {
  const fetchImpl = jsonFetch([1, 2])
  const { intervals } = loadClient({ fetchImpl, sessions: null })
  const tick = intervals[0][0]
  await settle()
  await tick()
  await assert.doesNotReject(tick())
})