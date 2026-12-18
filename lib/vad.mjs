// Energy gate + silence trim on PCM samples — the endpointing basics every
// leading dictation tool ships: an accidental press (no speech) must not reach
// STT, and leading/trailing quiet must be cut before decode or SenseVoice
// hallucinates characters on pure hiss. Pure functions, no native deps.
//
// EnergyVad and the adaptive trim threshold follow freefall's audio/vad.py
// (MIT): the noise floor is an EMA learned while nobody speaks, and a steady
// sound well below the speech level (a fan near the mic) escapes instead of
// holding the utterance open: without it a fan kept the old endpoint open
// forever (freefall BENCHMARKS.md: 30/30 runs never ended; with escape p50
// 820 ms).

const FRAME_SEC = 0.02   // 20 ms analysis frames, standard VAD granularity
const DB_FLOOR = -120

function frameRms(samples, start, frame) {
  let sum = 0
  for (let j = start; j < start + frame; j++) sum += samples[j] * samples[j]
  return Math.sqrt(sum / frame)
}

// RMS level of a slice in dBFS (full scale = 1.0). -120 for silence.
export function rmsDbfs(samples, start = 0, length = samples.length - start) {
  if (!(length > 0)) return DB_FLOOR
  let sum = 0
  for (let i = start; i < start + length; i++) { const v = samples[i]; sum += v * v }
  const mean = sum / length
  return mean > 0 ? 20 * Math.log10(Math.sqrt(mean)) : DB_FLOOR
}

function concat(a, b) {
  const out = new Float32Array(a.length + b.length)
  out.set(a, 0); out.set(b, a.length)
  return out
}

// Overall stats for gating decisions: duration, whole-buffer RMS and peak.
export function sampleStats(samples, sampleRate = 16000) {
  if (!samples || !samples.length) return { durationSec: 0, rms: 0, peak: 0 }
  let sum = 0
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    sum += v * v
    const a = v < 0 ? -v : v
    if (a > peak) peak = a
  }
  return {
    durationSec: samples.length / sampleRate,
    rms: Math.sqrt(sum / samples.length),
    peak,
  }
}

// Cut leading/trailing quiet frames, keeping padSec of padding around the
// detected speech span. All-quiet input returns an empty buffer so callers can
// skip STT entirely.
//
// Without `threshold` the gate is relative to the noise floor: a frame is
// voiced when it is `marginDb` above the floor (EMA over non-voiced frames)
// and above the absolute `minDb` floor. An explicit `threshold` (RMS
// amplitude, e.g. NICO_VAD_THRESHOLD) keeps the old fixed-gate behaviour.
export function trimSilence(samples, { sampleRate = 16000, threshold = null, padSec = 0.12, minDb = -45, marginDb = 12, noiseDb = -60 } = {}) {
  if (!samples || !samples.length) return new Float32Array(0)
  const frame = Math.max(1, Math.round(sampleRate * FRAME_SEC))
  let first = -1
  let last = -1
  let noise = noiseDb
  for (let i = 0; i + frame <= samples.length; i += frame) {
    const rms = frameRms(samples, i, frame)
    let voiced
    if (threshold != null) voiced = rms >= threshold
    else {
      const db = rms > 0 ? 20 * Math.log10(rms) : DB_FLOOR
      voiced = db > Math.max(minDb, noise + marginDb)
      if (!voiced) noise = 0.95 * noise + 0.05 * db
    }
    if (voiced) {
      if (first < 0) first = i
      last = i + frame
    }
  }
  if (first < 0) return new Float32Array(0)
  const pad = Math.round(sampleRate * padSec)
  return samples.slice(Math.max(0, first - pad), Math.min(samples.length, last + pad))
}

// Streaming energy VAD: opens after `startMs` of voiced frames and closes after
// `hangoverMs` of silence. `noiseEscapeMs` closes an utterance when the sound
// after speech has stayed at least `noiseEscapeDb` below its loudest part and
// within `noiseSteadyDb` of one level for that long — a fan or hum near the mic.
// Callers feed arbitrary Float32 chunks; the VAD re-frames to `frameMs` so the
// millisecond thresholds mean the same whatever the chunk size.
// Events: { kind: 'start', t } / { kind: 'end', reason: 'silence' | 'noise' | 'max', t }.
export class EnergyVad {
  constructor({
    sampleRate = 16000,
    marginDb = 12,
    minDb = -45,
    startMs = 90,
    hangoverMs = 500,
    noiseEscapeMs = 750,
    noiseEscapeDb = 10,
    noiseSteadyDb = 6,
    maxUtteranceSec = 0,
    noiseDb = -60,
    frameMs = 20,
  } = {}) {
    this.sampleRate = sampleRate
    this.marginDb = marginDb
    this.minDb = minDb
    this.startMs = startMs
    this.hangoverMs = hangoverMs
    this.noiseEscapeMs = noiseEscapeMs
    this.noiseEscapeDb = noiseEscapeDb
    this.noiseSteadyDb = noiseSteadyDb
    this.maxUtteranceSec = maxUtteranceSec
    this.frameLen = Math.max(1, Math.round(sampleRate * frameMs / 1000))
    this._noiseDb = noiseDb
    this._pending = new Float32Array(0)
    this._total = 0
    this._active = false
    this._voiced = 0
    this._silent = 0
    this._steady = 0
    this._steadyLo = 0
    this._steadyHi = 0
    this._peakDb = DB_FLOOR
    this._utterance = 0
  }

