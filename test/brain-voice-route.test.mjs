import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'nico-voice-brain-'))
try { symlinkSync(join(homedir(), '.dsh', 'nico', 'rt'), join(home, 'rt')) } catch {}
process.env.NICO_HOME = home
const { NicoVoice } = await import('../lib/voice.mjs')

function makeVoice({ brainRun, runCommand, text = '往下滚' } = {}) {
  const events = []
  const spoken = []
  const calls = { brain: 0, legacy: 0 }
  const voice = new NicoVoice({
    say: async (t, onPlaying) => { spoken.push(t); onPlaying?.() },
    brainRun: brainRun ? async (t, opts) => { calls.brain++; return brainRun(t, opts) } : undefined,
    runCommand: async () => { calls.legacy++; return { reply: 'legacy', ok: true, reason: 'legacy' } },
  })
  for (const ev of ['reply', 'progress', 'transcript', 'timing']) voice.on(ev, (...a) => events.push([ev, ...a]))
  voice._timing = null
  voice._rec = { stop() {}, done: Promise.resolve({ ok: true, wav: '/tmp/x.wav', samples: 1 }), samples: () => new Float32Array(0) }
  voice._early = { take: async () => text, cancel() {}, stats: { started: 1, used: 1, discarded: 0, waitMs: 1 } }
  return { voice, events, spoken, calls }
}

test('a hotkey turn routes through the injected brain and does not call the legacy DSH command', async () => {
  const { voice, events, spoken, calls } = makeVoice({ brainRun: async (t, opts) => { opts.onProgress?.({ kind: 'tool', callId: 'brain-1', tool: 'scroll', input: { command: '往下滚' } }); return { handled: true, ok: true, reply: '好了。', via: 'instant', reason: 'instant' } } })
  await voice._onUp()
  assert.equal(calls.brain, 1)
  assert.equal(calls.legacy, 0)
  assert.deepEqual(spoken, ['好了。'])
  const reply = events.find((e) => e[0] === 'reply')
  assert.equal(reply[1].ok, true)
  assert.equal(reply[1].reply, '好了。')
  assert.equal(reply[1].reason, 'instant')
  assert.ok(events.some((e) => e[0] === 'progress' && e[1].kind === 'tool'))
})

test('when the brain does not handle an utterance the legacy DSH path still runs', async () => {
  const { voice, calls } = makeVoice({ brainRun: async () => ({ handled: false, error: 'no planner' }) })
  await voice._onUp()
  assert.equal(calls.brain, 1)
  assert.equal(calls.legacy, 1)
})

test('NICO_BRAIN=0 disables the brain path entirely', async () => {
  process.env.NICO_BRAIN = '0'
  try {
    const { voice, calls } = makeVoice({ brainRun: async () => ({ handled: true, ok: true, reply: 'brain' }) })
    await voice._onUp()
    assert.equal(calls.brain, 0)
    assert.equal(calls.legacy, 1)
  } finally { delete process.env.NICO_BRAIN }
})

test('cancelTurn aborts the brain signal in flight', async () => {
  let seenSignal = null
  let release
  const gate = new Promise((r) => { release = r })
  const { voice } = makeVoice({ brainRun: async (t, opts) => { seenSignal = opts.signal; release(); return new Promise((resolve) => { opts.signal.addEventListener('abort', () => resolve({ handled: true, ok: false, reply: '已停止。', reason: 'aborted' }), { once: true }) }) } })
  const p = voice._onUp()
  await gate
  assert.ok(seenSignal, 'signal passed to brain')
  assert.equal(seenSignal.aborted, false)
  voice.cancelTurn()
  assert.equal(seenSignal.aborted, true)
  await p
})

test('an instant error in the brain falls back to the legacy command instead of failing the turn', async () => {
  const { voice, calls, spoken } = makeVoice({ brainRun: async () => { throw new Error('executor unavailable') } })
  await voice._onUp()
  assert.equal(calls.legacy, 1)
  assert.deepEqual(spoken, ['legacy'])
})
