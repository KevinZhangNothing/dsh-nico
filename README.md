# dsh-nico

> 按住右 ⌘ 说一句，本地 AI 替我操作电脑。DSH cordis 插件：本地语音识别 → DSH 会话执行 → 本地神经语音播报，可选 Live2D 鲸鱼娘悬浮窗。

[English](README.en.md)

<p align="center">
  <img src="assets/readme/hero-zh.png" alt="dsh-nico：按住右 Command 说一句，本地 AI 替我操作电脑">
</p>

## 目录

- [快速开始](#快速开始)
- [能做什么](#能做什么)
- [功能](#功能)
- [工作原理](#工作原理)
- [CosyVoice 语音服务](#cosyvoice-语音服务)
- [配置参考](#配置参考)
- [诊断](#诊断)
- [CLI](#cli)
- [开发](#开发)
- [已知限制](#已知限制)

## 快速开始

**需要**：macOS、DSH 桌面应用（提供 SenseVoice 模型与 sherpa-onnx 运行时）。

1. 安装插件：

   ```sh
   dsh plugin --profile desktop add https://github.com/KevinZhangNothing/dsh-nico/releases/download/v1.1.4/dsh-nico-1.1.4.tgz
   # 或直接从源码安装
   dsh plugin --profile desktop add git+https://github.com/KevinZhangNothing/dsh-nico.git
   ```

   CLI 守护（`nico daemon`）把 `--profile desktop` 换成 `--profile headless`。

2. 一次性准备运行时：

   ```sh
   nico setup                        # 从 DSH 桌面应用 app.asar 抽取 sherpa-onnx → ~/.dsh/nico/rt
   node scripts/setup-overlay.mjs     # 可选：Live2D 素材 + overlay 运行库
   ```

3. 打开 DSH「设置 → Nico 语音」，按需选择识别模型、播报音色；默认是本地 SenseVoice + macOS `say`。
4. 按住右 ⌘ 说一句，松开即发送。

- SenseVoice 模型（228M）由 DSH 桌面应用预装在 `~/.dsh/speech-to-text/`。
- 原生热键模块（`hotkey_tap.node`）安装时自动编译；失败自动回退 JXA 后端。
- 首次 `nico say` / `nico daemon` 自动创建固定会话。
- 想要神经播报：在同页部署 CosyVoice 并选择引擎，见 [CosyVoice 语音服务](#cosyvoice-语音服务)。

## 能做什么

| 场景 | 说法 / 操作 | 行为 |
|---|---|---|
| 让 DSH 干活 | 按住右 ⌘ 说一句，松开 | 本地 STT → 固定 DSH 会话 → 执行 → 播报 |
| 看一眼屏幕 | 「这个报错是什么」「看看我的屏幕」 | 松键后自动截一张屏，会话先用 `read_image` 看图 |
| 换话题 | 「新会话 / 新开一个对话 / 清空会话」，或点人物窗「新会话」 | 轮换固定会话（旧会话保留在 DSH 会话列表） |
| 收手 | 「算了 / 取消 / 不要了」 | 不进会话，只轻声应「好的」 |
| 记住一件事 | 「记住…」 | 追加到 `~/.dsh/nico/memory.md`，之后会话先读它 |
| 忘掉记忆 | 「清空记忆 / 忘掉之前的话」 | 删除 `memory.md`（与「清空会话」互不干扰） |
| 免提 | 设置页开启免提，或 `NICO_HANDS_FREE=1` | 播完自动开麦，停顿约 0.5s 自动提交 |
| 看进度 | 气泡 working 态 | 列出实际动作（读取文件、跑测试 …） |

## 功能

### 语音输入

- **本地语音识别**：SenseVoice（ONNX int8，sherpa-onnx），16k mono，完全离线；可选云端 ASR（端点/密钥自动从宿主 DSH 模型配置读取）。送识别前按噪声底自适应裁掉首尾静音（能量门控）：误触按键不触发识别与会话，尾静音不再诱发 SenseVoice 幻觉字符。
- **提前转写**：说完停顿 250ms 就先对已录下的音频跑 STT；松键（或免提静音窗）时若此后再没有新话音，直接用这份结果，否则丢弃并整段重转（借鉴 freefall 的 early.py）。本地与云端 STT 默认开启（云端同一句可能多次请求）；`NICO_EARLY_STT=off` 可关闭。
- **暂定预览**：按住说话期间，云端 STT 约每 800ms 对当前快照转写一次，气泡在 listening 状态显示暂定文字，不触发语义执行；松手后的最终识别照旧走 early/full 并替换预览。`NICO_PREVIEW_MS=0` 可关闭。
- **文本清洗与语言提示**：云端/本地结果会丢掉 `[BLANK_AUDIO]`、`(coughing)`、`♪` 这类噪声标注，空结果不进入会话；`NICO_STT_LANGUAGE=zh|en|...` 可给 SenseVoice 和云端 `/audio/transcriptions` 显式传语言提示。
- **免提模式**：每条回复播完自动重开录音；自适应能量 VAD（噪声底学习 + 稳态噪声逃逸）在说完停顿约 0.5 秒后自动提交，无需按键。按住右 ⌘ 时优先按「按住说话」处理：停顿不结束录音、不自动提交，松开右 ⌘ 后才执行语义。
- **录音上限提示**：录音达到上限（默认 30s）自动停止并语音/气泡提示「录音时间到」，长句尾部被截断时不再静默丢音。
- **口语取消**：整句「算了 / 取消 / 不要了」不进入会话，直接轻声应「好的」，不再污染固定会话上下文。

### 会话与记忆

- **固定会话 + 主动轮换**：语音指令落在固定 headless 会话（多轮上下文，`--approval-policy never`）。说「新会话 / 新开一个对话 / 清空会话」即轮换；人物窗右上角**「新会话」按钮**点击等效（语音同音字误听时的可靠入口）。旧会话保留在 DSH 会话列表。人物头部左侧有对称的**「刷新会话」按钮**：点它只让当前 DSH App 的工作区侧边栏重新从宿主拉取一次会话列表（`ctx.sessions.refresh()` → `session.list`），不切换、不新建、不发送任何消息。
- **会话引导语**：首次建会话时发送的语音输出契约（回复不超过两句话、禁止复述任务输出等），GUI「Nico 语音」页可自定义追加内容，改后自动重建会话。
- **长期记忆**：会话契约要求先读 `~/.dsh/nico/memory.md` 再回答；说「记住…」或出现值得记住的信息（计划、截止日期、偏好、称呼），会话自动往该文件追加一行带日期的记录，过期记忆自动清理。纯本地文件：直接打开看、改、删。
- **屏幕感知（说「这个」）**：指令提到屏幕内容时（「这个报错是什么」「看看我的屏幕」「帮我把这个窗口关了」），松键后自动截一张屏，会话先用 `read_image` 看图再回答——不用描述当前在哪个窗口；截图写临时目录，回合结束即删，不留存、不上传。宿主无「屏幕录制」权限时自动退化为纯文本指令。
- **tier-1 能力**：文件/shell 操作（整理桌面、找文件、转格式）零安装。

### 播报与界面

- **神经语音播报**：CosyVoice2-0.5B 常驻服务（模型只加载一次），**服务端流式播放**——按句合成、chunk 直推 `sounddevice.OutputStream`（CoreAudio），首声 ~3-5s；失败逐级回退（整段 wav + afplay → macOS `say`）。新任务进入即打断在途播报（generation 递增 + 清空队列，立即静音）。
- **情感音色**：AISHELL-3 参考音色 + CosyVoice2 instruct2 情感指令（如「用开心的语气说」），GUI 下拉选择。
- **Live2D 悬浮窗**：双 NSPanel（人物窗 + 毛玻璃气泡窗）驱动七态（listening/thinking/working/start/speaking/end/fail），人物常驻可拖动、位置记忆；「新会话」与「刷新会话」两个原生按钮分列人物头部两侧（关于头部中心对称）。
- **任务动作清单**：气泡的 working 态直接列出实际做了什么（读取 voice.mjs、改流式解析、跑测试，✓/●/○），提示行写当前动作「正在做：…」——不显示序号、比例或进度条。清单由会话用 `todo_write` 维护；未用清单时回退为最近几步工具动作。事件来自 headless `--json` 流，不朗读、不打断播报，任务结束随即收起。

  <img src="assets/readme/overlay.png" width="240" alt="实机截图：人物窗常驻桌面，头顶是「新会话」按钮">

## 工作原理

### 一条指令的旅程

```
按住右⌘ ──► 录音 ──► STT（本地 SenseVoice / 云端 ASR）
                          │
                          ▼
              DSH headless 固定会话（多轮上下文）
                          │
                          ▼
              回复文本 ──► TTS 服务（CosyVoice2 常驻进程）
                              ├─ 服务端流式播放：/speak（sounddevice/CoreAudio）
                              ├─ 回退：整段 wav + afplay / macOS say
                              └─ 打断：/interrupt（generation 清队列）
                          │
                          ▼
              Live2D 悬浮窗（人物 + 毛玻璃气泡 + 「新会话」按钮）
```

两种宿主形态，共用同一套语音循环（`lib/voice.mjs`）：

1. **cordis 插件（默认）**：挂进 DSH 桌面/lark 宿主进程，热键随宿主存活；
2. **CLI 守护**：`nico daemon` 独立运行（`NicoDaemon.app` 承载 TCC 授权）。

### 语音前端

- **端点判断**：20ms 帧 RMS；噪声底 EMA 只在非语音帧更新，语音阈值 = `max(-45 dBFS, 噪声底 + 12 dB)`；90ms 语音开口，500ms 静音收尾。语音结束后若出现比峰值低 ≥10 dB、且 750ms 内波动 ≤6 dB 的稳态声（风扇/底噪），提前收尾并把噪声底抬到该电平；学到的噪声底跨录音保留。
- **提前转写**：30ms 窗监听 250ms 停顿；快照后只要再出现超过噪声底的声音，就作废重转；作废任务不阻塞整段转写。本地 STT 的有效 early 快照会先发 `preview` 到气泡（`take()` 消费后不再重复预览）；云端预览统一走下一节的 `PreviewTranscriber`。
- **暂定预览**：云端 STT 用当前录音快照每 800ms 发一次请求（上一请求未回不重入；文本不变不重发；松手/停止即丢弃未回结果）。它只更新气泡的 listening 文本，不写 `lastTranscript`、不触发 `runCommand`；最终仍由 `_onUp()` 的 early/full 结果决定。
- **裁剪门控**：无 `NICO_VAD_THRESHOLD` 时用同一噪声底自适应阈值；设了则退回固定 RMS 阈值（只影响送识别前的裁剪，不影响免提断句）。
- **耗时观测**：每轮写一行 `~/.dsh/nico/timing.jsonl`（`up / rec-done / stt-done / dsh-start / dsh-first / dsh-done / tts-start / tts-playing / tts-done` + `ok / viaEarly / earlyStats`）。

### 会话管理

- 固定会话 id 存 `~/.dsh/nico/session_id`，绑定 cwd 存 `session_cwd`（dsh 会话拒绝跨目录接管，插件对每次 `dsh` spawn 传记录的 cwd）。
- 轮换触发：语音新会话短语 / 「新会话」按钮 / 引导语变更 / 会话被其它消费者抢占（自动重试）。点「新会话」按钮会先取消在途语音 turn（迟到的进度/终稿/TTS 不再写回）再重置会话。
- 轮换即删 id，下一条指令懒重建（含引导语）；按钮触发为**立即重建**并语音确认。
- 引导语：内置契约（结论先行、两句话内、禁复述任务输出）+ GUI 自定义追加；缓存于 `greeting.txt`，变更自动重建会话。

## CosyVoice 语音服务

GUI「Nico 语音」页操作：检测 / 部署 / 启动 / 停止，进度见 `~/.dsh/nico/cosyvoice/deploy.log`。

**部署形态**（自动选择，见 `scripts/setup-cosyvoice.mjs`）：

| 优先级 | 形态 | 说明 |
|---|---|---|
| 1 | `cosyvoice/mps-{src,venv}` | [ZoneTwelve/CosyVoice-MPS](https://github.com/ZoneTwelve/CosyVoice-MPS) fork + torch 2.15，**RTF 1.6**，频谱 QA 通过 |
| 2 | `cosyvoice/{src,venv}` | 官方源码 + torch 2.3.1，CPU，RTF ~3 |

> ⚠️ torch 2.3.1 的 MPS 输出为损坏音频（饱和噪声/全零，实测 rms=0.000 或 std=0.94），已禁用；升级 torch ≥2.4 后可用 `NICO_TTS_DEVICE=mps` 重试。MPS 部署重装依赖会把 torch 降回 2.3.1——部署脚本已跳过该步骤。

**流式播放协议**（`cosyvoice_server.py`）：

- `POST /v1/audio/speak` — NDJSON 事件：`{"event":"accepted"}` → `{"event":"playing"}`（首包入队）→ `{"event":"done","played":bool}`；按句合成、chunk 直推常驻 `sounddevice.OutputStream`；
- `POST /v1/audio/interrupt` — generation 递增 + 清空播放队列，立即静音；旧推理在下个 chunk 边界发现过期即停（逻辑中断，不强杀 MPS/CPU 推理）；
- `POST /v1/audio/speech` — OpenAI 兼容整段合成（wav / pcm 流），供回退与调试。

诊断落盘：`~/.dsh/nico/cosyvoice/server.log`（合成 rtf、traceback）。

## 流式电脑操作 brain（Freefall 风格，右⌘ 触发）

按住右⌘ 说话、松开提交的触发方式不变；松键后的执行流程有两条路：

- **本地即时命令**：上/下滚、滚到顶底、再滚一点、回车/esc/组合键、打开 App、简单输入、再来一次 → 不调用模型，直接走安全门与原生执行层。
- **流式规划**：其余请求把当前截图（data URL 图片）与元素表发给配置的模型，模型按行输出命令（`click X Y` / `press #N` / `type "…"` / `done "…"` 等，见 `lib/brain/prompt.mjs`）。每行到达即过安全门并串行执行，结果与新帧进入下一轮，直到 `done`。模型不可用或属于长尾任务（终端/shell/git/脚本类）时回退到原有 DSH 会话。
- **开关**：`NICO_BRAIN=0` 关闭新路径；`NICO_BRAIN_MODE=background|drive|dry-run|guide`（默认 `drive`）；`NICO_BRAIN_REASONING` 默认 `none`。宿主配置 `brain.mode` 同义。
- **原生执行层**：`native/executor/NicoExec.swift`（开发时 `node scripts/build-executor.mjs` 编译到 `native/executor/nico-exec`；从 GitHub / npm 安装时包内只有 Swift 源码，首次使用时自动编译到 `~/.dsh/nico/rt/nico-exec`，需要机器上有 `swiftc`）；首次任务动作时懒启动，`close()` 退出。`drive` 用 CGEvent，`background` 只用 AXPress / 设值 / 聚焦；每次派发前核对前台 App 与取帧时一致，否则拒绝。输入后用 AX 值验证是否真的写入，未写入会回退剪贴板粘贴，仍失败则返回 `ok:false`。
- **日志与回放**：每个任务在 `~/.dsh/nico/tasks.jsonl` 追加一行，含每条命令的 observed/lineStart/lineDone/gateStart/gateDone/dispatch/settled 时钟。`nico replay [序号|任务文本]` 打印时钟表，`nico bench` 汇总。
- **安全**：安全门可注入快判定模型（`lib/brain/decider-model.mjs`；规划器路由同一模型，一次短请求约 0.3–0.6s，与规划流并发；失败/超时/乱答一律回落本地启发式）；含密码/验证码/付款类文本、Cmd+Q 等退出快捷键默认需确认（没有确认 UI 时 fail closed）。
- **中断**：任务运行期间原生 helper 开一个只听不看（listen-only）的事件监听：Esc 两次 → 停止（“已停止。”），其他人工键鼠输入 → 暂停（“检测到你在操作，已暂停。”），随后不自动续跑；任务结束监听即卸载。`cancelTurn()`/`abort` 仍可中止在途任务。
- **任务期变化帧流**：规划任务进行期间每约 700ms 抓一次帧并按内容哈希门控，只有屏幕真的变了才保留带时间戳的新帧，下一轮规划会用它（`lib/brain/frame-stream.mjs`）；空闲/未松键时不采样。
- **设置**：设置页「Nico 语音」新增「电脑操作模式」（brain.mode：默认 drive / background / dry-run / guide）与「规划器推理强度」（brain.reasoningEffort，留空默认 none）。
- **权限**：`nico permissions` 打印 accessibility / screenRecording / listenEvents / postEvents 状态并给出对应系统设置面板指引；任务前 runner 检查权限，缺失时直接中文提示（`lib/brain/permission.mjs`）。
- **未实现**：Live 全双工、边说边执行（触发期间只转写不动作）；确认 UI（需确认的命令目前 fail closed 并写入结果给规划器）。

## 配置参考

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `NICO_HOME` | `~/.dsh/nico` | 全部状态根目录 |
| `NICO_TTS_DEVICE` | `cpu`（fork 源码） | `mps` 启用 Apple GPU（torch ≥2.4 才可用） |
| `NICO_TORCH_THREADS` | `8` | TTS 服务 torch 线程数 |
| `NICO_TTS_STREAM` | 关 | `1` 启用废弃的 ffplay 流式实验路径 |
| `NICO_RT` / `NICO_RT_ROOT` | `~/.dsh/nico/rt` | sherpa-onnx / overlay 运行时 |
| `NICO_MODEL_DIR` | `~/.dsh/speech-to-text/...` | SenseVoice 模型目录 |
| `NICO_SESSION_CWD` | `~` | 会话创建 cwd |
| `NICO_BUBBLE_RADIUS/PAD_X/PAD_Y/ALPHA/GAP` | 22/14/10/0.7/12 | 气泡外观（宿主 spawn 时注入） |
| `NICO_POS_FILE` | `~/.dsh/nico/bubble_pos.json` | 人物窗位置记忆 |
| `NICO_SPRITE_DIR` | rt/sprite | 鲸鱼娘表情立绘 |
| `NICO_LIVE2D_SRC` | 插件同级 live2d 仓库 | overlay 部署素材源 |
| `NICO_VAD_THRESHOLD` | 未设（自适应） | 固定 RMS 阈值（20ms 帧，0..1）。不设 = 噪声底 + 12 dB（绝对下限 -45 dBFS）；设了 = 退回旧的固定阈值（仅影响送识别前的裁剪门控） |
| `NICO_EARLY_STT` | `auto` | 提前转写：默认开启（本地/云端同句均可多次请求）；off 关闭 |
| `NICO_PREVIEW_MS` | `800` | 云 STT 暂定预览间隔（毫秒）；0 关闭 |
| `NICO_STT_LANGUAGE` | 未设（自动） | 显式语言提示（如 `zh`/`en`），传给本地 SenseVoice 与云端 transcription 请求 |
| `NICO_AUDIO_DEVICE` | 自动 | avfoundation 输入设备，如 `:1`；默认从设备列表优先选内建麦克风，避免虚拟输入占住 `:0` 录到静音 |
| `NICO_HANDS_FREE` | 关 | `1` 开启免提模式（CLI 守护场景；GUI 走设置开关） |
| `NICO_TAP_DEBUG` | 关 | `1` 记录热键原始事件 |

## 诊断

| 文件 | 内容 |
|---|---|
| `~/.dsh/nico/apply.log` | 插件生命周期、语音识别原文、云端 ASR 回退原因、TTS 结果取证（pcm/sentences/wav/say 各路径结果与耗时） |
| `~/.dsh/nico/timing.jsonl` | 每轮语音耗时（毫秒，自录音开始）：up / rec-done / stt-done / dsh-start / dsh-first / dsh-done / tts-start / tts-playing / tts-done，以及 ok、viaEarly、earlyStats |
| `~/.dsh/nico/cosyvoice/server.log` | TTS 服务：合成 rtf、warmup、traceback |
| `~/.dsh/nico/cosyvoice/deploy.log` | 部署编排进度 |
| `~/.dsh/nico/tap_events.log` | 热键原始事件（`NICO_TAP_DEBUG=1` 开启，用于映射蓝牙耳机按键） |
| `~/.dsh/nico/corrections.json` | 热词修正表（`{"误听词": "正确词"}`），改动即时生效，无需重启。**没有内置的逐词纠正**——语音识别难免听错任意词：规划器会把「已安装应用列表」当上下文，把听错的 App 名对齐到最接近的已安装应用或先问你；即时「打开X」也会先解析 X 是否存在，找不到就交给规划器（没有规划器则直接反问你，不会硬开或把错词打进输入框）。你自己常错的词仍可写进这张表（GUI 或本文件）。 |
| `~/.dsh/nico/memory.md` | 长期记忆（带日期的单行记录），会话每轮先读；可直接编辑，说「清空记忆」即删 |

## CLI

```sh
nico record /tmp/mic.wav 20   # 录 20s 麦
nico say /tmp/foo.wav         # 一句话：STT → DSH → 播报
nico chat 你好                # 文本直发（调试）
nico daemon                   # 常驻：按住右⌘说话（需输入监控授权）
nico sid                      # 显示/创建固定会话
nico new                      # 丢弃固定会话（下一条指令开新会话）
nico words                    # 查看热词修正表（GUI「Nico 语音」页亦可编辑）
nico setup                    # 抽取 sherpa-onnx 运行时
```

## 开发

### Cordis 插件契约

- 导出 **`name`** 与 **`apply(ctx)`**（不是 `activate`），`apply` 返回清理函数；
- 设备/服务用 `ctx.get(...)` 与 `ctx.on(...)`，不用 `inject`；
- `package.json` 的 `exports` 显式列出实际被导入的子路径（未列出的会被挡）；
- 设置 GUI 只能写 volatile 叶子（运行时回写走 loader 事件，configEditor 组合校验是 fatal）；
- re-apply 去重：模块级 `live` 槽为权威，重复 apply 直接跳过。

### 测试与验证

```sh
node --test        # 143 项：协议/分步进度/媒体/客户端注册/会话轮换/TTS 打断/自适应 VAD/提前转写/耗时/接线冒烟
```

overlay 几何、单实例锁、真实按键 hold-to-talk 等宿主行为需人工验证（驱动脚本 `test/post-*.swift`）。

## 已知限制

- 语音流程默认 `--approval-policy never`：审批门操作直接执行/拒绝，不会挂起。实测 headless 下 `--approval-policy ask` 也无法做语音确认回路：审批请求 fail-closed（`SANDBOX_ESCALATION_UNAVAILABLE`，headless 无审批 answerer 通道），交互式确认需 DSH 核心支持，插件层无法补齐。
- 屏幕感知依赖宿主的「屏幕录制」权限（DSH 桌面应用 / NicoDaemon.app）；无权限时截屏失败，指令仍按纯文本执行。
- 热键 tap 只能看到标准 HID 事件；厂商私有 report 的耳机按键需 `hidutil monitor` 抓取。
- 说话口型为节奏假口型；RMS 驱动留待接入音频分析。
- 免提断句沿用 freefall 的默认值（hangover 0.5s、稳态噪声逃逸 750ms、语音绝对下限 -45 dBFS）；这些是在其基准录音上验证的，真实麦克风/环境若仍误切或不结束，可调 `lib/vad.mjs` 中 `EnergyVad` 的参数（`NICO_VAD_THRESHOLD` 只作用于送识别前的裁剪门控，不改变免提断句）。
- overlay 素材 CDN 下载无断点续传（脚本为原子部署，可中断重跑）。
- RTF 当前 ~1.6（MPS）/ ~3（CPU），长回复的播报总时长仍大于合成时长——真·实时需 RTF<1（等 torch MPS 进一步成熟或换更快的引擎）。

## License

MIT