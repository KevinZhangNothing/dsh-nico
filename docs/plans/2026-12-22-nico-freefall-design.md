# Nico 流式电脑代理设计（Freefall 风格，右 ⌘ 触发）

日期：2026-12-22
状态：用户已同意（含「验收必须由无上下文污染的子 Agent 完成」这一约束）

## 1. 目标与非目标

把 Nico 的**松键之后的执行流程**改成 Freefall 风格：模型流式输出命令行、每行到达即执行、任务期间用变化屏幕帧回流、简单口令走零模型本地快路径、快判定与安全门并行。**触发方式保持现状**：按住右 ⌘ 说话、松开提交。

非目标（与 Freefall 的差异，刻意不做）：

- 不做常驻语音代理、唤醒词或持续监听麦克风；
- 不说中执行（语音只用于触发；按键期间的提前转写只做转写，不规划不动作）；
- 不做 Live 全双工实时模式；
- 不替换现有 STT / TTS / 悬浮气泡 / 设置页面，不引入 Python 运行时。

## 2. 总体结构

```
右⌘ 按下 → 录音（VAD、提前转写；现有 lib/recorder.mjs、lib/early.mjs）
右⌘ 松开 → 最终转写（现有 lib/voice.mjs、lib/stt.mjs）
  ├─ 取消类整句（现有 isCancelCommand）→ 本地应答
  ├─ 本地即时命令（lib/brain/instant.mjs）→ 零模型 → 统一安全门 → 执行
  └─ 其他 → 流式 Planner（lib/brain/loop.mjs）
         模型按行输出命令（lib/brain/grammar.mjs + line-parser.mjs）
         每行到达 → 立即入队；安全门（lib/brain/gate.mjs）并行评估
         → 串行执行（lib/brain/executor 接口 / 未来的原生 Swift helper）
         → 结果 + 新帧回到下一轮规划，直到 done
```

所有新逻辑放在 `lib/brain/`，保持纯 Node、可离线测试；现有 `lib/dsh.mjs` 的 DSH 会话路径保留为长尾任务逃生舱（文件、shell 等），不在本轮改动内。

| 模块 | 职责 |
|---|---|
| `lib/brain/grammar.mjs` | 单行命令语法：解析坐标/文本/元素命令，越界或非法返回 rejected |
| `lib/brain/line-parser.mjs` | 增量解析：按换行切分流式分片；`done` 之后忽略剩余行；rejected 之后跳过本回复剩余行 |
| `lib/brain/instant.mjs` | 中英文即时命令匹配（滚动、按键、打开 App、输入、again） |
| `lib/brain/gate.mjs` | 安全门：默认本地启发式 + 可注入判定器；返回 allow / confirm / deny |
| `lib/brain/loop.mjs` | 流式规划循环：规划轮 → 解析 → 入队 → 安全门 → 执行 → 回流；六时钟日志 |
| `lib/brain/openai-stream.mjs` | 独立运行时（`nico daemon`）的 OpenAI 兼容 SSE 流式适配 |
| `lib/brain/prompt.mjs` | 规划器系统提示词与历史消息组装（命令语法、坐标约定） |
| `native/...`（P2） | 原生 Swift 执行 helper：屏幕变化帧、AX 元素表、动作、settle、模式 |

## 3. 命令行语法（P1 范围）

一行一条；坐标是当前截图的像素坐标（左上为原点）。接受常见容错：列表符号、编号、反引号、`click(10, 20)` 括号写法、智能引号。

| 行 | 含义 |
|---|---|
| `move X Y` | 移动指针 |
| `click X Y [left\|right\|middle] [xN]` | 坐标点击，默认 left，N ∈ 1..3；别名 `double X Y`、`rightclick X Y` |
| `drag X1 Y1 X2 Y2` | 拖拽 |
| `scroll X Y DX DY` | 在 X,Y 滚动，DX/DY 为像素（正方向待与执行层在 P2 对齐，语法层不解释符号） |
| `type "text"` | 键盘输入；也可 `type #N "text"`（元素输入） |
| `press KEY[+KEY]` / `press #N` / `hold KEY` / `release KEY` | 按键、组合键、按住/松开；元素按压 |
| `wait MS` | 等待毫秒 |
| `open "Safari"` | 打开或前置 App/文件夹 |
| `focus #N` / `point X Y "label"` / `point #N "label"` | 把焦点给元素 / 只指示不动作（Guide） |
| `say "文字"` | 对用户说的话（TTS），不算动作 |
| `done "总结"` | 结束本任务；之后同回复的行忽略 |
| `note "..."` / `task ...` | 任务内备注 / 任务状态，流内处理，不另起推理回合 |

