// Voice-action orchestration shared by the `nico` CLI daemon and the cordis
// parasite entrypoint. Holds one right-⌘ Hotkey; on 'down' starts a mic
// recording, on 'up' transcribes and routes through the fixed headless session.
//
// Kept as a plain function (not tied to a CLI argv) so the cordis `apply`
// can drive the exact same hold-to-talk loop that `nico daemon` does —
// one implementation, two hosts.
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Hotkey } from './hotkey.mjs'
import { startRecording, resolveAudioDevice } from './recorder.mjs'
import { transcribe, setSttSelection, transcribeSamples } from './stt.mjs'
import { runCommand } from './dsh.mjs'
import { stopSpeaking } from './tts.mjs'
import { EarlyTranscriber, earlyEnabled } from './early.mjs'
import { PreviewTranscriber } from './preview.mjs'
import { createTurnTiming, appendTiming } from './timing.mjs'

// Safety net for the bootstrap contract: the session is told to answer in one
// or two short spoken sentences, but if it still returns a long task report,
// only the leading text (cut at the last sentence boundary) is spoken, so a
// task result never turns into a minute-long monologue. The full reply is
// still emitted on 'reply' for the bubble UI.
const MAX_SPOKEN_CHARS = 100

// Hands-free switch: injected by the host (settings accessor) or set by
// NICO_HANDS_FREE=1 for the bare CLI. When on, the mic reopens automatically
// after each spoken reply (and after an empty utterance), and silence
// endpointing submits the utterance without a hotkey release.
let handsFreeFn = null
export function setHandsFree(fn) { handsFreeFn = fn || null }
function handsFreeOn() {
  return handsFreeFn?.() === true || process.env.NICO_HANDS_FREE === '1'
}
// Change-your-mind utterances: a whole-utterance 「算了 / 取消 / 不要了」 is a
// withdrawal, not a task — sending it to the session would both pollute the
// fixed context and make her act on nothing. Only matches when the ENTIRE
// utterance is a withdrawal (optionally with sentence-final particles), so
// 「算了，还是把桌面整理一下」 still goes through.
const CANCEL_RE = /^[，,。\s]*((算了|取消|不要了|没事了|不说了|好了|好啦|cancel( it)?|never ?mind)(啊|吧|呀|哦|啦|了)*)+[。！！？?!~\s，,]*$/i
export function isCancelCommand(text) {
  return CANCEL_RE.test(String(text || '').trim())
}

export function speakable(text) {
  const t = String(text || '').trim()
  if (t.length <= MAX_SPOKEN_CHARS) return t
  const head = t.slice(0, MAX_SPOKEN_CHARS)
  const m = head.match(/[\s\S]*[。！？!?；;\n]/)
  return ((m ? m[0] : head).trim()) + '……'
}

export class NicoVoice extends EventEmitter {
  constructor(opts = {}) {
    super()
    this.maxSec = opts.maxSec ?? 30
    this.say = opts.say || (() => {})   // speak the reply; CLI wires `say`, parasite may no-op
    this.sttSelection = opts.sttSelection || null
    this.routeLabel = opts.routeLabel || null
    this._hk = null
    this._rec = null
    this._hfTimer = null
    this._deniedReported = false
    this._gen = 0      // increments on stop(); in-flight say() from a dead instance is dropped
    this._early = null  // EarlyTranscriber for the live recording
    this._preview = null // PreviewTranscriber for the live recording
    this._timing = null // TurnTiming for the live turn
    this._cmdHeld = false   // right-⌘ is physically held
    this._cmdWaiters = []   // semantic runs parked until the right-⌘ release
    // Test seams (production uses the imports above).
    this._runCommand = opts.runCommand || runCommand
    // Streaming brain runner (Freefall-style: instant commands + streamed planner).
    // Injected by the host/daemon; null keeps the legacy DSH session path.
    this._brainRun = opts.brainRun || null
    this._brainAc = null
    this._startRecording = opts.startRecording || startRecording
    this._transcribeSamples = opts.transcribeSamples || transcribeSamples
    const previewMs = opts.previewMs ?? Number(process.env.NICO_PREVIEW_MS)
    this._previewMs = Number.isFinite(previewMs) && previewMs >= 0 ? previewMs : 800
  }

