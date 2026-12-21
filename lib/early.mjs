// Early transcription: start speech-to-text in the pause at the end of a
// request, before the recording ends (ported from freefall audio/early.py, MIT).
//
// People stop talking a few hundred milliseconds before they let go of the talk
// key, and the hands-free VAD waits its hangover. Once the speaker has been
// quiet for `pauseMs` (250 ms), what was said so far is transcribed at once.
// When the recording then ends with nothing but quiet audio after that point,
// that transcript is the answer (take() returns it); if the speaker talks
// again, the early transcript is thrown away and the caller transcribes the
// full recording as before.
//
// Talking again is judged more strictly than speech is found: after the
// snapshot, any sound more than `afterMarginDb` above the noise floor, or
// above the room floor + 3 dB, drops the snapshot. Only quiet as low as the
// room keeps it. The pause is timed on that same quiet.
//
// NICO_EARLY_STT: 'auto' (default) and 'on' allow cloud STT too (multiple STT
// requests per utterance are allowed); 'off' disables early transcription.
import { rmsDbfs } from './vad.mjs'

export const EARLY_MODES = ['auto', 'on', 'off']
export const EARLY_PAUSE_MS = 250
export const EARLY_WINDOW_MS = 30

export function earlyMode(value) {
  const mode = String(value || 'auto').trim().toLowerCase()
  return EARLY_MODES.includes(mode) ? mode : 'auto'
}

// Whether early transcription is on for this STT selection. Multiple STT
// requests are allowed, so 'auto' no longer excludes cloud; only 'off' stops it.
export function earlyEnabled(selection, env = process.env) {
  return earlyMode(env.NICO_EARLY_STT) !== 'off'
}

function concat(a, b) {
  const out = new Float32Array(a.length + b.length)
  out.set(a, 0); out.set(b, a.length)
  return out
}

export class EarlyTranscriber {
  // stt(samples): Promise<string> | string; getAudio(): the whole recording so far.
  constructor({ stt, getAudio, rate = 16000, pauseMs = EARLY_PAUSE_MS, marginDb = 12, minDb = -45,
    afterMarginDb = 6, afterMinDb = -52, noiseDb = -60, onPreview = null } = {}) {
    this.stt = stt
    this.onPreview = onPreview
    this.getAudio = getAudio
    this.rate = rate
    this.pauseMs = pauseMs
    this.marginDb = marginDb
    this.minDb = minDb
    this.afterMarginDb = afterMarginDb
    this.afterMinDb = afterMinDb
    this._noiseDb = noiseDb
    this._window = Math.max(1, Math.round(rate * EARLY_WINDOW_MS / 1000))
    this._rest = new Float32Array(0)
    this._heard = false
    this._silent = 0
    this._valid = false
    this._task = null   // { promise, done }
    this.stats = { started: 0, used: 0, discarded: 0, waitMs: 0 }
  }

  _level(window) {
    const db = rmsDbfs(window)
    if (db > Math.max(this.minDb, this._noiseDb + this.marginDb)) return 'voice'
    const sound = db > Math.max(this.afterMinDb, this._noiseDb + this.afterMarginDb)
    // Before any voice the floor follows the room freely; after it, only quiet
    // moves it, so a soft last word cannot lift the floor over itself.
    if (!this._heard || !sound) this._noiseDb = 0.95 * this._noiseDb + 0.05 * db
    return sound ? 'sound' : 'quiet'
  }

  feed(chunk) {
    if (!chunk || !chunk.length) return
    const data = this._rest.length ? concat(this._rest, chunk) : chunk
    const whole = data.length - (data.length % this._window)
    this._rest = data.slice(whole)
    for (let i = 0; i < whole; i += this._window) {
      const level = this._level(data.subarray(i, i + this._window))
      if (level === 'quiet' || (level === 'sound' && !this._heard)) {
        this._silent += this._window
        continue
      }
      if (level === 'voice') this._heard = true
      this._silent = 0
      if (this._valid) {
        // They went on talking, maybe softly: the early transcript is incomplete.
        this._valid = false
        this.stats.discarded++
      }
    }
    if (this._heard && this._silent * 1000 >= this.pauseMs * this.rate && !this._valid &&
        (this._task === null || this._task.done)) {
      this._start()
    }
  }

  _start() {
    let audio
    try { audio = this.getAudio() } catch { return }
    this._valid = true
    this.stats.started++
    const task = { done: false, promise: null }
    task.promise = Promise.resolve()
      .then(() => this.stt(audio))
      .then((text) => (typeof text === 'string' ? text : ''))
      .catch(() => null)
    task.promise.then((text) => {
      task.done = true
      // A valid snapshot can already be shown to the user; take() suppresses
      // this callback (it clears _valid) so the final transcript is not doubled.
      if (text && this._valid && this._task === task) {
        try { this.onPreview?.(text) } catch {}
      }
    })
    this._task = task
  }

  // The early transcript when it covers everything that was said, else null.
  // null also when the early run failed: the caller then transcribes the whole
  // recording, which reports any error the usual way.
  async take() {
    const task = this._task
    const valid = this._valid
    this._task = null
    this._valid = false
    if (!task) return null
    // Superseded: drop it without waiting. With cloud early transcription
    // (NICO_EARLY_STT=on) the old request may still be in flight; the caller
    // starts the full transcription now instead of queueing behind it. The
    // task's promise is already caught, so leaving it pending is safe.
    if (!valid) return null
    const t0 = Date.now()
    const text = await task.promise
    if (!text || !text.trim()) return null
    this.stats.used++
    this.stats.waitMs = Date.now() - t0
    return text
  }

  // Drop any early run (the recording was discarded). The local decode cannot
  // be interrupted mid-run; its promise is already caught, so this only drops
  // the result and state.
  cancel() {
    this._task = null
    this._valid = false
    this._rest = new Float32Array(0)
  }
}