不可识别且不像命令的散文行忽略（返回 null）。命令格式错且以小写/命令开头 → rejected，本回复剩余行跳过（避免按错误前提继续执行）。元素引用 `#N` 必须有本轮元素表且元素存在且 enabled。

## 4. 循环不变量

1. **行到即派发**：解析器一收到 `\n` 就产出命令，循环立即起安全门评估并送入串行执行队列，不等待模型写完。
2. **执行严格串行**：坐标基于当前帧；下一条动作只在前一条执行并 settle 之后开始（安全门可并行评估）。
3. **done 即止**：收到 `done` 后不再接受后续行；队列排空后结束。
4. **安全门先行**：每条物理/视觉命令（含即时命令）执行前必须得到 allow 或明确确认；confirm 且无确认通道 → 跳过并记录，continue。`say`/`note`/`task` 不是动作，不经过安全门。
5. **有界**：最大规划轮数（默认 12，可配）；达到上限返回 reason=max-turns。流结束既无 done 也无动作 → 不无限重试，返回 no-progress。
6. **可取消**：AbortSignal 立即停止流消费、等待中的安全门/确认/执行与后续规划。审核者与执行器会拿到 `ctx.signal` 进行协作清理；即使某次执行不响应 signal，`runTask` 也必须及时返回 `reason='aborted'`，不等它自然结束。
7. **每轮重取上下文**：每轮规划用最新帧、元素表与历史（已确认命令、结果、notes、用户指令）构建；规划回调由调用方注入，P1 用假模型测试。

规划回调签名：`plan({ task, frame, elements, history, turn, signal }) -> AsyncIterable<string>`（文本分片）。执行器签名：`execute(cmd, { frame, signal }) -> Promise<{ ok, summary?, frame?, elements?, settled? }>`。

### 六时钟

每条命令记录（相对任务起点的毫秒）：`observed`（所用帧时间）、`lineStart`、`lineDone`（换行到达）、`queued`、`gateStart`、`gateDone`、`dispatch`、`settled`，另存模板：观察→传输→推理→派发→应用响应→反馈。任务结束写 JSONL（写入路径由调用方注入；P3 接入时传 `~/.dsh/nico/tasks.jsonl`），供 `nico replay` / `nico bench` 使用。被拒绝或未获确认的命令没有 dispatch/settled 字段。

## 5. 原生执行层（P2）

已实现（2026-12-22）：`native/executor/NicoExec.swift`（编译为 `native/executor/nico-exec`，`node scripts/build-executor.mjs`）+ Node 桥 `lib/brain/executor.mjs`。

- 独立 Swift helper，通过**标准输入/输出逐行 JSON** 通信（每请求一行、每响应一行、带 id）；由 Node 桥懒启动——首次任务动作时才 spawn，`close()` 退出；不使用 Unix socket，不常驻。TCC 权限归启动它的进程（daemon 宿主或测试终端）。
- 任务期才抓帧：每次动作后同步调用 ScreenCaptureKit 截主屏并降采样 JPEG（`capture`）；松键前不抓屏。**未实现**「连续变化门控推流」，帧只在动作后与任务开始/每轮规划前按需拍。
- AX 元素表（`elements`）：role、title/value、enabled、actions、frame，编号 `#N`；首次对 Chromium/Electron 需开 `AXManualAccessibility` 并等 350ms（已实测把 7 节点变成 200+，TextEdit 12 个）。
- 模式：Background（默认，仅 AXPress / 元素 value / focus，不动指针）/ Drive（CGEvent 坐标点击、拖拽、滚动、键盘、打开 App；元素 AXPress 不支持时回退到元素中心坐标点击）/ Dry-run / Guide（只回显）。
- 每次派发前核对前台 App：帧带 `app`，桥把 `expectedApp`（帧的 bundleId 或名称）放在 execute **params 顶层**随命令发出（helper 也接受 `cmd.expectedApp` 兜底），helper 比对当前前台 App 不一致则返回 `ok:false, command skipped`；`scope` 可限定允许的 App（由调用方传入）。
- `type` 写后验证：helper 在发送前读取焦点元素的 AX value，发送 Unicode 事件后用同一值比对是否变化；若被输入法/未就绪状态吞掉（TextEdit + 中文输入源实测），改为通过剪贴板 Cmd+V 粘贴再验证（结束后恢复原剪贴板）；两条路都没写入则返回 `ok:false`，不再无条件 `ok:true`。无法读取 AX value 时 summary 标注 `unverified`。
- Background 模式允许 `open`（不合成键鼠、不动指针）；`open` 外的事实性偏差见验收报告。
- 动作后等待界面稳定（指纹变化或 settleMs 上限，默认 300ms），返回新帧与新元素表。
- 未实现：Esc 两次停止、键鼠动即暂停、再按右⌘打断的接线。`cancelTurn()` 会 abort 在途 brain 任务并停止；气泡逐行命令展示走现有 progress 事件（tool/tool-result 步骤）。
- **真机冒烟（2026-12-22）**：TextEdit 临时文件上 `focus #N` → `type`（含中文）→ `press Cmd+S` → 文件内容读回正确 → `scroll` → `click #N`（AXPress 不支持时 drive 回退坐标点击成功）→ `press Cmd+W`。

