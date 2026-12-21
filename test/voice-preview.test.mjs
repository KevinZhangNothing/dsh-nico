import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// NICO_HOME must be set before paths.mjs is imported by voice → timing/stt.
const home = mkdtempSync(join(tmpdir(), 'nico-preview-test-'))
try { symlinkSync(join(homedir(), '.dsh', 'nico', 'rt'), join(home, 'rt')) } catch {}
process.env.NICO_HOME = home
const { NicoVoice } = await import('../lib/voice.mjs')

test('cloud STT emits a provisional preview while the right-Command key is held', async () => {
  const previews = []
  let opts
  const samples = new Float32Array(16000 * 2)
  const voice = new NicoVoice({
    sttSelection: { engine: 'cloud', model: 'qwen3-asr' },
    previewMs: 5,
    say: async () => {},
    transcribeSamples: async () => ({ text: '帮我清理一下', engine: 'cloud', model: 'qwen3-asr' }),
    startRecording: (o) => {
      opts = o
      return { stop() {}, done: new Promise(() => {}), samples: () => samples, noiseDb: () => -60 }
    },
  })
  voice.on('preview', (text, meta) => previews.push([text, meta]))
  voice._beginRec()
  try {
    assert.equal(typeof opts.onPcm, 'function')
    await new Promise((resolve) => setTimeout(resolve, 12))
    opts.onPcm(samples.subarray(0, 1600))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(previews.map((p) => p[0]), ['帮我清理一下'])
    assert.equal(previews[0][1].engine, 'cloud')
  } finally {
    voice.stop()
  }
})