  start() {
    // Warm the avfoundation device list while the host finishes booting, so the
    // first hold-to-talk records the built-in mic without a resolution delay.
    void resolveAudioDevice()
    if (this.sttSelection) setSttSelection(this.sttSelection)
    const hk = new Hotkey()
    this._hk = hk
    hk.on('down', () => { this._cmdHeld = true; this._onDown() })
    hk.on('up', () => { this._cmdHeld = false; this._releaseCmdWaiters(); this._onUp() })
    hk.on('media-toggle-start', () => this._onDown())
    hk.on('media-toggle-stop', () => this._onUp())
    hk.on('ready', () => this.emit('ready'))
    hk.on('permission-denied', (info) => this._denied(info))
    hk.on('stderr', (s) => this.emit('stderr', s))
    hk.on('error', (e) => this.emit('error', e))
    hk.on('exit', (code, signal) => this.emit('exit', code, signal))
    hk.start()
    return this
  }

  _onDown() {
    this._beginRec()
  }

  _releaseCmdWaiters() {
    for (const wake of this._cmdWaiters.splice(0)) wake()
  }

  _waitForCmdRelease() {
    if (!this._cmdHeld) return Promise.resolve()
    return new Promise((resolve) => this._cmdWaiters.push(resolve))
  }

  // Hands-free silence endpoints and the maxSec cap auto-submit without a key
  // event. While right ⌘ is held the user is driving push-to-talk, so a pause
  // must neither end the recording (tail cut) nor start semantic execution:
  // wait for the hotkey 'up' handler to call _onUp instead.
  _autoSubmit() {
    if (!this._cmdHeld) this._onUp()
  }

  // Shared by hotkey-down (silenceSec null: end on hotkey release) and
  // hands-free auto-listen (silenceSec set: the VAD silence hangover, in
  // seconds, after speech ends the utterance). Kept inert when a recording is
  // already live either way.
  _beginRec(silenceSec = null) {
    if (this._rec) return
    // 新任务进入：上一条没播完的播报立即停，不再继续。
    stopSpeaking()
    this.emit('rec-start')
    const timing = createTurnTiming()
    this._timing = timing
    const useEarly = earlyEnabled(this.sttSelection)
    const useCloudPreview = this._previewMs > 0 && this.sttSelection?.engine === 'cloud'
    let early = null
    let preview = null
    let rec
    let lastPreview = ''
    const showPreview = (text, meta = {}) => {
      if (!text || text === lastPreview || this._rec !== rec) return
      lastPreview = text
      this.emit('preview', text, meta)
    }
    rec = this._startRecording({
      maxSec: this.maxSec,
      silenceSec,
      onEndpoint: silenceSec ? () => { this._hfTimer = setTimeout(() => { this._hfTimer = null; this._autoSubmit() }, 120) } : null,
      // Always feed: early transcription works for local and cloud; cloud
      // additionally re-snapshots the growing audio for a provisional caption.
      onPcm: (samples) => { early?.feed(samples); preview?.feed(samples) },
    })
    if (useEarly) {
      early = new EarlyTranscriber({
        // Same selection as the full transcription (local or cloud).
        stt: async (samples) => {
          const out = await this._transcribeSamples(samples, 16000, this.sttSelection)
          early.engine = out.engine
          early.model = out.model
          return out.text
        },
        getAudio: () => rec.samples(),
        // Begin from the floor the recorder's VAD learned across recordings.
        noiseDb: rec.noiseDb?.() ?? -60,
        // Cloud captions come from PreviewTranscriber (one request in flight,
        // always a newer snapshot), so only local early snapshots preview here.
        onPreview: useCloudPreview ? null : (text) => showPreview(text, { engine: early.engine, model: early.model, early: true }),
      })
    }
    // While the user is still speaking, cloud STT is cheap enough to re-run on
    // the snapshot every previewMs: this is only a provisional UI caption.
    if (useCloudPreview) {
      preview = new PreviewTranscriber({
        stt: (samples) => this._transcribeSamples(samples, 16000, this.sttSelection),
        getAudio: () => rec.samples(),
        everyMs: this._previewMs,
        onText: (text, out) => showPreview(text, { engine: out?.engine, model: out?.model, preview: true }),
      })
    }
    this._early = early
    this._preview = preview
    this._rec = rec
    // maxSec 到点 ffmpeg 自停：done 在热键仍按住时 resolve（_onUp 会先清
    // this._rec 再等 done，因此此处命中即「还在按着但录音已停」）。提示用户
    // 长句尾部被截断，而不是静默丢音。
    rec.done.then((r) => {
      if (this._rec !== rec || !r.ok) return
      this.emit('rec-capped', { maxSec: this.maxSec })
      // Hands-free has no hotkey-up to submit a capped recording — auto-submit
      // or the loop dies with the recording still parked in this._rec.
      if (handsFreeOn()) this._autoSubmit()
    }).catch(() => {})
  }