## 6. 模型接入

- 宿主内（cordis 插件）：`lib/brain/model.mjs#createHostPlanner` 通过 DSH `ctx.llm.stream({provider, model, messages, maxTokens, signal})` 读取 `text-delta` 分片（纯文本）；已从本机 DSH 文档确认 API 存在。
- 独立 `nico daemon` 及能解析 provider 端点的宿主：`createOpenAiPlanner` 用 `lib/brain/openai-stream.mjs` 直连 OpenAI 兼容 `/chat/completions` SSE，带 screenshots 的 `image_url` data URL；凭据从 `~/.dsh/.credentials.yaml` 的 `refs:` 读取；端点从 `~/.dsh/profiles/desktop/cordis.patch.yml` 的 provider 块读取（`baseURL`、`apiKeyEnv`）。默认 `reasoning_effort: 'none'`（litellm 不接受 `'off'`）；默认模型来自 `~/.dsh/nico/settings.json` 的 `reasoning`。
- `lib/brain/runner.mjs`：`createBrainRunner({ planner, mode })` 先 `matchInstant` 零模型命中（需要屏幕坐标的滚动才会 capture）；否则 `runTask` 以新帧+元素表启动。无 planner、planner 未处理或模型在任何动作前失败 → 返回 `handled:false`，由 voice 走旧 DSH 会话（逃生舱）。`NICO_BRAIN=0` 整体关闭新路径。
- `lib/voice.mjs`：注入 `brainRun`，松键并最终转写后调用；brain 未处理时回落到原 `_runCommand`。`cancelTurn()`/停止时 abort brain 的 AbortSignal。
- `lib/dsh.mjs#renderPatch` 的模型条目补 `input: [text, image]`。
- P0 实测（2026-12-22）：`nothing-llm/deepseek-v4.1-flash-fireworks` 经 `http://llm.nothing.local/v1/chat/completions` 能识别图片（纯红图回答 "Red"）；但 `renderPatch()` 生成的 headless provider 模型条目没有 `input: [text, image]`，而 desktop 配置里该模型声明了 image。接入视觉规划时要给补丁模型条目补 `input`，否则 DSH 侧会按纯文本处理。
- Planner 与快判定模型分开配置（慢而强 / 快而小）；P1 只消费注入的 `plan` 回调，后续再加适配。

## 7. 阶段与验收

| 阶段 | 交付 | 验收判据 |
|---|---|---|
| P0 | 技术验证记录 | 视觉模型可读图；`ctx.llm.stream` API 确认；headless 模型 modality 缺口记录；helper 权限路径明确 |
| P1 | `lib/brain/` 核心 + 单测 | 假模型分片下首行在流结束前派发；done/rejected/abort/gate 行为符合不变量；即时命令零模型；`node --test` 全过 |
| P2 | Swift 执行 helper + 模式 | 真机：打开 App → 点元素 → 输入 → 回车 → 滚到底；10 个任务无越权动作；任务外不抓屏 |
| P3 | voice/dsh 接入 + 配置 | 说「往下滚」不产生模型请求；松键后首行动作早于规划流结束；旧 DSH 路径可回退 |
| P4 | 判定器、DSH 逃生舱、replay/bench、设置页、权限引导 | 点击类命令等待安全判定且有记录；replay 打印六时钟表 |

