import test from 'node:test'
import assert from 'node:assert/strict'
import { EnergyVad, trimSilence, rmsDbfs } from '../lib/vad.mjs'

const SR = 16000

function silence(sec) { return new Float32Array(Math.round(sec * SR)) }
function tone(sec, amp = 0.3) {
  const n = Math.round(sec * SR)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin(2 * Math.PI * 220 * (i / SR))
  return s
}
// A syllable-like tone: rises and falls four times a second, so its 20 ms
// frames move by far more than the 6 dB a steady noise may.
function syllables(sec, amp = 0.05) {
  const n = Math.round(sec * SR)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const env = 0.15 + 0.85 * Math.abs(Math.sin(Math.PI * 4 * i / SR))
    s[i] = amp * env * Math.sin(2 * Math.PI * 220 * (i / SR))
  }
  return s
}
function concat(...parts) {
  const total = parts.reduce((a, p) => a + p.length, 0)
  const out = new Float32Array(total)
  let off = 0
  for (const p of parts) { out.set(p, off); off += p.length }
  return out
}
function feedAll(vad, samples, chunk = 640) {
  const events = []
  for (let i = 0; i < samples.length; i += chunk) events.push(...vad.feed(samples.slice(i, i + chunk)))
  return events
}
function kinds(events) { return events.map((e) => e.kind) }

test('EnergyVad opens after ~90 ms of voice and closes after 500 ms of silence', () => {
  const vad = new EnergyVad()
  const ev = feedAll(vad, concat(silence(0.3), tone(1.0), silence(1.2)))
  assert.deepEqual(kinds(ev), ['start', 'end'])
  assert.ok(Math.abs(ev[0].t - 0.4) < 0.05, 'start at ' + ev[0].t)
  assert.ok(Math.abs(ev[1].t - 1.8) < 0.05, 'end at ' + ev[1].t)
  assert.equal(ev[1].reason, 'silence')
  assert.equal(vad.active, false)
})

test('a pause shorter than the hangover does not cut the utterance', () => {
  const vad = new EnergyVad()
  const ev = feedAll(vad, concat(silence(0.3), tone(0.5), silence(0.3), tone(0.5), silence(0.8)))
  assert.deepEqual(kinds(ev), ['start', 'end'])
  assert.equal(ev[1].reason, 'silence')
  assert.ok(ev[1].t > 2.0, 'end only after the second word, got ' + ev[1].t)
})

test('the noise floor is learned while nobody speaks', () => {
  const vad = new EnergyVad()
  // ~-49 dBFS hiss: under the -45 dBFS speech floor, so it is learned, not spoken.
  const room = tone(2.0, 0.005)
  const ev = feedAll(vad, room)
  assert.deepEqual(ev, [])
  assert.ok(vad.noiseDb > -55, 'floor moved up: ' + vad.noiseDb)
  const speech = feedAll(vad, concat(tone(0.5), silence(0.7)))
  assert.deepEqual(kinds(speech), ['start', 'end'])
})

test('a steady fan after speech escapes after ~750 ms instead of holding on', () => {
  const vad = new EnergyVad()
  // Speech peak ~ -13.5 dBFS, fan ~ -33.5 dBFS: 20 dB down and steady.
  const fan = tone(2.0, 0.03)
  const ev = feedAll(vad, concat(silence(0.3), tone(1.0), fan))
  assert.deepEqual(kinds(ev), ['start', 'end'])
  assert.equal(ev[1].reason, 'noise')
  assert.ok(ev[1].t >= 1.3 + 0.7 && ev[1].t <= 1.3 + 0.9, 'escaped at ' + ev[1].t)
  // The fan is the room now: it opens nothing by itself...
  assert.deepEqual(feedAll(vad, fan), [])
  // ...but a new word over it opens and ends again.
  const again = feedAll(vad, concat(tone(1.0), fan))
  assert.deepEqual(kinds(again), ['start', 'end'])
})

test('without the escape a fan holds the utterance open (the old behaviour)', () => {
  const vad = new EnergyVad({ noiseEscapeMs: 0 })
  const ev = feedAll(vad, concat(silence(0.3), tone(1.0), tone(2.0, 0.03)))
  assert.deepEqual(kinds(ev), ['start'])
  assert.equal(vad.active, true)
})

test('a rising-and-falling quieter passage is speech, not steady noise', () => {
  const vad = new EnergyVad()
  const speech = concat(silence(0.3), tone(0.5), syllables(1.5, 0.05), silence(1.0))
  const ev = feedAll(vad, speech)
  assert.deepEqual(kinds(ev), ['start', 'end'])
  assert.equal(ev[1].reason, 'silence')
  assert.ok(ev[1].t >= 0.3 + 0.5 + 1.5 + 0.45, 'not cut before the soft words ended: ' + ev[1].t)
})

test('chunk size does not change the decisions (internal 20 ms framing)', () => {
  const audio = concat(silence(0.3), tone(0.4), silence(0.3), tone(0.6), silence(0.7))
  const a = feedAll(new EnergyVad(), audio, 160)
  const b = feedAll(new EnergyVad(), audio, 640)
  const c = feedAll(new EnergyVad(), audio, audio.length)
  assert.deepEqual(a.map((e) => [e.kind, Math.round(e.t * 1000)]), b.map((e) => [e.kind, Math.round(e.t * 1000)]))
  assert.deepEqual(b.map((e) => [e.kind, Math.round(e.t * 1000)]), c.map((e) => [e.kind, Math.round(e.t * 1000)]))
})

test('trimSilence default is adaptive: quiet speech below the old 0.012 gate survives', () => {
  const quiet = concat(tone(0.4, 0.01), silence(0.3))
  assert.ok(Math.abs(rmsDbfs(quiet, 0, 1600) - (-43.01)) < 0.5, 'fixture level')
  const out = trimSilence(quiet, { sampleRate: SR })
  assert.ok(out.length >= SR * 0.35, 'kept ' + out.length + ' samples')
})

test('trimSilence adaptive gate drops a room-noise-only press', () => {
  const room = tone(2.0, 0.005)
  assert.equal(trimSilence(room, { sampleRate: SR }).length, 0)
})

test('an explicit threshold still overrides the adaptive gate', () => {
  const room = tone(2.0, 0.005)
  const out = trimSilence(room, { sampleRate: SR, threshold: 0.001 })
  assert.ok(out.length > SR * 1.8, 'kept ' + out.length)
})
