import test from 'node:test'
import assert from 'node:assert/strict'
import { transcribeSamples } from '../lib/stt.mjs'

const SR = 16000
function tone(sec, amp = 0.3) {
  const n = Math.round(sec * SR)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin(2 * Math.PI * 220 * (i / SR))
  return s
}

test('transcribeSamples asks the selected cloud engine with a wav buffer', async () => {
  const calls = []
  const out = await transcribeSamples(tone(0.4), SR, { engine: 'cloud', model: 'fake-asr' }, {
    transcribeCloudWav: async (wav, model, opts) => { calls.push({ bytes: wav.length, model, opts }); return '云端结果' },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].model, 'fake-asr')
  assert.ok(calls[0].bytes > 44 + SR * 0.3 * 2, 'a wav with the trimmed speech was sent')
  assert.deepEqual(out, { text: '云端结果', engine: 'cloud', model: 'fake-asr' })
})

test('a local selection decodes in memory and keeps the local engine', async () => {
  const out = await transcribeSamples(tone(0.4), SR, { engine: 'local', model: null })
  assert.equal(out.engine, 'local')
  assert.equal(out.model, 'sensevoice-small-int8')
  assert.equal(typeof out.text, 'string')
})

test('NICO_STT_LANGUAGE is forwarded to cloud transcription', async () => {
  const previous = process.env.NICO_STT_LANGUAGE
  process.env.NICO_STT_LANGUAGE = 'en'
  try {
    const calls = []
    const out = await transcribeSamples(tone(0.4), SR, { engine: 'cloud', model: 'fake-asr' }, {
      transcribeCloudWav: async (wav, model, opts) => { calls.push(opts); return 'hello' },
    })
    assert.equal(calls[0].language, 'en')
    assert.equal(out.text, 'hello')
  } finally {
    if (previous === undefined) delete process.env.NICO_STT_LANGUAGE
    else process.env.NICO_STT_LANGUAGE = previous
  }
})