## 8. 独立验收协议（用户硬性要求）

- 验收者必须是一个**全新 `subagent`**（非 `subagent_fork`，不继承任何对话上下文），独立于实现者。
- 交给它的只有：本设计文档（用户需求与验收判据）、实现计划、仓库路径与可运行命令；不提供实现过程说明、内部推理、预期答案或「已通过」的结论。
- 验收者须自行从需求推导检查项，读实现与测试，实际运行测试；对每项给出 PASS / FAIL 与证据（命令输出、文件行号）。不得修改实现。
- 验收报告落盘 `docs/plans/<date>-<phase>-acceptance.md`。任何 FAIL 都阻止「完成」声明；修复后必须换一个新的无上下文子 Agent 复验。
- 实现者（root）不替代验收者下结论；最终答复引用验收报告的原文结论。

- 2026-12-22 P4 第一轮独立验收：全新无上下文 subagent `p4-accept` 判 FAIL。B1：`brainRunner` 在 `start()` 内声明却在 apply 作用域 cleanup 引用 → ReferenceError 被吞，`close()` 永不执行且跳过 `bubbleClose()`。B2：`config.brain.mode` 是 schemastery volatile live reference（对象带 `.get()`），未 unwrap 直接传入 runner → `unknown brain mode: [object Object]`，brain 初始化失败回退 DSH。报告见 `docs/plans/2026-12-22-p4-acceptance.md`。修复：`let brainRunner = null` 提到 apply 作用域（`voice` 旁），cleanup 与 `ctx.effect` lifetime 都以 `Promise.resolve(brainRunner?.close?.()).catch(() => {})` 关闭；`config.brain.mode`/`reasoningEffort` 用 `unwrap()` 解包后再传给 `createPlannerForRoute({ reasoningEffort })`；runner 对带 `.get()` 的 mode 也防御性解包；`replay.mjs` 对错形状的 `commands` 不再抛错。全量 `node --test` 240 项通过。修复后由新的无上下文 subagent 复验。
- 2026-12-22 P4（实现记录）：`lib/brain/decider.mjs`（addressed/complete 启发式 + 可注入判定器）、`lib/brain/replay.mjs`（`nico replay` / `nico bench` 六时钟与按动词汇总）、`lib/brain/runner.mjs` 的长尾逃生舱（终端/shell/git/脚本类请求 `handled:false` 回 DSH）、`anyActed` 修复、`runner.close()` 接到宿主 dispose；`lib/config.mjs` 增 `brain.mode` 与 `brain.reasoningEffort`；README 增加 brain 章节。测试 `test/brain-p4.test.mjs`。

