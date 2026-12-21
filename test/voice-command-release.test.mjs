import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// NICO_HOME must be set before paths.mjs is first imported (voice → timing/stt).
const home = mkdtempSync(join(tmpdir(), 'nico-release-test-'))
try { symlinkSync(join(homedir(), '.dsh', 'nico', 'rt'), join(home, 'rt')) } catch {}
process.env.NICO_HOME = home
const { NicoVoice, setHandsFree } = await import('../lib/voice.mjs')
const { createTurnTiming } = await import('../lib/timing.mjs')

function fakeCapture() {
  let release
  const done = new Promise((resolve) => { release = resolve })
  let opts
  const rec = {
    stop() {},
    done,
    samples: () => new Float32Array(0),
    noiseDb: () => -60,
  }
  return {
    rec,
    finish: (r = { ok: true, wav: '/tmp/does-not-exist-nico.wav', samples: 3 }) => release(r),
    startRecording(o) { opts = o; return rec },
    opts: () => opts,
  }
}

test('a hands-free silence endpoint does not end a held right-Command recording', async () => {
  const cap = fakeCapture()
  const voice = new NicoVoice({ say: async () => {}, startRecording: cap.startRecording })
  let submits = 0
  voice._onUp = async () => { submits += 1 }
  voice._cmdHeld = true
  voice._beginRec(0.5)
  assert.equal(typeof cap.opts().onEndpoint, 'function')
  cap.opts().onEndpoint()
  await new Promise((resolve) => setTimeout(resolve, 160))
  assert.equal(submits, 0, 'silence must not end a recording while right ⌘ is held')
  voice.stop()
})

test('hitting the recording cap does not auto-submit a held right-Command recording', async () => {
  const cap = fakeCapture()
  const voice = new NicoVoice({ say: async () => {}, startRecording: cap.startRecording })
  let submits = 0
  voice._onUp = async () => { submits += 1 }
  setHandsFree(() => true)
  try {
    voice._cmdHeld = true
    voice._beginRec(0.5)
    cap.finish()
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(submits, 0, 'the maxSec auto-submit must wait for right ⌘ to be released')
  } finally {
    setHandsFree(null)
    voice.stop()
  }
})

test('semantic execution of a finished transcript waits for the right-Command release', async () => {
  const calls = []
  const voice = new NicoVoice({ say: async () => {} })
  voice._runCommand = async (text) => {
    calls.push({ text, held: voice._cmdHeld })
    return { ok: true, reply: '好了' }
  }
  voice._timing = createTurnTiming()
  voice._cmdHeld = true
  voice._rec = {
    stop() {},
    done: Promise.resolve({ ok: true, wav: '/tmp/does-not-exist-nico.wav', samples: 3 }),
    samples: () => new Float32Array(0),
  }
  voice._early = {
    take: async () => '帮我清理一下',
    cancel() {},
    stats: { started: 1, used: 1, discarded: 0, waitMs: 1 },
  }
  const transcripts = []
  voice.on('transcript', (text) => transcripts.push(text))
  const turn = voice._onUp()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(transcripts, ['帮我清理一下'], 'recognition completes independently of execution')
  assert.deepEqual(calls, [], 'must not execute before the key is released')
  voice._cmdHeld = false
  voice._releaseCmdWaiters()
  await turn
  assert.deepEqual(calls, [{ text: '帮我清理一下', held: false }])
})

test('cancelTurn drops a turn that is still in speech recognition', async () => {
  const events = []
  const voice = new NicoVoice({ say: async () => {} })
  let resolveTake
  voice._runCommand = async () => { events.push('run'); return { ok: true, reply: 'x' } }
  voice._early = {
    take: () => new Promise((resolve) => { resolveTake = resolve }),
    cancel() {},
    stats: { started: 1, used: 1, discarded: 0, waitMs: 0 },
  }
  voice._rec = {
    stop() {},
    done: Promise.resolve({ ok: true, wav: '/tmp/does-not-exist-nico.wav', samples: 3 }),
    samples: () => new Float32Array(0),
  }
  for (const event of ['transcript', 'reply', 'tts-done', 'progress']) voice.on(event, () => events.push(event))
  const turn = voice._onUp()
  await new Promise((resolve) => setImmediate(resolve))
  voice.cancelTurn()
  resolveTake('太晚了')
  await turn
  assert.deepEqual(events, [], 'a cancelled recognition turn must not reach transcript, runCommand or TTS')
})