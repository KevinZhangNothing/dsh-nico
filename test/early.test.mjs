import test from 'node:test'
import assert from 'node:assert/strict'
import { EarlyTranscriber, earlyEnabled, earlyMode } from '../lib/early.mjs'

const SR = 16000
const tick = () => new Promise((r) => setTimeout(r, 0))

function silence(sec) { return new Float32Array(Math.round(sec * SR)) }
function tone(sec, amp = 0.3) {
  const n = Math.round(sec * SR)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin(2 * Math.PI * 220 * (i / SR))
  return s
}
function concat(a, b) {
  const out = new Float32Array(a.length + b.length)
  out.set(a, 0); out.set(b, a.length)
  return out
}

function harness(sttImpl) {
  let all = new Float32Array(0)
  const calls = []
  const e = new EarlyTranscriber({
    rate: SR,
    stt: sttImpl || (async (samples) => { calls.push(samples.length); return 'early text' }),
    getAudio: () => all,
  })
  const feed = (samples) => { all = concat(all, samples); e.feed(samples) }
  return { e, feed, calls }
}

test('starts STT after a 250 ms pause and take() reuses it', async () => {
  const { e, feed, calls } = harness()
  feed(tone(0.3))
  feed(silence(0.2))
  assert.equal(e.stats.started, 0, 'no early run before the pause')
  feed(silence(0.1))   // 30 ms windows: 9 windows = 270 ms is the first pause over 250 ms
  assert.equal(e.stats.started, 1, 'early run began after the pause')
  assert.ok(calls.length <= 1)
  const text = await e.take()
  assert.equal(text, 'early text')
  assert.equal(e.stats.used, 1)
  assert.equal(calls.length, 1)
  assert.ok(calls[0] >= Math.round(0.3 * SR), 'snapshot includes the speech')
})

test('a shorter pause than pauseMs does not start', () => {
  const { e, feed } = harness()
  feed(tone(0.2)); feed(silence(0.2))
  assert.equal(e.stats.started, 0)
  feed(silence(0.1))
  assert.equal(e.stats.started, 1)
})

test('talking again after the snapshot invalidates it; take() returns null', async () => {
  const { e, feed } = harness()
  feed(tone(0.3)); feed(silence(0.3))
  assert.equal(e.stats.started, 1)
  feed(tone(0.2))
  assert.equal(e.stats.discarded, 1)
  assert.equal(await e.take(), null)
  assert.equal(e.stats.used, 0)
})

test('a later pause starts a fresh snapshot covering the longer audio', async () => {
  const { e, feed, calls } = harness()
  feed(tone(0.3)); feed(silence(0.3))            // started #1
  feed(tone(0.2)); await tick()                  // invalidated, task settles
  feed(silence(0.3))                             // started #2
  assert.equal(e.stats.started, 2)
  assert.equal(e.stats.discarded, 1)
  assert.equal(await e.take(), 'early text')
  assert.equal(calls.length, 2)
  assert.ok(calls[1] > calls[0], 'second snapshot covers the speech that invalidated the first')
})

test('a snapshot already running blocks a new one until it settles', async () => {
  let release
  const pending = new Promise((r) => { release = r })
  let n = 0
  const { e, feed } = harness(async () => { n++; await pending; return 't' + n })
  feed(tone(0.3)); feed(silence(0.3))            // started #1 (pending)
  feed(tone(0.2)); feed(silence(0.3))            // invalidated; #1 not done → no start
  assert.equal(e.stats.started, 1)
  release()
  await tick()
  feed(silence(0.05))
  assert.equal(e.stats.started, 2)
  assert.equal(await e.take(), 't2')
})

test('take() does not wait for an invalidated, still-pending early run', async () => {
  let release
  const pending = new Promise((r) => { release = r })
  const { e, feed } = harness(async () => { await pending; return 'late' })
  feed(tone(0.3)); feed(silence(0.3))   // started #1 (pending)
  feed(tone(0.2))                       // invalidated
  let timer
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('TIMEOUT'), 100) })
  const got = await Promise.race([e.take(), timeout])
  clearTimeout(timer)
  assert.equal(got, null, 'the caller is not held behind a superseded cloud request')
  release()
  await tick()
})

test('room noise with no voice starts nothing', () => {
  const { e, feed } = harness()
  feed(silence(1))
  feed(tone(2.0, 0.005))   // ~-49 dBFS room hiss
  assert.equal(e.stats.started, 0)
})

test('a fan already on before the request is learned as the floor', async () => {
  const { e, feed } = harness()
  feed(tone(1.5, 0.005))
  assert.equal(e.stats.started, 0)
  feed(tone(0.3))
  feed(silence(0.3))
  assert.equal(e.stats.started, 1)
  assert.equal(await e.take(), 'early text')
})

test('an error or empty transcript falls back (take returns null)', async () => {
  const a = harness(async () => { throw new Error('stt down') })
  a.feed(tone(0.3)); a.feed(silence(0.3))
  assert.equal(await a.e.take(), null)
  const b = harness(async () => '   ')
  b.feed(tone(0.3)); b.feed(silence(0.3))
  assert.equal(await b.e.take(), null)
})

test('earlyEnabled: auto now allows cloud too; off still disables', () => {
  assert.equal(earlyEnabled(null, {}), true)
  assert.equal(earlyEnabled({ engine: 'local', model: null }, {}), true)
  assert.equal(earlyEnabled({ engine: 'cloud', model: 'qwen3-asr' }, {}), true)
  assert.equal(earlyEnabled({ engine: 'cloud', model: 'qwen3-asr' }, { NICO_EARLY_STT: 'on' }), true)
  assert.equal(earlyEnabled({ engine: 'local', model: null }, { NICO_EARLY_STT: 'off' }), false)
  assert.equal(earlyEnabled(null, { NICO_EARLY_STT: 'off' }), false)
  assert.equal(earlyMode('OFF'), 'off')
  assert.equal(earlyMode('nonsense'), 'auto')
})

test('a valid finished snapshot is previewed before take()', async () => {
  const previews = []
  let all = new Float32Array(0)
  const e = new EarlyTranscriber({
    rate: SR,
    stt: async () => 'early text',
    getAudio: () => all,
    onPreview: (text) => previews.push(text),
  })
  const feed = (samples) => { all = concat(all, samples); e.feed(samples) }
  feed(tone(0.3)); feed(silence(0.3))
  await tick()
  assert.deepEqual(previews, ['early text'])
  assert.equal(await e.take(), 'early text')
})

test('an invalidated or already-taken snapshot is never previewed', async () => {
  const previews = []
  let all = new Float32Array(0)
  const e = new EarlyTranscriber({
    rate: SR,
    stt: async () => 'stale',
    getAudio: () => all,
    onPreview: (text) => previews.push(text),
  })
  const feed = (samples) => { all = concat(all, samples); e.feed(samples) }
  feed(tone(0.3)); feed(silence(0.3)); feed(tone(0.2))
  await tick()
  assert.deepEqual(previews, [])
  feed(silence(0.3))
  const got = await e.take()
  assert.equal(got, 'stale')
  await tick()
  assert.deepEqual(previews, [], 'take() suppresses the duplicate preview')
})
