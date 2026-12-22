# dsh-nico

> Hold right-⌘, say a sentence, and a local AI runs your computer for you. A DSH cordis plugin: local speech recognition → DSH session execution → local neural TTS, with an optional Live2D whale-girl overlay.

[中文](README.md)

<p align="center">
  <img src="assets/readme/hero-en.png" alt="dsh-nico: hold right Command, say a sentence, and a local AI runs your computer">
</p>

## Contents

- [Quick start](#quick-start)
- [What it can do](#what-it-can-do)
- [Features](#features)
- [How it works](#how-it-works)
- [CosyVoice TTS service](#cosyvoice-tts-service)
- [Configuration reference](#configuration-reference)
- [Diagnostics](#diagnostics)
- [CLI](#cli)
- [Development](#development)
- [Known limitations](#known-limitations)

## Quick start

**Requires**: macOS and the DSH desktop app (it supplies the SenseVoice model and the sherpa-onnx runtime).

1. Install the plugin:

   ```sh
   dsh plugin --profile desktop add https://github.com/KevinZhangNothing/dsh-nico/releases/download/v1.1.5/dsh-nico-1.1.5.tgz
   # or from source
   dsh plugin --profile desktop add git+https://github.com/KevinZhangNothing/dsh-nico.git
   ```

   For the CLI daemon (`nico daemon`), use `--profile headless` instead of `--profile desktop`.

2. One-time runtime prep:

   ```sh
   nico setup                        # extract sherpa-onnx from the DSH app.asar → ~/.dsh/nico/rt
   node scripts/setup-overlay.mjs     # optional: Live2D assets + overlay runtime
   ```

3. Open DSH **Settings → Nico 语音** and pick a speech-recognition model / TTS voice as needed; the defaults are local SenseVoice + macOS `say`.
4. Hold right ⌘, say a sentence, and release to send.

- The SenseVoice model (228M) is preinstalled by the DSH desktop app at `~/.dsh/speech-to-text/`.
- The native hotkey module (`hotkey_tap.node`) builds during install; failures fall back to the JXA backend.
- The first `nico say` / `nico daemon` creates the fixed session automatically.
- For neural speech: deploy CosyVoice from the same settings page and pick it as the TTS engine — see [CosyVoice TTS service](#cosyvoice-tts-service).

## What it can do

| You say / do | What happens |
|---|---|
| Hold right ⌘, say a sentence, release | local STT → fixed DSH session → execute → speak |
| "这个报错是什么" / "看看我的屏幕" | one screenshot is captured after release; the session looks at it with `read_image` first |
| "新会话 / 新开一个对话 / 清空会话", or the overlay's New Session button | rotate the fixed session (old sessions stay in the DSH session list) |
| "算了 / 取消 / 不要了" | never reaches the session; she just answers "好的" |
| "记住…" | append a dated line to `~/.dsh/nico/memory.md`; the session reads it first from then on |
| "清空记忆 / 忘掉之前的话" | delete `memory.md` (independent from "清空会话") |
| Hands-free | enable it in Settings (or `NICO_HANDS_FREE=1`) | reopen the mic after each reply; ~0.5 s pause submits automatically |
| Watch progress | the bubble's working state | lists actual actions (read a file, run tests, …) |

## Features

### Voice input

- **Local STT**: SenseVoice (ONNX int8, sherpa-onnx), 16k mono, fully offline; optional cloud ASR (endpoint/key read automatically from the host DSH model config). Before recognition, leading/trailing silence is trimmed with a noise-floor-relative energy gate: an accidental press never reaches STT or the session, and trailing silence no longer makes SenseVoice hallucinate characters.
- **Early transcription**: 250 ms after you stop speaking, what has been recorded so far is sent to STT; if nothing more is said before release (or the hands-free hangover ends), that result is used, otherwise it is discarded and the whole recording is transcribed again (borrowed from freefall's early.py). On by default for local and cloud STT (cloud may be called several times for one sentence); `NICO_EARLY_STT=off` disables it.
- **Provisional preview**: while right ⌘ is held, cloud STT re-transcribes the current snapshot about every 800 ms and the bubble shows it in the listening state without starting semantic execution; the final early/full transcript after release replaces it. Set `NICO_PREVIEW_MS=0` to disable.
- **Transcript cleaning and language hint**: noise annotations such as `[BLANK_AUDIO]`, `(coughing)` and `♪` are dropped and empty results never reach the session; `NICO_STT_LANGUAGE=zh|en|...` passes an explicit language hint to SenseVoice and the cloud `/audio/transcriptions` request.
- **Hands-free mode**: after each reply the mic reopens automatically; an adaptive energy VAD (learned noise floor + steady-noise escape) submits after about 0.5 s of silence — no key needed. While right ⌘ is held, push-to-talk wins: a pause neither ends the recording nor submits, and semantic execution starts only after the key is released.
- **Recording cap notice**: at the limit (30 s by default) recording stops and the bubble/voice says "录音时间到", so a truncated long sentence is never dropped silently.
- **Spoken cancellation**: a whole-utterance "算了 / 取消 / 不要了" never enters the session — she just answers "好的", keeping the fixed context clean.

### Sessions and memory

- **Fixed session + active rotation**: voice commands land in a fixed headless session (multi-turn, `--approval-policy never`). Say "新会话 / new session / clear session" to rotate; the **New Session button** next to the character's head is equivalent (reliable when STT mishears homophones). Old sessions stay in the DSH session list. A symmetric **Refresh Sessions button** on the left of the character's head asks the current DSH App workspace sidebar to re-pull the session list from the host (`ctx.sessions.refresh()` → `session.list`); it does not switch or create a session and sends no message.
- **Session greeting**: the voice-output contract sent when the session is first created (≤2 spoken sentences, never read back task output), extensible from the GUI "Nico 语音" page; changes rebuild the session automatically.
- **Long-term memory**: the session contract requires reading `~/.dsh/nico/memory.md` before answering; say "记住…" (remember...) or mention plans, deadlines, preferences, or what to call you, and the session appends a dated one-line record. Expired memories get pruned. It is a plain local file — open it, change it, delete it.
- **Screen awareness ("say this")**: when a command refers to what is on screen ("what is this error", "look at my screen", "close this window for me"), releasing the key captures one screenshot; the session reads it with `read_image` before answering — no describing which window you are in. The capture goes to a per-use temp dir and is deleted when the turn ends; it is never kept or uploaded. Without the host's Screen Recording permission it degrades to a text-only command.
- **Tier-1 skills**: file/shell tasks (organize desktop, find files, convert formats) with zero setup.

### Playback and presence

- **Neural TTS**: resident CosyVoice2-0.5B service (model loaded once), **server-side streaming playback** — sentence-buffered synthesis, chunks pushed straight into a persistent `sounddevice.OutputStream` (CoreAudio); first audio in ~3-5s; graceful fallback chain (whole-wav + afplay → macOS `say`). A new task immediately interrupts in-flight playback (generation bump + queue clear = instant silence).
- **Emotion voices**: AISHELL-3 reference voices + CosyVoice2 instruct2 emotion directives (e.g. "say it happily"), picked in the GUI.
- **Live2D overlay**: dual NSPanels (character + frosted bubble) driven through seven states (listening/thinking/working/start/speaking/end/fail); persistent draggable character with position memory; the native New Session and Refresh Sessions buttons pin on the two sides of the head).
- **Live action list**: the bubble's working state lists what is actually being done — read voice.mjs, switch to streaming, run tests (✓/●/○) — with a "Doing: …" hint: no ordinals, ratios or progress bar. The list comes from the session's `todo_write`; without one it falls back to the latest tool actions. Events come from the headless `--json` stream; they are never spoken and never interrupt playback, and collapse when the task ends.

  <img src="assets/readme/overlay.png" width="240" alt="Real screenshot: the character window stays on the desktop, New Session button above her head">

## How it works

### A command's journey

```
Hold right-⌘ ──► record ──► STT (local SenseVoice / cloud ASR)
                                 │
                                 ▼
                 DSH headless fixed session (multi-turn)
                                 │
                                 ▼
                 reply text ──► TTS service (resident CosyVoice2 process)
                                 ├─ server-side streaming: /speak (sounddevice/CoreAudio)
                                 ├─ fallback: whole-wav + afplay / macOS say
                                 └─ interruption: /interrupt (generation + queue clear)
                                 │
                                 ▼
                 Live2D overlay (character + frosted bubble + New Session button)
```

Two host modes share one voice loop (`lib/voice.mjs`):

1. **cordis plugin (default)**: installed into the DSH desktop/lark host process; the hotkey lives with the host.
2. **CLI daemon**: `nico daemon` standalone (`NicoDaemon.app` carries the TCC grant).

### Voice front end

- **Endpointing**: 20 ms frame RMS; the noise floor is an EMA updated on non-speech frames only, and the speech threshold is `max(-45 dBFS, noise floor + 12 dB)`; 90 ms of speech opens the utterance and 500 ms of silence closes it. After speech, a steady sound at least 10 dB below the peak whose level moves no more than 6 dB over 750 ms (a fan, room hum) closes the utterance early and raises the noise floor to that level; the learned floor is carried across recordings.
- **Early transcription**: 30 ms windows watch for a 250 ms pause; after the snapshot, any sound above the floor discards it and the whole recording is transcribed again; a discarded task never blocks that full transcription. For local STT a valid early snapshot emits `preview` first (no duplicate after `take()`); cloud previews all come from `PreviewTranscriber` below.
- **Provisional preview**: for cloud STT, the current snapshot is sent every 800 ms (single-flight; unchanged text is not re-emitted; release/stop drops late results). It only updates the bubble's listening text — never `lastTranscript` or `runCommand`; the final transcript still comes from the early/full result in `_onUp()`.
- **Trim gate**: without `NICO_VAD_THRESHOLD` the same adaptive noise-floor threshold is used; when set, the old fixed RMS threshold returns (it only affects pre-STT trimming, not hands-free endpointing).
- **Turn timing**: one JSON line per turn in `~/.dsh/nico/timing.jsonl` (`up / rec-done / stt-done / dsh-start / dsh-first / dsh-done / tts-start / tts-playing / tts-done` + `ok / viaEarly / earlyStats`).

### Session management

- The fixed session id lives in `~/.dsh/nico/session_id`; the bound cwd in `session_cwd` (dsh refuses cross-directory adoption, so the plugin passes the recorded cwd to every `dsh` spawn).
- Rotation triggers: a spoken new-session phrase / the New Session button / a greeting change / the session being adopted by another consumer (auto-retry). Clicking New Session first cancels the in-flight voice turn (late progress/reply/TTS is dropped) before rotating.
- Rotation drops the id; the next command lazily rebuilds the session (greeting included). The button rebuilds **immediately** and confirms by voice.
- Greeting: built-in contract (conclusion first, ≤2 sentences, never read back task output) + custom text appended from the GUI; cached in `greeting.txt`; changes rebuild the session.

## CosyVoice TTS service

Operate from the GUI "Nico 语音" page: probe / deploy / start / stop; progress in `~/.dsh/nico/cosyvoice/deploy.log`.

**Deployment shapes** (auto-selected, see `scripts/setup-cosyvoice.mjs`):

| Priority | Shape | Notes |
|---|---|---|
| 1 | `cosyvoice/mps-{src,venv}` | [ZoneTwelve/CosyVoice-MPS](https://github.com/ZoneTwelve/CosyVoice-MPS) fork + torch 2.15, **RTF 1.6**, spectral QA passed |
| 2 | `cosyvoice/{src,venv}` | upstream source + torch 2.3.1, CPU, RTF ~3 |

> ⚠️ torch 2.3.1 MPS renders corrupt audio (saturated noise / digital silence — measured rms=0.000 or std=0.94); disabled. With torch ≥2.4, retry via `NICO_TTS_DEVICE=mps`. Reinstalling the MPS deployment's requirements would downgrade torch back to 2.3.1 — the deploy script skips that step.

**Streaming playback protocol** (`cosyvoice_server.py`):

- `POST /v1/audio/speak` — NDJSON events: `{"event":"accepted"}` → `{"event":"playing"}` (first chunk queued) → `{"event":"done","played":bool}`; sentence-buffered synthesis, chunks pushed into the persistent `sounddevice.OutputStream`;
- `POST /v1/audio/interrupt` — bumps the generation and clears the playback queue (instant silence); stale inference stops at the next chunk boundary (logical interruption — MPS/CPU ops cannot be killed mid-flight);
- `POST /v1/audio/speech` — OpenAI-compatible whole-utterance synthesis (wav / pcm stream) for fallback and debugging.

Diagnostics: `~/.dsh/nico/cosyvoice/server.log` (per-chunk RTF, warmup, tracebacks).

## Configuration reference

| Env var | Default | Purpose |
|---|---|---|
| `NICO_HOME` | `~/.dsh/nico` | root of all state |
| `NICO_TTS_DEVICE` | `cpu` (fork source) | `mps` enables Apple GPU (torch ≥2.4 only) |
| `NICO_TORCH_THREADS` | `8` | torch thread count in the TTS service |
| `NICO_TTS_STREAM` | off | `1` enables the deprecated ffplay streaming experiment |
| `NICO_RT` / `NICO_RT_ROOT` | `~/.dsh/nico/rt` | sherpa-onnx / overlay runtime |
| `NICO_MODEL_DIR` | `~/.dsh/speech-to-text/...` | SenseVoice model directory |
| `NICO_SESSION_CWD` | `~` | session creation cwd |
| `NICO_BUBBLE_RADIUS/PAD_X/PAD_Y/ALPHA/GAP` | 22/14/10/0.7/12 | bubble appearance (injected at spawn) |
| `NICO_POS_FILE` | `~/.dsh/nico/bubble_pos.json` | character window position memory |
| `NICO_SPRITE_DIR` | rt/sprite | whale-girl sprite sheets |
| `NICO_LIVE2D_SRC` | sibling live2d repo | overlay asset source |
| `NICO_VAD_THRESHOLD` | unset (adaptive) | fixed RMS threshold (20 ms frame, 0..1); unset = noise floor + 12 dB (absolute floor -45 dBFS). Only affects the pre-STT trim gate, not hands-free endpointing |
| `NICO_EARLY_STT` | `auto` | early transcription: on by default for local and cloud (multiple requests allowed); off disables it |
| `NICO_PREVIEW_MS` | `800` | cloud STT provisional preview interval in ms; 0 disables it |
| `NICO_STT_LANGUAGE` | unset (auto) | explicit language hint (for example `zh` / `en`) sent to SenseVoice and the cloud transcription request |
| `NICO_AUDIO_DEVICE` | automatic | avfoundation input device, e.g. `:1`; by default prefers the built-in microphone so a virtual input cannot take `:0` and record silence |
| `NICO_HANDS_FREE` | off | `1` turns on hands-free mode (CLI daemon; the GUI uses the settings switch) |
| `NICO_TAP_DEBUG` | off | `1` logs raw hotkey events |

## Diagnostics

| File | Contents |
|---|---|
| `~/.dsh/nico/apply.log` | plugin lifecycle, raw transcripts, cloud ASR fallback reasons, TTS forensics (pcm/sentences/wav/say paths, outcomes, timings) |
| `~/.dsh/nico/timing.jsonl` | per-turn voice timings (ms since recording began): up / rec-done / stt-done / dsh-start / dsh-first / dsh-done / tts-start / tts-playing / tts-done, plus ok, viaEarly, earlyStats |
| `~/.dsh/nico/cosyvoice/server.log` | TTS service: per-chunk RTF, warmup, tracebacks |
| `~/.dsh/nico/cosyvoice/deploy.log` | deploy orchestration progress |
| `~/.dsh/nico/tap_events.log` | raw hotkey events (`NICO_TAP_DEBUG=1`, for mapping Bluetooth headset buttons) |
| `~/.dsh/nico/corrections.json` | hotword corrections (`{"misheard": "correct"}`); edits apply immediately, no restart. There are no built-in per-word fixes: the planner gets the installed-apps list to resolve a misheard app name to the closest installed app (or asks), and the instant open path checks that the app exists before executing |
| `~/.dsh/nico/memory.md` | long-term memory (dated one-line records) read first every turn; edit it directly, say "清空记忆" to delete it |

## CLI

```sh
nico record /tmp/mic.wav 20   # record 20s from mic
nico say /tmp/foo.wav         # one shot: STT → DSH → TTS playback
nico chat 你好                # send text directly (debug)
nico daemon                   # resident: hold right-⌘ to talk (needs Input Monitoring)
nico sid                      # show/create the fixed session
nico new                      # drop the fixed session (next command starts a new one)
nico words                    # show the hotword corrections table (also editable in Settings)
nico setup                    # extract the sherpa-onnx runtime
```

## Development

### Cordis plugin contract

- Export **`name`** and **`apply(ctx)`** (not `activate`); `apply` returns a cleanup function;
- Use `ctx.get(...)` and `ctx.on(...)` for services/events — never `inject`;
- `package.json` `exports` must list every imported subpath explicitly (unlisted subpaths are blocked);
- The settings GUI may only write volatile leaves (runtime write-back goes through the loader event; the configEditor compose check is fatal);
- Re-apply de-dup: the module-level `live` slot is authoritative; redundant applies are skipped.

### Tests

```sh
node --test        # 143 tests: protocol / step progress / media / client registration / session rotation / TTS interrupt / adaptive VAD / early transcription / timing / wiring smoke
```

Host behaviors (overlay geometry, single-instance lock, real-key hold-to-talk) need manual verification (driver scripts `test/post-*.swift`).

## Known limitations

- The voice flow defaults to `--approval-policy never`: approval-gated operations execute or deny immediately, never suspend. Measured: headless `--approval-policy ask` cannot back a voice-confirmation loop either — approval requests fail closed (`SANDBOX_ESCALATION_UNAVAILABLE`; headless has no approval answerer channel). Interactive confirmation needs DSH core support and is out of the plugin's reach.
- Screen awareness needs the host's Screen Recording permission (DSH desktop app / NicoDaemon.app); without it the capture fails and the command runs text-only.
- The hotkey tap only sees standard HID events; vendor-proprietary headset buttons need `hidutil monitor`.
- Mouth movement is rhythm-faked; RMS-driven lip sync is future work.
- Hands-free endpointing uses freefall's defaults (0.5 s hangover, 750 ms steady-noise escape, -45 dBFS absolute speech floor), measured on its benchmark recordings. If a real mic still cuts or never ends, tune the `EnergyVad` options in `lib/vad.mjs` (`NICO_VAD_THRESHOLD` only affects the pre-STT trim gate, not hands-free endpointing).
- Overlay CDN downloads have no resume (the deploy is atomic — safe to interrupt and rerun).
- RTF is currently ~1.6 (MPS) / ~3 (CPU): long replies synthesize slower than they play — true realtime needs RTF<1 (a more mature torch MPS, or a faster engine).

## License

MIT