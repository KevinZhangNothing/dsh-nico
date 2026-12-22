#!/usr/bin/env node
// Nico CLI — 按住右⌘说一句 → 本地 AI 替我操作电脑
// Usage:
//   nico record <out.wav> [max-sec]   录麦（ffmpeg avfoundation，自动选内置麦克风）
//   nico say <wav>                    STT → DSH → say 朗读
//   nico chat <text...>               文本直发（调试）
//   nico daemon                       常驻：右⌘ hold 录音 → say（需 TCC 授权）
//   nico sid                          显示/创建固定会话 id
//   nico new                          丢弃固定会话（下一条指令开新会话）
//   nico words                        查看热词修正表（路径 + 当前内容）
//   nico setup                        把 sherpa-onnx 运行时从 app.asar 抽取到 ~/.dsh/nico/rt
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
import { transcribe } from '../lib/stt.mjs'
import { runCommand, getSid, ensureSession, resetSession } from '../lib/dsh.mjs'
import { startRecording } from '../lib/recorder.mjs'
import { NICO_DIR, SESSION_ID_FILE } from '../lib/paths.mjs'

const [,, cmd, ...rest] = process.argv

function say(text) {
  if (!text) return
  spawnSync('say', [text], { stdio: 'ignore' })
}

async function runCommandAndSpeak(text) {
  if (!text || text === '（静默）') { say('没听清，请再说一次。'); return }
  const { reply } = await runCommand(text)
  say(reply)
  console.log(reply)
}

function doRecord(out, max) {
  const h = startRecording({ maxSec: max })
  console.error('录音中… 按 Ctrl-C 或等待 ' + max + 's')
  h.done.then((r) => {
    if (r.ok) console.log(r.wav)
    else { console.error('录音失败: ' + (r.error || 'code=' + r.code)); process.exit(1) }
  })
  // for CLI: just wait maxSec (no hotkey in this path)
  process.stdin.setRawMode?.(true)
  process.stdin.on('data', () => { h.stop() })
}

function doDaemon() {
  // Reuse the SAME hold-to-talk loop the cordis parasite uses (lib/voice.mjs).
  return import('../lib/voice.mjs').then(async ({ NicoVoice }) => {
    // Attach handlers before .start(): start() emits 'ready' synchronously.
    let brainRun = null
    try {
      const { createPlannerForRoute } = await import('../lib/brain/model.mjs')
      const { createBrainRunner } = await import('../lib/brain/runner.mjs')
      const plannerFn = createPlannerForRoute({})
      if (plannerFn) {
        let riskModel = null
        try {
          const { createCompleterForRoute } = await import('../lib/brain/model.mjs')
          const { createRiskDeciderModel } = await import('../lib/brain/decider-model.mjs')
          const completeModel = createCompleterForRoute({})
          if (completeModel) riskModel = createRiskDeciderModel({ complete: completeModel })
        } catch {}
        const runner = createBrainRunner({ planner: plannerFn, riskModel })
        brainRun = (text, opts) => runner.run(text, opts)
        console.error('nico: brain 已启用（流式规划 + 即时命令）')
      }
    } catch (e) { console.error('nico: brain 未启用（' + (e?.message || e) + '），使用 DSH 会话') }
    const voice = new NicoVoice({ maxSec: 30, say, brainRun })
    voice.on('ready', () => console.error('nico: 热键就绪，按住右⌘说话'))
    voice.on('rec-start', () => console.error('nico: 录音…'))
    voice.on('rec-capped', () => { console.error('nico: 录音达上限，已自动停止'); say('录音时间到') })
    voice.on('transcript', (t) => console.error('nico: ' + (t || '（静默）')))
    voice.on('reply', ({ ok, reply, reason }) => {
      console.error('nico: 执行' + (ok ? '' : '失败') + (reason ? ' ' + JSON.stringify(reason) : ''))
      console.log(reply)
    })
    voice.on('permission-denied', () =>
      console.error('nico: 无法安装键盘热键（输入监控权限不足）。请在 系统设置 → 隐私与安全性 → 输入监控 中授予宿主（DeepSeek Harness / 本终端），然后重启。'))
    voice.on('exit', (code) => {
      if (code !== 0 && code !== null) console.error('nico: 热键进程异常退出 code=' + code)
      process.exit(code || 0)
    })
    voice.start()
    // CLI has no cordis host to keep the event loop alive: the native tap's
    // poll timer is unref'd, so pin the process here or it exits immediately.
    setInterval(() => {}, 1 << 30)
    console.error('nico: daemon 启动中…（等待热键就绪）')
  })
}