  // Hands-free loop driver: reopen the mic shortly after a spoken reply (or an
  // empty utterance). Guarded per-fire so stop()/flag-off mid-timer is safe.
  _autoListen() {
    if (!handsFreeOn() || this._rec || this._hfTimer) return
    this._hfTimer = setTimeout(() => {
      this._hfTimer = null
      if (!handsFreeOn() || this._rec) return
      this._beginRec(0.5)
    }, 350)
  }

  async _onUp() {
    const rec = this._rec
    if (!rec) return
    const turnGen = this._gen
    this._rec = null
    const timing = this._timing
    this._timing = null
    const early = this._early
    this._early = null
    this._preview?.stop()
    this._preview = null
    timing?.mark('up')
    rec.stop()
    const r = await rec.done
    if (this._gen !== turnGen) return
    timing?.mark('rec-done')
    if (!r.ok || !r.wav) {
      early?.cancel()
      this.emit('rec-fail', r)
      this._writeTiming(timing, { ok: false, stage: 'rec' })
      this._autoListen()
      return
    }
    try {
      let text = ''
      let engine, model
      let viaEarly = false
      let earlyStats = null
      // Early transcription: the pause at the end of the sentence was already
      // transcribed while the recording was still running (or while the
      // hands-free hangover drained). Only use it when nothing was said since
      // that snapshot; otherwise the full recording is transcribed as before.
      if (early) {
        const got = await early.take()
        if (this._gen !== turnGen) return
        earlyStats = { ...early.stats }
        if (got) {
          text = got
          engine = early.engine || 'local'
          model = early.model || 'sensevoice-small-int8'
          viaEarly = true
        }
      }
      if (!viaEarly) {
        const out = await transcribe(r.wav, this.sttSelection)
        text = out.text; engine = out.engine; model = out.model
      }
      if (this._gen !== turnGen) return
      timing?.mark('stt-done')
      // Full transcript text to disk: the host swallows console.error and the
      // index.js diag only records the length, so STT mishears (homophones
      // like 会话→绘画) were previously invisible.
      try {
        mkdirSync(join(homedir(), '.dsh', 'nico'), { recursive: true })
        appendFileSync(join(homedir(), '.dsh', 'nico', 'apply.log'),
          new Date().toISOString() + ' [dsh-nico] transcript: ' + text + '\n')
      } catch {}
      this.emit('transcript', text, { engine, model, early: viaEarly })
      if (!text) {
        this._writeTiming(timing, { ok: true, stage: 'empty', viaEarly, earlyStats })
        this._autoListen()
        return
      }
      if (isCancelCommand(text)) {
        this.emit('cancel', { text })
        const ack = '好的。'
        this.emit('reply', { ok: true, reply: ack, text })
        this.emit('tts-start', { reply: ack })
        timing?.mark('tts-start')
        await this.say(speakable(ack), () => { timing?.mark('tts-playing'); this.emit('tts-playing', { reply: ack }) })
        if (this._gen !== turnGen) return
        this.emit('tts-done', { reply: ack })
        timing?.mark('tts-done')
        this._writeTiming(timing, { ok: true, stage: 'cancel', viaEarly, earlyStats })
        this._autoListen()
        return
      }
      // Recognition is already done; semantic execution waits for a held right
      // ⌘ to be released (e.g. a hands-free endpoint that raced the press).
      if (this._cmdHeld) await this._waitForCmdRelease()
      if (this._gen !== turnGen) return
      timing?.mark('dsh-start')
      const emitProgress = (ev) => {
        if (this._gen !== turnGen) return
        this.emit('progress', ev)
        if (ev?.kind && ev.kind !== 'run-start') timing?.mark('dsh-first')
      }
      let reply, ok, reason
      let brainHandled = false
      if (this._brainRun && process.env.NICO_BRAIN !== '0') {
        const ac = new AbortController()
        this._brainAc = ac
        try {
          const r = await this._brainRun(text, { signal: ac.signal, onProgress: (ev) => emitProgress(ev) })
          if (r && r.handled) {
            reply = r.reply; ok = r.ok !== false; reason = r.via || r.reason
            brainHandled = true
          }
        } catch (e) {
          this.emit('brain-error', { message: String(e?.message || e) })
        } finally {
          if (this._brainAc === ac) this._brainAc = null
        }
      }
      if (!brainHandled) {
        ({ reply, ok, reason } = await this._runCommand(text, { onProgress: (ev) => emitProgress(ev) }))
      }
      if (this._gen !== turnGen) return   // command was cancelled mid-run: drop reply/TTS/progress
      timing?.mark('dsh-done')
      this.emit('reply', { ok, reply, reason, text })
      this.emit('tts-start', { reply })
      timing?.mark('tts-start')
      // onPlaying fires when audio actually reaches the speaker (synthesis can
      // take ~10s on CPU); the UI moves to the speaking state there, not here.
      await this.say(speakable(reply), () => { timing?.mark('tts-playing'); this.emit('tts-playing', { reply }) })
      if (this._gen !== turnGen) return
      this.emit('tts-done', { reply })
      timing?.mark('tts-done')
      this._writeTiming(timing, { ok, viaEarly, earlyStats })
      this._autoListen()
    } catch (e) {
      if (this._gen !== turnGen) return
      this._writeTiming(timing, { ok: false, stage: 'error', error: String(e?.message || e).slice(0, 200) })
      this.emit('reply', { ok: false, reply: '执行失败：' + (e?.message || e) })
      this._autoListen()
    }
  }

  _writeTiming(timing, extra = {}) {
    if (!timing) return
    const data = timing.data(extra)
    try { this.emit('timing', data) } catch {}
    appendTiming(data)
  }

  _denied(info) {
    if (this._deniedReported) return
    this._deniedReported = true
    this.emit('permission-denied', info)
  }

  // New-session button: cancel the turn in flight without touching the hotkey.
  // The generation guard drops late progress/reply/TTS from recognition or a run.
  cancelTurn() {
    this._gen++
    try { this._brainAc?.abort() } catch {}
    this._brainAc = null
    this._releaseCmdWaiters()
    if (this._hfTimer) { clearTimeout(this._hfTimer); this._hfTimer = null }
    if (this._rec) { try { this._rec.stop() } catch {}; this._rec = null }
    try { this._preview?.stop() } catch {}
    this._preview = null
    try { this._early?.cancel() } catch {}
    this._early = null
    this._timing = null
  }

  stop() {
    this._cmdHeld = false
    this.cancelTurn()
    if (this._hk) { this._hk.stop(); this._hk = null }
  }
}

export function startNicoVoice(opts = {}) {
  return new NicoVoice(opts).start()
}