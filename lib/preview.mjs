// Provisional transcript while the speaker is still holding the talk key.
// Display only: the final transcript and semantic execution still come from
// NicoVoice._onUp() (early.take() or a full transcription after release).
export const PREVIEW_INTERVAL_MS = 800

export class PreviewTranscriber {
  constructor({ stt, getAudio, everyMs = PREVIEW_INTERVAL_MS, now = Date.now, onText } = {}) {
    this.stt = stt
    this.getAudio = getAudio
    this.everyMs = everyMs
    this._now = now
    this.onText = onText
    this._lastAt = now()
    this._busy = false
    this._stopped = false
    this._lastText = ''
  }

  feed() {
    if (this._stopped || this._busy) return
    const now = this._now()
    if (now - this._lastAt < this.everyMs) return
    this._lastAt = now
    this._busy = true
    Promise.resolve()
      .then(() => this.stt(this.getAudio()))
      .then((out) => {
        if (this._stopped) return
        const text = typeof out === 'string' ? out : out?.text
        if (!text || text === this._lastText) return
        this._lastText = text
        try { this.onText?.(text, out) } catch {}
      })
      .catch(() => {})
      .finally(() => { this._busy = false })
  }

  stop() { this._stopped = true }
}