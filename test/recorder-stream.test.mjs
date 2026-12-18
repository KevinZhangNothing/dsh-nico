import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, unlinkSync } from 'node:fs'
import { encodeWav } from '../lib/recorder.mjs'
import { startRecording } from '../lib/recorder.mjs'

const SR = 16000

function int16(sec, amp = 0.3, freq = 220) {
  const n = Math.round(sec * SR)
  const buf = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(amp * 32767 * Math.sin(2 * Math.PI * freq * (i / SR))), i * 2)
  return buf
}

class FakeChild extends EventEmitter {
  constructor() { super(); this.stdout = new EventEmitter(); this.stderr = new EventEmitter(); this.killed = false }
  kill() { this.killed = true; queueMicrotask(() => this.emit('close', 255)) }
}

test('encodeWav writes a 16-bit mono RIFF header and the samples', () => {
  const wav = encodeWav(new Float32Array([0, 0.5, -0.5]), SR)
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt32LE(24), SR)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.readUInt32LE(40), 6)
  assert.equal(wav.readInt16LE(44), 0)
  assert.ok(Math.abs(wav.readInt16LE(46) - 16384) <= 1)
  assert.ok(Math.abs(wav.readInt16LE(48) + 16384) <= 1)
})

test('recording streams PCM, fires the VAD endpoint once, snapshots samples', async () => {
  const child = new FakeChild()
  let endpoints = 0
  let pcmChunks = 0
  let spawnArgs = null
  const rec = startRecording({
    device: ':0', maxSec: 30, silenceSec: 0.05,
    onEndpoint: () => endpoints++,
    onPcm: () => pcmChunks++,
    spawnImpl: (_cmd, args) => { spawnArgs = args; return child },
  })
  assert.ok(spawnArgs.includes('s16le'), 'PCM stream from ffmpeg')
  assert.equal(spawnArgs.at(-1), 'pipe:1')
  assert.ok(!spawnArgs.some((a) => String(a).includes('silencedetect')), 'endpointing is the EnergyVad, not silencedetect')
  child.stdout.emit('data', Buffer.concat([Buffer.alloc(Math.round(0.2 * SR) * 2), int16(0.3), Buffer.alloc(Math.round(0.2 * SR) * 2)]))
  assert.equal(endpoints, 1, 'endpoint fired after the hangover')
  assert.ok(rec.samples().length >= 0.6 * SR, 'samples snapshot is available mid-recording')
  assert.equal(pcmChunks, 1)
  // More quiet audio after the endpoint must not fire it again.
  child.stdout.emit('data', Buffer.alloc(Math.round(0.5 * SR) * 2))
  assert.equal(endpoints, 1)
  rec.stop()
  const r = await rec.done
  assert.equal(r.ok, true)
  assert.equal(r.samples, Math.round(0.2 * SR) + Math.round(0.3 * SR) + Math.round(0.2 * SR) + Math.round(0.5 * SR), 'all audio collected incl. the hangover tail')
  assert.ok(existsSync(r.wav))
  const wav = (await import('node:fs')).readFileSync(r.wav)
  assert.equal(wav.length, 44 + r.samples * 2)
  try { unlinkSync(r.wav) } catch {}
})

test('the learned noise floor carries into the next recording (fan is not voice)', async () => {
  const a = new FakeChild()
  let endsA = 0
  const recA = startRecording({ device: ':0', maxSec: 30, silenceSec: 0.05, onEndpoint: () => endsA++, spawnImpl: () => a })
  // Speech peak ~ -13.5 dBFS, fan ~ -33.5 dBFS: the escape learns the fan as the floor.
  a.stdout.emit('data', Buffer.concat([Buffer.alloc(Math.round(0.2 * SR) * 2), int16(1.0, 0.3), int16(2.0, 0.03)]))
  assert.equal(endsA, 1, 'speech then steady fan ends via noise escape')
  recA.stop()
  await recA.done
  assert.ok(recA.noiseDb() > -40, 'floor learned from the fan: ' + recA.noiseDb())

  const b = new FakeChild()
  let endsB = 0
  const recB = startRecording({ device: ':0', maxSec: 30, silenceSec: 0.05, onEndpoint: () => endsB++, spawnImpl: () => b })
  b.stdout.emit('data', int16(1.5, 0.03))
  assert.equal(endsB, 0, 'the fan alone no longer opens an utterance')
  b.stdout.emit('data', Buffer.concat([int16(0.5, 0.3), Buffer.alloc(Math.round(0.2 * SR) * 2)]))
  assert.equal(endsB, 1, 'speech over the same floor still endpoints')
  recB.stop()
  await recB.done
  for (const r of [recA, recB]) { try { unlinkSync(r.wav) } catch {} }
})

test('an odd trailing byte is carried to the next PCM chunk', async () => {
  const child = new FakeChild()
  const rec = startRecording({ device: ':0', maxSec: 30, spawnImpl: () => child })
  const buf = int16(0.05)
  child.stdout.emit('data', Buffer.concat([buf, Buffer.from([0])]))
  child.stdout.emit('data', buf)
  rec.stop()
  const r = await rec.done
  assert.equal(r.ok, true)
  assert.equal(r.samples, Math.round(0.05 * SR) * 2)
  try { unlinkSync(r.wav) } catch {}
})

test('a clean exit at maxSec is ok even without stop()', async () => {
  const child = new FakeChild()
  const rec = startRecording({ device: ':0', maxSec: 30, spawnImpl: () => child })
  child.stdout.emit('data', int16(0.1))
  child.emit('close', 0)
  const r = await rec.done
  assert.equal(r.ok, true)
  assert.ok(r.samples > 0)
  try { unlinkSync(r.wav) } catch {}
})

test('a failed ffmpeg start is reported, not a silent empty transcript', async () => {
  const child = new FakeChild()
  const rec = startRecording({ device: ':0', maxSec: 30, spawnImpl: () => child })
  child.stderr.emit('data', Buffer.from('Input/output error'))
  child.emit('close', 1)
  const r = await rec.done
  assert.equal(r.ok, false)
  assert.match(r.error, /Input\/output error/)
  assert.equal(r.wav, null)
})