- 2026-12-22 P5 第一轮独立验收：全新无上下文 subagent `p5-accept` 判 FAIL。唯一阻断 B1：权限检查在 runInstant 之后，fake status accessibility:false 时「按回车」仍直接 execute 并返回 instant ok:true，「往下滚」仍 capture+elements+execute——权限缺失时应不触碰屏幕、不执行并返回 reason:'permission'。其余（真实 helper watch Esc×2 stop/输入 input/自身事件排除/unwatch、真实 runner 停止与暂停、frame-stream、riskModel、settings、index 接线、TextEdit 有界冒烟）均 PASS。报告见 `docs/plans/2026-12-22-p5-acceptance.md`。修复：权限 status 检查前移到 runInstant 之前（任何命令，含即时命令）；新增 2 项回归测试（缺失权限时 status 调 3 次、execute/capture/elements/planner 均为 0 且 reason:'permission'；权限齐全时 instant 仍工作）。同一轮还加了安全地板：`heuristicGate(cmd, ctx)` 对「发送/提交/付款/删除」类目标（元素 title/raw 命中 + 任务为发送类）以及发送类任务中的 Return 一律 confirm，`createGate` 把它与模型判定取更严格者 `stricterGate`（模型 allow 不能覆盖本地 confirm/deny；注入判定抛错仍 fail-closed deny）；Esc 按住产生的 autorepeat keyDown 事件不计入连按；`decider.isComplete` 的模型提示带上任务文本。全量 `node --test` 257 项通过。
- 2026-12-22 P5 第二轮：全新无上下文 subagent `p5-reaccept` 判 PASS WITH ISSUES（无阻断）：B1 已修（缺失权限时即时命令也返回 reason:'permission' 且零捕获/零执行/零 planner）；安全地板、Esc autorepeat、watch stop/input、frame-stream、riskModel、settings、TextEdit 冒烟全部实测通过。报告见 `docs/plans/2026-12-22-p5-acceptance-round2.md`。非阻断项中两条已顺手异步修正：runner 的 `createDecider({ completeModel })` 传参名（之前误传成 `complete` 导致提示词分支不可达）；安全地板 SEND_TASK 增英文 send/submit/pay 等词。全量 `node --test` 259 项通过；其余非阻断项记录在报告 §4 未改。
- 2026-12-22 P5 第三轮（最终复验）：全新无上下文 subagent `p5-reaccept3` 判 **PASS（无阻断项）**：全量 `node --test` 259/259 通过；completeModel 经 runner 正确传给 createDecider 并在规划器非 done 时收到 {system,user}（含任务文本）返回 done=true；英文 send/submit/pay 等 9 词 × click Send / press Return 在模型 allow 下均被本地安全地板判 confirm；stricterGate 9 组组合不降级。报告见 `docs/plans/2026-12-22-p5-acceptance-round3.md`。残余非阻断：坐标点击与标题 Transfer/Email 的点击本地仍 allow（COMMIT_TARGET 未含这两词）；报告 §4 其余非阻断项未改。
- 结论：设计 §7 的 P0–P4 阶段与 P5 收尾（设置/权限引导、Esc×2 停止与人工输入暂停、任务期变化帧流与快判定模型）均已完成，每一轮均经全新无上下文 subagent 验收：P1(FAIL→PASS WITH ISSUES)、P2(FAIL×3→PASS WITH ISSUES)、P3(PASS WITH ISSUES)、P4(FAIL→PASS WITH ISSUES)、P5(FAIL→PASS WITH ISSUES→PASS)。
- 2026-12-22 P5（实现记录）：(a) 设置页：`lib/client.js` 的 Nico 设置标签增 `brain.mode` 与 `brain.reasoningEffort` 字段（`lib/brain/settings-fields.mjs` 选项表）；`nico permissions` CLI 与 `lib/brain/permission.mjs`（缺失授权说明 + 面板 URL），runner 任务前查询 helper `status()` 并给出 `reason:'permission'` 中文回复；helper status 增 listenEvents（CGPreflightListenEventAccess）。(b) 中断：Swift helper 增 `watch`/`unwatch`：listen-only CGEventTap 监听 Esc 两次（600ms 窗口）发出 `{"event":"stop"}`、其它人工按键/点击/滚轮/鼠标移动>40px 发出 `{"event":"input"}`，助手自己合成的 CGEvent 用 eventSourceUserData 标记排除。Node 桥增 `watch/unwatch/onEvent`，读取无 id 的事件行。runner 为每个任务建内部 AbortController：stop→中止并回复“已停止。”，input→中止并回复“检测到你在操作，已暂停。”；任务结束 finally 卸载监听并 unwatch；仅任务期间存在。(c) 变化帧流：`lib/brain/frame-stream.mjs` createFrameStream（哈希门控、带时间戳、start/stop、never while idle）；runner 在任务期间启动（interval 默认 700ms），`runTask` 的新 `betweenFrames` 在每轮规划开始时取最新且更新的帧；动作后的新帧仍优先。
- 2026-12-22 P5 真机有界自测：真实 helper watch + 发未标记 Esc 两次 → 约 1s 内 `stopReason:'stop'`“已停止。”；发未标记 A 键 → `stopReason:'input'`“检测到你在操作，已暂停。”；TextEdit 真实 planner+riskModel 任务（输入并保存）4.0s 完成、文件包含标记；即时「按回车」仍零模型。实时 riskModel 三次判定：Return→allow(283ms)、Cmd+S→allow(553ms)、输入 password→deny(421ms)、发送邮件→confirm(239ms)。

## 9. 风险

- 视觉模型延迟（P0 实测一次带图小请求约 2.8s 首 token，含推理）；需要 reasoning effort 可调与快模型选项。
- TCC 权限必须归 helper 自己的 App；打包签名在 P2。
- AX 在 Chromium/Electron 应用上稀疏，需要坐标回退与滚动兜底。

## 10. 验收记录

