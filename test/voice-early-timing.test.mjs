import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeWav } from '../lib/recorder.mjs'

// NICO_HOME must be set before paths.mjs is first imported (voice → timing).
const home = mkdtempSync(join(tmpdir(), 'nico-voice-test-'))
// Voice imports stt.mjs, which requires the sherpa runtime resolved from
// NICO_HOME/rt; point that at the real install instead of copying it.
try { symlinkSync(join(homedir(), '.dsh', 'nico', 'rt'), join(home, 'rt')) } catch {}
process.env.NICO_HOME = home
const { NicoVoice } = await import('../lib/voice.mjs')
const { createTurnTiming } = await import('../lib/timing.mjs')

function fakeTiming() {
  const t = createTurnTiming()
  return t
}

test('an early transcript is used without touching the wav, and the turn is timed', async () => {
  const events = []
  const spoken = []
  const voice = new NicoVoice({ say: async (text, onPlaying) => { spoken.push(text); onPlaying?.() } })
  voice.on('transcript', (t, meta) => events.push(['transcript', t, meta]))
  voice.on('cancel', () => events.push(['cancel']))
  voice.on('timing', (d) => events.push(['timing', d]))
  voice._timing = fakeTiming()
  voice._rec = {
    stop() {},
    done: Promise.resolve({ ok: true, wav: '/tmp/does-not-exist-nico.wav', samples: 3 }),
    samples: () => new Float32Array(0),
  }
  voice._early = {
    take: async () => '算了',
    cancel() {},
    stats: { started: 1, used: 1, discarded: 0, waitMs: 1 },
  }
  await voice._onUp()
  const tr = events.find((e) => e[0] === 'transcript')
  assert.equal(tr[1], '算了')
  assert.equal(tr[2].early, true)
  assert.equal(tr[2].engine, 'local')
  assert.ok(events.some((e) => e[0] === 'cancel'), 'whole-utterance withdrawal is not sent to DSH')
  assert.deepEqual(spoken, ['好的。'])
  const timing = events.find((e) => e[0] === 'timing')?.[1]
  assert.ok(timing, 'timing event emitted')
  assert.equal(timing.viaEarly, true)
  assert.equal(timing.stage, 'cancel')
  assert.equal(timing.ok, true)
  for (const k of ['up', 'rec-done', 'stt-done', 'tts-start', 'tts-playing', 'tts-done']) {
    assert.equal(typeof timing[k], 'number', k + ' mark present')
  }
  assert.equal(timing['dsh-start'], undefined, 'cancel never reached DSH')
  assert.ok(existsSync(join(home, 'timing.jsonl')), 'timing.jsonl written')
  const lines = readFileSync(join(home, 'timing.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.ok(lines.some((l) => l.viaEarly === true && l.stage === 'cancel'))
})

test('when the early snapshot was invalidated the whole recording is transcribed', async () => {
  const wavPath = join(home, 'silence.wav')
  writeFileSync(wavPath, encodeWav(new Float32Array(16000 * 0.2)))
  const events = []
  const voice = new NicoVoice({ say: async () => {} })
  voice.on('transcript', (t, meta) => events.push(['transcript', t, meta]))
  voice.on('timing', (d) => events.push(['timing', d]))
  voice._timing = fakeTiming()
  voice._rec = {
    stop() {},
    done: Promise.resolve({ ok: true, wav: wavPath, samples: 3200 }),
    samples: () => new Float32Array(0),
  }
  voice._early = { take: async () => null, cancel() {}, stats: { started: 1, used: 0, discarded: 1, waitMs: 0 } }
  await voice._onUp()
  const tr = events.find((e) => e[0] === 'transcript')
  assert.equal(tr[1], '', 'silent wav → empty transcript')
  assert.equal(tr[2].early, false)
  const timing = events.find((e) => e[0] === 'timing')?.[1]
  assert.equal(timing.viaEarly, false)
  assert.equal(timing.stage, 'empty')
  assert.equal(timing.earlyStats.discarded, 1)
})

test('a recording failure is timed and does not reach STT', async () => {
  const events = []
  const voice = new NicoVoice({ say: async () => {} })
  voice.on('timing', (d) => events.push(d))
  voice.on('rec-fail', () => events.push('rec-fail'))
  voice._timing = fakeTiming()
  voice._rec = { stop() {}, done: Promise.resolve({ ok: false, wav: null, error: 'x' }), samples: () => new Float32Array(0) }
  voice._early = { take: async () => 'never', cancel() {}, stats: { started: 0, used: 0, discarded: 0, waitMs: 0 } }
  await voice._onUp()
  assert.ok(events.includes('rec-fail'))
  const timing = events.find((e) => typeof e === 'object')
  assert.equal(timing.ok, false)
  assert.equal(timing.stage, 'rec')
  assert.equal(timing['stt-done'], undefined)
})
