import z from '@deepseek-ai/schemastery'

// Host-visible plugin configuration. Volatile leaves are served through the
// GUI configForms service and may be edited without replacing the plugin entry.
const Config = z.object({
  // Session bootstrap message, sent once when Nico's fixed headless session
  // is first created. Empty → built-in default. Written by the settings GUI
  // (volatile leaf); dsh.mjs reads it via NicoSettings.greeting().
  greeting: z.string().default('').volatile(),
  // Hotword corrections as JSON text: {"误听词": "正确词"}. Empty → the
  // ~/.dsh/nico/corrections.json file (CLI hand-edit path) is authoritative.
  corrections: z.string().default('').volatile(),
  // Hands-free mode: after each spoken reply the mic reopens automatically and
  // silence endpointing (1s) submits the next utterance — no keypress between
  // turns. Written by the settings GUI toggle (volatile leaf).
  handsFree: z.boolean().default(false).volatile(),
  autoStart: z.boolean().default(true),
  maxSec: z.number().default(30),
  speak: z.boolean().default(true),
  bubble: z.boolean().default(true),
  reasoning: z.object({
    provider: z.string().default('').volatile(),
    model: z.string().default('').volatile(),
  }).default({ provider: '', model: '' }),
  // Streaming computer-use brain (Freefall-style, still right-⌘ triggered).
  // mode: background = AX only; drive = CGEvent input (default); dry-run / guide = no action.
  // reasoningEffort: provider reasoning_effort value (default 'none' for litellm).
  brain: z.object({
    mode: z.union(['', 'background', 'drive', 'dry-run', 'guide']).default('').volatile(),
    reasoningEffort: z.string().default('').volatile(),
  }).default({ mode: '', reasoningEffort: '' }),
  stt: z.object({
    // Empty means "not migrated yet"; NicoSettings resolves it to the saved
    // file selection, then to local. The GUI always writes local or cloud.
    engine: z.union(['', 'local', 'cloud']).default('').volatile(),
    model: z.string().default('').volatile(),
    // Which provider serves the cloud ASR. Empty → follows the selected
    // reasoning provider. The endpoint + key are read from the host's own
    // model config (lib/models.mjs resolveProviderEndpoint), never hardcoded.
    cloudProvider: z.string().default('').volatile(),
  }).default({ engine: '', model: '', cloudProvider: '' }),
  // Speech output. engine '' resolves to 'say' (macOS built-in). 'cosyvoice'
  // routes replies through a local CosyVoice2 deployment exposing the
  // OpenAI-compatible POST /v1/audio/speech; instruct is the CosyVoice2
  // emotion instruction prepended with <|endofprompt|>.
  tts: z.object({
    engine: z.union(['', 'say', 'cosyvoice']).default('').volatile(),
    url: z.string().default('').volatile(),
    model: z.string().default('').volatile(),
    // Voice name → reference wav (see VOICE_MAP in cosyvoice_server.py).
    // 'default' → zero_shot_prompt.wav, 'cross_lingual' → cross_lingual_prompt.wav.
    // Empty string uses the server default (zero_shot_prompt.wav).
    voice: z.string().default('').volatile(),
    instruct: z.string().default('').volatile(),
    speed: z.number().default(1).volatile(),
    // GUI → plugin command channel: the settings GUI may only write volatile
    // leaves (dsh-settings rejects ordinary fields). The plugin listens for
    // 'loader/volatile-update' and the GUI resets install to '' right after.
    // Progress NEVER flows back through settings — runtime configEditor writes
    // can fail the compose check and take the whole host down (seen in the
    // 2026-11-10 host crash); the GUI polls the service probe instead.
    install: z.union(['', 'deploy', 'start', 'stop']).default('').volatile(),
  }).default({ engine: '', url: '', model: '', voice: '', instruct: '', speed: 1, install: '' }),
})

export default Config