function doSetup() {
  const r = spawnSync('node', [join(PLUGIN_DIR, 'scripts', 'setup-rt.mjs')], { stdio: 'inherit' })
  process.exit(r.status || 0)
}

switch (cmd) {
  case 'record': doRecord(rest[0], Number(rest[1] || 30)); break
  case 'say': {
    const wav = rest[0];
    if (!wav) { console.error('usage: nico say <wav>'); process.exit(2) }
    transcribe(wav).then((text) => {
      console.error('nico: ' + text)
      return runCommandAndSpeak(text)
    }).catch((e) => console.error('nico: 识别失败 ' + (e && e.message || e)))
    break
  }
  case 'chat': runCommandAndSpeak(rest.join(' ')); break
  case 'sid': console.log(getSid()); break
  case 'new': resetSession(); console.log('nico: 已丢弃固定会话，下一条指令开新会话'); break
  case 'words': {
    const { correctionsFile, loadCorrections } = await import('../lib/hotwords.mjs')
    const map = loadCorrections()
    console.error('nico: 修正表 ' + correctionsFile() + '（GUI「Nico 语音」页亦可编辑，保存即镜像到此文件）')
    const entries = Object.entries(map)
    console.log(entries.length ? entries.map(([k, v]) => k + ' → ' + v).join('\n') : '（空）编辑说明见 README「热词修正表」')
    break
  }
  case 'daemon': doDaemon(); break
  case 'permissions': {
    const { createNativeExecutor } = await import('../lib/brain/executor.mjs')
    const { missingPermissions, permissionMessage } = await import('../lib/brain/permission.mjs')
    const ex = createNativeExecutor()
    try {
      const st = await ex.status()
      console.log('accessibility=' + st.accessibility + ' screenRecording=' + st.screenRecording + ' listenEvents=' + st.listenEvents + ' postEvents=' + st.postEvents)
      const missing = missingPermissions(st)
      console.log(missing.length ? permissionMessage(missing) : '权限齐全。')
      if (missing.length) process.exitCode = 1
    } finally { await ex.close() }
    break
  }
  case 'replay': {
    const { readLogs, replayEntries, formatReplay } = await import('../lib/brain/replay.mjs')
    const { join: j } = await import('node:path')
    const { homedir } = await import('node:os')
    const file = process.env.NICO_TASKS_LOG || j(homedir(), '.dsh', 'nico', 'tasks.jsonl')
    const entries = replayEntries(readLogs(file), rest.join(' ') || undefined)
    if (!entries.length) { console.error('nico: 没有匹配的任务记录（' + file + '）'); process.exitCode = 1; break }
    for (const e of entries) console.log(formatReplay(e) + '\n')
    break
  }
  case 'bench': {
    const { readLogs, benchReport } = await import('../lib/brain/replay.mjs')
    const { join: j } = await import('node:path')
    const { homedir } = await import('node:os')
    const file = process.env.NICO_TASKS_LOG || j(homedir(), '.dsh', 'nico', 'tasks.jsonl')
    console.log(benchReport(readLogs(file)))
    break
  }
  case 'setup': doSetup(); break
  default:
    console.error('usage: nico record|say|chat|daemon|sid|words|permissions|replay|bench|setup [args]')
    process.exit(2)
}