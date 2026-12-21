import test from 'node:test'
import assert from 'node:assert/strict'
import { PreviewTranscriber } from '../lib/preview.mjs'

test('preview runs at most once per interval and reports only changed text', async () => {
  let now = 1000
  const results = ['你好', '你好', '你好世界']
  let calls = 0
  const seen = []
  const p = new PreviewTranscriber({
    stt: async () => ({ text: results[Math.min(calls++, results.length - 1)], engine: 'cloud', model: 'qwen3-asr' }),
    getAudio: () => new Float32Array(1600),
    everyMs: 800,
    now: () => now,
    onText: (text, result) => seen.push([text, result.engine]),
  })
  p.feed()
  assert.equal(calls, 0, 'no request at recording start')
  now += 799
  p.feed()
  assert.equal(calls, 0)
  now += 1
  p.feed()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.deepEqual(seen, [['你好', 'cloud']])
  now += 800
  p.feed()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.equal(seen.length, 1, 'the same text is not re-emitted')
  now += 800
  p.feed()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(seen[1], ['你好世界', 'cloud'])
})

test('a preview stays single-flight and stop drops its late result', async () => {
  let now = 0
  let resolve
  let started = 0
  const seen = []
  const p = new PreviewTranscriber({
    stt: async () => { started += 1; return new Promise((r) => { resolve = r }) },
    getAudio: () => new Float32Array(0),
    everyMs: 10,
    now: () => now,
    onText: (text) => seen.push(text),
  })
  now = 10
  p.feed()
  now = 20
  p.feed()
  await new Promise((resolveTick) => setImmediate(resolveTick))
  assert.equal(started, 1, 'a second snapshot waits for the request in flight')
  p.stop()
  resolve({ text: '迟到的结果' })
  await new Promise((resolveTick) => setImmediate(resolveTick))
  assert.deepEqual(seen, [], 'a stopped preview must not update the UI')
})