  get active() { return this._active }
  get noiseDb() { return this._noiseDb }
  get utteranceSec() { return this._utterance / this.sampleRate }

  feed(samples) {
    if (!samples || !samples.length) return []
    const data = this._pending.length ? concat(this._pending, samples) : samples
    const whole = data.length - (data.length % this.frameLen)
    this._pending = data.slice(whole)
    const out = []
    for (let i = 0; i < whole; i += this.frameLen) {
      const ev = this._onFrame(data.subarray(i, i + this.frameLen))
      if (ev) out.push(ev)
    }
    return out
  }

  _onFrame(frame) {
    const n = frame.length
    this._total += n
    const db = rmsDbfs(frame)
    const voiced = db > Math.max(this.minDb, this._noiseDb + this.marginDb)
    if (!voiced && !this._active) this._noiseDb = 0.95 * this._noiseDb + 0.05 * db
    if (!this._active) {
      this._voiced = voiced ? this._voiced + n : 0
      this._peakDb = voiced ? Math.max(this._peakDb, db) : DB_FLOOR
      if (this._voiced * 1000 < this.startMs * this.sampleRate) return null
      this._active = true
      this._silent = 0
      this._steady = 0
      this._utterance = 0
      return { kind: 'start', t: this._total / this.sampleRate }
    }
    if (voiced) this._peakDb = Math.max(this._peakDb, db)
    this._silent = voiced ? 0 : this._silent + n
    this._utterance += n
    this._trackSteady(db, voiced, n)
    const escaped = this.noiseEscapeMs > 0 && this._steady * 1000 >= this.noiseEscapeMs * this.sampleRate
    if (escaped) this._noiseDb = Math.max(this._noiseDb, this._steadyHi)
    const timedOut = this.maxUtteranceSec > 0 && this._utterance / this.sampleRate >= this.maxUtteranceSec
    const ended = this._silent * 1000 >= this.hangoverMs * this.sampleRate
    if (!ended && !escaped && !timedOut) return null
    const reason = ended ? 'silence' : (escaped ? 'noise' : 'max')
    this._active = false
    this._voiced = 0
    this._peakDb = DB_FLOOR
    this._silent = 0
    this._steady = 0
    this._utterance = 0
    return { kind: 'end', reason, t: this._total / this.sampleRate }
  }

  // Track the run of quiet, steady sound: silence neither extends nor breaks
  // it (the hangover handles silence); speech-loud sound resets it.
  _trackSteady(db, voiced, n) {
    if (!voiced) return
    if (db > this._peakDb - this.noiseEscapeDb) { this._steady = 0; return }
    const lo = Math.min(this._steadyLo, db)
    const hi = Math.max(this._steadyHi, db)
    if (this._steady && hi - lo <= this.noiseSteadyDb) {
      this._steadyLo = lo; this._steadyHi = hi; this._steady += n
    } else {
      this._steadyLo = db; this._steadyHi = db; this._steady = n
    }
  }
}

// Endpointing for the old ffmpeg `silencedetect` stderr path kept for callers
// that still use it. The recorder now endpoint-ends with EnergyVad instead.
// Feed one line per call. Semantics: leading silence must not endpoint (nobody
// spoke yet) — only the FIRST silence window after real speech ends the
// utterance. One endpoint per recording; the caller stops the capture when it
// fires.
export function createSilenceWatcher({ onEndpoint } = {}) {
  let sawSpeech = false
  let fired = false
  return {
    feed(line) {
      const s = String(line)
      if (/silence_end/.test(s)) { sawSpeech = true; return }
      if (/silence_start/.test(s) && sawSpeech && !fired) {
        fired = true
        onEndpoint?.()
      }
    },
    get sawSpeech() { return sawSpeech },
    get fired() { return fired },
  }
}