- 2026-12-22 P1 第一轮：独立无上下文 subagent `p1-accept` 判定 FAIL（abort 不中断 pending gate/confirm/execute；禁用元素在 type/focus/point 上被接受；即时命令「再滚一点」未命中），报告见 `docs/plans/2026-12-22-p1-acceptance.md`。
- 2026-12-22 P1 第二轮：修复后由全新无上下文 subagent `p1-reaccept` 复验，判定 PASS WITH ISSUES（无阻断项）；报告见 `docs/plans/2026-12-22-p1-acceptance-round2.md`。
- 2026-12-22 P2 第一轮：独立无上下文 subagent `p2-accept` 判定 FAIL（B1 Swift 未读 params.expectedApp 导致前台变更保护失效；B2 TextEdit 中 Unicode 输入被吞仍报 ok:true）。报告见 `docs/plans/2026-12-22-p2-acceptance.md`。修复：dispatch 读顶层 expectedApp 并传入 executeCommand；type 加 AX value 前后比对 + 剪贴板粘贴回退 + 失败返回 ok:false。
- 2026-12-22 P2 第二轮：全新无上下文 subagent `p2-reaccept` 判定 FAIL。首轮 B1/B2 确认已修（真实 helper 过期帧被拒且零副作用；TextEdit 立即 type 中文/多段 type 落盘并经 AX+文件双验）。新阻断：B1' ScreenCaptureKit 在两个 helper 同时 capture 时相互卡死且无超时（验收中途挂起约 4 分钟，被宿主终止）；B2' helper spawn EACCES 后 child 未清空、桥无请求级超时。报告见 `docs/plans/2026-12-22-p2-acceptance-round2.md`。- 2026-12-22 P2 第四轮：第三轮失败后，capture 改为 `/usr/sbin/screencapture -x -m -t png` + ImageIO 降采样（scale=1，frame 像素=逻辑点）；桥在请求超时时 SIGKILL 该 helper、清空 child 并重置队列，旧 child 的 exit/error 被忽略；click #N drive 回退加可见范围检查；全量测试 215 项。全新无上下文 subagent `p2-reaccept4` 判 PASS WITH ISSUES（无阻断）：并发 capture 5 轮全成功、Atomics.wait 卡死 helper 超时后恢复、TextEdit 有界冒烟 68/68。报告见 `docs/plans/2026-12-22-p2-acceptance-round4.md`。
- 2026-12-22 P3 独立验收：全新无上下文 subagent `p3-accept` 判 PASS WITH ISSUES（无阻断），报告见 `docs/plans/2026-12-22-p3-acceptance.md`。非阻断项：动作已派发但失败后模型流出错时可能回退 DSH 导致重复（已在 P4 修复为 anyActed 判断）、no-progress/纯元命令不回退 DSH、runner.close 未接线（已在 P4 接上）。
- 2026-12-22 P3（实现记录）：`lib/brain/runner.mjs`、`lib/brain/model.mjs` 新增；`lib/voice.mjs` 注入 brainRun + 回退 + cancelTurn abort；`lib/index.js` 与 `bin/nico.js` 构造 runner；`lib/dsh.mjs` renderPatch 补 `input: [text, image]`；测试 `brain-model.test.mjs`、`brain-runner.test.mjs`、`brain-voice-route.test.mjs`、`brain-runner-http.test.mjs`。宿主真机有界自测（TextEdit 临时文件，真实 qwen3.8-27b 视觉模型）：说「按回车」走 instant（planner 0 次调用），说「在文档的第一行输入 P3_PLANNER_OK 然后保存」→ 模型看图输出 `type #11 "P3_PLANNER_OK"` → `press cmd+s` → `done`，文件读回包含 P3_PLANNER_OK。
- 2026-12-22 P2 第三轮：全新无上下文 subagent `p2-reaccept3` 仍判 FAIL。TextEdit 真机动作链（过期帧拒绝、立即 type 中文、多段 type、Return、Cmd+S 读回、scroll、click #N、Cmd+W）44/44 通过；但 B1' 并发 capture 死锁只被超时变成有界失败（两个 helper 同时或先后 capture 会互相拖到 12s 超时），B2' 被硬阻塞的 helper 超时后桥仍保留死 child，后续调用继续超时。报告见 `docs/plans/2026-12-22-p2-acceptance-round3.md`。
- 根因：ScreenCaptureKit 的 SCScreenshotManager 在并发调用时不稳定挂起（flock 锁并不能阻止此前已卡死的系统捕捉状态）。修复：capture 改为调用系统 `/usr/sbin/screencapture -x -m -t png`（实测 ~0.1s、并发安全）再用 ImageIO 降采样到逻辑分辨率并编码 JPEG；桥在请求超时时 `SIGKILL` 该 helper、清空 child 并重置队列（旧 child 的 exit/error 事件被忽略以免误杀新调用）；click #N 的 drive 回退增加可见屏幕范围检查（用 frame 的 width/height/scale/origin 做坐标换算）。宿主自测：两个 helper 并发 capture 3 轮全部成功（~230ms）；全量 `node --test` 215 项通过；TextEdit 有界冒烟通过（过期帧拒绝→focus→立即 type 中文→多段 type→Return→Cmd+S 读回 3/3→scroll→click #3→Cmd+W）。修复后由新的无上下文 subagent 复验。
- 2026-12-22 15:04 线上发现（v1.1.0）：宿主内 brain 的规划器读取的是旧的 `~/.dsh/nico/settings.json`（qwen3.8-27b），而用户在 NICO 设置里选定/持久化的「推理模型」由宿主 `NicoSettings.reasoningRoute()` 提供并写入 profile 配置（deepseek-v4.1-flash-fireworks）——legacy DSH 回的正是 deepseek，而 brain 规划器打到 qwen3.8-27b 得到 HTTP 500 后回落 DSH。修复（v1.1.1）：`lib/index.js` 在宿主内创建 planner/completer 时显式传入 `settings.reasoningRoute()` 的实时 route（`...routeOption`），不再走 settings.json 默认值；settings.json 仅作为独立 daemon 的兜底保留。测试：`test/brain-model.test.mjs` 验证显式 route 覆盖陈旧 settings.json；`test/brain-p4.test.mjs` 静态断言 index.js 传递实时 route。全量 `node --test` 263 项通过。
- 2026-12-22 录音误听（v1.1.2）：云端 ASR `qwen3-asr` 把 “Lark” 听成 “Luck”/“And luck。”（`apply.log` 15:09/15:10/15:11/15:13）。修复：(1) `lib/hotwords.mjs` 内置上下文限定纠正（`打开Luck…`→`打开Lark…`、`open Luck`→`open Lark`、`And luck。`→`打开Lark`，不动 good luck 等普通英文）；(2) `lib/brain/instant.mjs` 的 `open` 即时路径加 `OPEN_TRAILING` 守卫：`打开X给…/发消息/搜索…` 这类多子句交给规划器；(3) `native/executor/NicoExec.swift#findAppURL/appMatches` 按 bundle id、.app 文件名、CFBundleName/CFBundleDisplayName/localized name 与别名解析应用（Lark→/Applications/LarkSuite.app，com.larksuite.larkApp；open -a Lark 原本会失败）；桥增 `resolveApp`。真机实测 helper 解析 Lark/飞书/LarkSuite→LarkSuite.app，Luck→未找到；runner 直跑「打开Lark」Lark 到前台。测试 267 项通过。
- 2026-12-22 15:40 反馈修正（v1.1.3）：用户指出「不能针对 Luck→Lark 这种逐词写死处理，其他词识别错误怎么办」。撤掉 v1.1.2 的内置逐词纠正（hotwords 仅保留用户可编辑的 corrections 机制）。改为通用方案：(1) 原生 helper 新增 `listApps`（扫 /Applications、/System/Applications、~/Applications，含 CFBundleName/DisplayName/localised/file/别名/bundleId），桥 `listApps()`；runner 规划前取一次并注入 planner 上下文，`buildPlannerMessages` 在用户消息里加 Installed apps 紧凑列表，系统提示要求：听错的名字优先映射到最接近的已安装应用（拼写/发音相近），没候选才用 say 反问，不要把听错的短句打进输入框；`model.mjs` 的 OpenAI/host planner 透传 installedApps。(2) 即时 `open`：先 `resolveApp(target)`，不存在则交回规划器（无规划器则中文反问、不执行、不硬开）；存在则用解析到的正式名称执行。(3) 全局测试 271 项通过；真实 dry-run 规划器对「打开Luck」输出 `say "我没有找到名为 Luck 的应用,请问您指的是哪个应用？"` + done（不再盲开或用错词输入）。
