// Mic recording via ffmpeg (avfoundation). The audio device index is resolved
// from the live device list instead of hardcoding :0: a virtual input (e.g.
// MiRemoteV, LarkAudioDevice) can take index 0 and silently record digital
// silence, which looked like "stuck in Listening" (empty transcripts).
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { EnergyVad } from './vad.mjs'

const LIST_ARGS = ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', '']

// Parse ffmpeg's avfoundation device listing and prefer the built-in mic over
// virtual/aggregate inputs. Pure so the selection is testable.
export function pickAudioDevice(text) {
  const lines = String(text || '').split('\n')
  const devices = []
  let inAudio = false
  for (const line of lines) {
    if (/AVFoundation audio devices:/.test(line)) { inAudio = true; continue }
    if (!inAudio) continue
    const m = line.match(/\[(\d+)\]\s+(.+?)\s*$/)
    if (m) devices.push({ index: Number(m[1]), name: m[2] })
  }
  if (!devices.length) return null
  const preferred = devices.find((d) => /MacBook|Built-?in|Microphone|麦克风|内建/i.test(d.name))
  return (preferred || devices[0]).index
}

function normalizeDevice(v) {
  const s = String(v || '').trim()
  if (!s) return null
  return /^\d+$/.test(s) ? ':' + s : s
}

let device = normalizeDevice(process.env.NICO_AUDIO_DEVICE)
let resolving = null

// Async warm-up: called when the voice loop starts, long before the first
// recording, so resolving the device adds no latency to hold-to-talk.
export function resolveAudioDevice() {
  if (device) return Promise.resolve(device)
  if (resolving) return resolving
  resolving = new Promise((resolve) => {
    let log = ''
    let child
    try {
      child = spawn('ffmpeg', LIST_ARGS, { stdio: ['ignore', 'ignore', 'pipe'] })
    } catch {
      resolve(fallbackDevice())
      return
    }
    child.stderr?.on('data', (d) => { log = (log + d.toString()).slice(-8000) })
    child.on('error', () => resolve(fallbackDevice()))
    child.on('close', () => {
      const index = pickAudioDevice(log)
      if (index !== null) device = ':' + index
      resolve(fallbackDevice())
    })
  })
  return resolving
}

// Synchronous last resort for a recording that starts before warm-up finished
// (bare CLI / first hotkey press immediately after launch).
export function resolveAudioDeviceSync() {
  if (device) return device
  try {
    const r = spawnSync('ffmpeg', LIST_ARGS, { encoding: 'utf8', timeout: 5000 })
    const index = pickAudioDevice(r.stderr || '')
    if (index !== null) device = ':' + index
  } catch {}
  return fallbackDevice()
}

function fallbackDevice() {
  return device || ':0'
}

const SAMPLE_RATE = 16000

// The room's noise floor follows the process: a steady fan learned during one
// utterance is the floor of the next recording too. Without this a new
// EnergyVad starts at -60 dBFS, takes the fan for speech, and (since the fan
// is its own peak, noise escape cannot trigger) holds every hands-free
// recording open until maxSec.
let learnedNoiseDb = -60

// 16-bit mono WAV from Float32 samples (-1..1).
export function encodeWav(samples, sampleRate = SAMPLE_RATE) {
  const n = samples.length
  const buf = Buffer.alloc(44 + n * 2)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + n * 2, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)        // PCM
  buf.writeUInt16LE(1, 22)        // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(n * 2, 40)
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2)
  }
  return buf
}

// Start recording and return a handle; call handle.stop() on hotkey up, then await handle.done.
//
// ffmpeg writes raw PCM to stdout and we own the samples: the WAV file is
// written when the recording ends. That gives silence endpointing on the
// EnergyVad (adaptive noise floor + noise escape, no ffmpeg silencedetect), a
// `samples()` snapshot for early transcription, and onPcm for incremental work.
// silenceSec (when set) is the hangover: how much silence after speech ends
// the utterance. onEndpoint fires once per recording.
export function startRecording({ device: requested = null, maxSec = 30, silenceSec = null, onEndpoint = null, onPcm = null, spawnImpl = spawn } = {}) {
  const dev = normalizeDevice(requested) || resolveAudioDeviceSync()
  const out = '/tmp/nico_mic_' + Date.now() + '.wav'
  const args = ['-hide_banner', '-loglevel', 'error',
    '-f', 'avfoundation', '-i', dev, '-ar', String(SAMPLE_RATE), '-ac', '1',
    '-f', 's16le', '-acodec', 'pcm_s16le', '-t', String(maxSec), 'pipe:1']
  const child = spawnImpl('ffmpeg', args)
  const timer = setTimeout(() => { try { child.kill('SIGINT') } catch {} }, maxSec * 1000 + 500)
  const vad = silenceSec ? new EnergyVad({ sampleRate: SAMPLE_RATE, hangoverMs: Math.round(silenceSec * 1000), noiseDb: learnedNoiseDb }) : null
  let endpointFired = false
  let stderr = ''
  const pieces = []
  let count = 0
  const snapshot = () => {
    const all = new Float32Array(count)
    let off = 0
    for (const p of pieces) { all.set(p, off); off += p.length }
    return all
  }
  let tail = null
  child.stdout?.on('data', (chunk) => {
    const data = tail ? Buffer.concat([tail, chunk]) : chunk
    const even = data.length - (data.length % 2)
    tail = even === data.length ? null : Buffer.from(data.subarray(even))
    if (!even) return
    const f32 = new Float32Array(even / 2)
    for (let i = 0; i < f32.length; i++) f32[i] = data.readInt16LE(i * 2) / 32768
    pieces.push(f32)
    count += f32.length
    if (vad) {
      for (const ev of vad.feed(f32)) {
        if (ev.kind === 'end' && !endpointFired) { endpointFired = true; try { onEndpoint?.(ev) } catch {} }
      }
    }
    if (onPcm) { try { onPcm(f32) } catch {} }
  })
  child.stderr?.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000) })
  let stopped = false
  const done = new Promise((resolve) => {
    child.on('close', (code) => {
      clearTimeout(timer)
      if (vad) learnedNoiseDb = vad.noiseDb
      // ffmpeg exits 255 on the SIGINT we intentionally send when right-⌘ is
      // released. That is a successful short recording, not a recorder failure.
      const stoppedCleanly = code === 0 || stopped
      let ok = stoppedCleanly
      let error = stoppedCleanly ? null : (stderr.trim() || ('ffmpeg exited code=' + code))
      try { writeFileSync(out, encodeWav(snapshot(), SAMPLE_RATE)) }
      catch (e) { ok = false; error = e?.message || String(e) }
      resolve({ ok, wav: ok ? out : null, code, error, samples: count })
    })
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message, wav: null, samples: 0 }) })
  })
  return {
    wav: out,
    done,
    samples: snapshot,
    noiseDb: () => (vad ? vad.noiseDb : learnedNoiseDb),
    stop() { if (!stopped) { stopped = true; try { child.kill('SIGINT') } catch {} } },
  }
}
