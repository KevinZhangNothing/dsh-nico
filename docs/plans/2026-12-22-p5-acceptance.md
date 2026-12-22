# P5 独立验收报告（2026-12-22）

- 验收者：全新无上下文子 Agent `p5-accept`（lead 委托的非 fork 子 Agent；未参与实现，无实现过程上下文）
- 仓库：`/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`（当前工作区）
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §1–§8、§10 的 P5 记录；`docs/plans/2026-12-22-nico-freefall.md` P5 段；lead 本轮交付范围与验收清单
- 环境：macOS 27.2.1 (26B131)，Node v25.5.0；当前终端进程 TCC 权限齐全（accessibility / screenRecording / listenEvents / postEvents 均 true）
- **总结论：FAIL。** 构建、252 项全量测试、watch / runner / frame-stream / 模型 / 设置 / index 接线与有界真机冒烟均通过，但存在 1 个阻断项 B1（权限缺失时即时命令绕过权限检查）。

## 0. 阻断项

### B1 — 权限检查只覆盖 planner 路径；instant 命令在权限缺失时仍抓屏/执行，且不返回 `reason:'permission'`

**代码**：`lib/brain/runner.mjs:112` 先执行 `await runInstant(...)`（内部 :74 `capture`、:75 `elements`、:88 `execute`），到 :119–128 才做 `ex.status()` / `missingPermissions` 权限检查。设计 §10 P5 记录要求「runner 任务前查询 helper `status()` 并给出 `reason:'permission'` 中文回复」，本轮验收清单也要求「runner 权限缺失时不触碰屏幕且返回 reason:'permission'」。

**独立复现**（/tmp/p5-accept-runner.mjs，fake executor 的 `status()` 返回 `{accessibility:false,screenRecording:true,listenEvents:true,postEvents:true}`）：

```text
PERM_MISSING_PLANNER {"handled":true,"ok":false,"reason":"permission","reply":"需要授权：辅助功能。请在 系统设置 → 隐私与安全性 → 辅助功能，勾选 Nico（NicoDaemon / 启动它的应用）。授权后重启 Nico。","missing":["accessibility"],"calls":["status"],"plannerCalls":0}
PERM_MISSING_INSTANT_PRESS {"handled":true,"ok":true,"reason":"instant","reply":"好了。","via":"instant","calls":["execute"]}
PERM_MISSING_INSTANT_SCROLL {"handled":true,"ok":true,"reason":"instant","reply":"好了。","via":"instant","calls":["capture","elements","execute"]}
```

即：缺辅助功能权限时，planner 任务正确返回 `reason:'permission'` 且只调了 `status`；但「按回车」直接走到 `execute`，返回 `reason:'instant'`、`ok:true`；「往下滚」还先调用了 `capture` 与 `elements`（触碰屏幕），再 `execute`。既不返回 `reason:'permission'`，也不满足「不触碰屏幕」。

**建议**：把 `status()`/`missingPermissions` 检查移到 `runInstant` 之前（注意保留无 planner 时回落 DSH 的语义和旧 helper/fake 的容错）。

## 1. 逐项验收

| # | 验收项 | 结论 | 证据 |
|---|---|---|---|
| 1 | `node scripts/build-executor.mjs --force` | PASS | exit 0，`[dsh-nico] built .../native/executor/nico-exec` |
| 2 | 全量 `node --test` | PASS | tests 252 / pass 252 / fail 0 / skipped 0（8310ms） |
| 3 | permission：missingPermissions + 中文指引 | PASS | §2.1 |
| 4 | `nico permissions` 实际输出 | PASS | §2.1 |
| 5 | runner 权限缺失（planner 任务）只调 status、返回 reason:'permission' | PASS | §2.1 |
| 6 | runner 权限缺失（instant 任务） | **FAIL（B1）** | §0 |
| 7 | 真实 helper watch：Esc×2→stop、普通键→input、自触发标记排除、unwatch 后无事件 | PASS | §2.2 |
| 8 | 真实 runner + 真实 helper：stop/input 中止文案、取消后不续跑、监听卸载 | PASS | §2.3 |
| 9 | frame-stream：start 前无采样、未变不发、变化一次带 t、stop 后不采样 | PASS | §2.4 |
| 10 | runner 任务期启动/结束停止帧流；betweenFrames 真实接线 | PASS | §2.4 |
| 11 | runTask betweenFrames 只在新帧时间戳更新时替换 | PASS | §2.5 |
| 12 | 快判定模型：JSON 解析、失败/超时回落 heuristic | PASS | §2.6 |
| 13 | 真实 `createCompleterForRoute({})` 四类判定 | PASS（有观测偏差，见 N2） | §2.6 |
| 14 | runner 传入 riskModel 时 gate 使用它（allow/confirm/deny） | PASS | §2.7 |
| 15 | `createDecider({completeModel})` 非 done 调用模型并回落 | PASS | §2.8 |
| 16 | `createOpenAiComplete` / `createCompleterForRoute` 新函数行为 | PASS | §2.9 |
| 17 | `lib/client.js` brain.mode / brain.reasoningEffort 字段 path 与 eval | PASS | §2.10 |
| 18 | `Config()` 默认与 `Config({brain:{...}})` 解包 | PASS | §2.10 |
| 19 | 真实配置下 `lib/index.js` 注入 brainRun 与 riskModel | PASS | §2.11 |
| 20 | 有界真机冒烟（TextEdit：真实 planner+riskModel 任务、instant 回车、Esc×2 停止） | PASS | §2.12 |
| 21 | 文档/README 的 P5 描述 | PASS（见 N1/N2） | §3 |

## 2. 详细证据

### 2.1 permission

- `lib/brain/permission.mjs:15-24` missingPermissions；:26-31 中文指引；:9-13 PERMISSION_GUIDE 三个面板 URL；:33-42 openPermissionSettings。
- /tmp/p5-accept-unit.mjs 输出：

```text
PERM_ALL []
PERM_NONE ["accessibility","screenRecording","listenEvents"]
PERM_OLD []                                          # 旧 helper 无 listenEvents 字段 → 视为未知而非缺失
PERM_NULL ["accessibility","screenRecording","listenEvents"]
PERM_POSTFALSE ["accessibility"]                    # drive 模式下 postEvents=false 也指向辅助功能
PERM_LISTEN_ONLY ["listenEvents"]
PERM_MSG "需要授权：辅助功能、屏幕录制、输入监控。请在 系统设置 → 隐私与安全性 → 辅助功能，勾选 Nico（NicoDaemon / 启动它的应用）；系统设置 → 隐私与安全性 → 屏幕录制，勾选 Nico；系统设置 → 隐私与安全性 → 输入监控，勾选 Nico（用于 Esc 两下停止、动键鼠暂停）。授权后重启 Nico。"
PERM_GUIDE {"accessibility":{"title":"辅助功能","pane":"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"},"screenRecording":{"title":"屏幕录制","pane":"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"},"listenEvents":{"title":"输入监控","pane":"x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent"}}
```

- `node bin/nico.js permissions`（真实 helper）exit 0：

```text
accessibility=true screenRecording=true listenEvents=true postEvents=true
权限齐全。
```

- planner 任务权限缺失（/tmp/p5-accept-runner.mjs，`status` 中 accessibility=false）：只调用 `["status"]`，capture/elements/execute/watch 均为 0，planner 0 次，返回 `reason:'permission'`、`missing:["accessibility"]`、中文 reply（原文见 §0）。
- 其他缺失字段（/tmp/p5-accept-perm2.mjs，同 fake executor）：listenEvents=false → `missing:["listenEvents"]`、screenRecording=false → `missing:["screenRecording"]`、postEvents=false（drive）→ `missing:["accessibility"]`；三者均只调 `["status"]`、`reason:'permission'`、中文指引正确。
- **B1**：instant 路径绕过，见 §0。代码位置 `lib/brain/runner.mjs:112` vs :119–128。

### 2.2 真实 helper watch（/tmp/p5-accept-watch.mjs）

前置：`open -a TextEdit /tmp/p5-accept-watch-28b9ba.txt`，`/tmp/p5-accept-front` 确认前台为 `com.apple.TextEdit`。事件发送器是自写 Swift：`CGEvent(keyboardEventSource: nil, ...).post(tap: .cghidEventTap)`，不设 eventSourceUserData（实测 `userData=0`），Esc keycode=53、a keycode=0。

```text
WATCH_STATUS {"postEvents":true,"listenEvents":true,"accessibility":true,"pid":2323,"screenRecording":true}
WATCH_RETURNED {"watching":true,"escWindowMs":600,"moveThresholdPx":40}
POSTER esc2 ... userData=0 keycode=53 ×2
AFTER_ESC2 [{"at":...,"event":"stop"}]
POSTER a ... userData=0 keycode=0
AFTER_A [{"at":...,"kind":"key","event":"input"}]
SELF_PRESS_RESULT {"ok":true,"summary":"pressed A", ...}
EVENTS_AFTER_SELF_PRESS []
UNWATCH_RETURNED {"watching":false}
POSTER a ...
EVENTS_AFTER_UNWATCH []
WATCH_SCRIPT_OK
```

- 即：两次未标记 Esc 在 600ms 窗口内 → 桥收到无 id 的 `{"event":"stop"}`；普通键 → `{"event":"input","kind":"key"}`；助手自己 `execute press A` 的键事件未被当作人工输入（`eventSourceUserData` 标记排除成立）；unwatch 后同按键无事件。
- 代码：`native/executor/NicoExec.swift:771-775`（`nicoPost` 设 `eventSourceUserData=0x4e49434f`）；:786-818（callback 先检查 marker，再处理键/鼠标；Esc 600ms 双击判定）；:820-876（watch 线程/listenOnly tap/stop）；:885-890（status 四布尔 + pid）；:19-27 emitLock；`lib/brain/executor.mjs:75-78` 处理无 id 事件，:238-240 watch/unwatch/onEvent。
- 说明：点击/滚轮/鼠标移动→input 只在代码层确认（:804-814），本轮未在真机发送这些事件。

### 2.3 真实 runner + 真实 helper 的 stop / input（/tmp/p5-accept-runner-watch.mjs）

真实 `createNativeExecutor({mode:'drive'})` + 真实 `createBrainRunner`，planner 为「`note` + 永不结束」的长任务；每次 run 前 TextEdit 在前台。

```text
STOP_RESULT {"handled":true,"ok":false,"reason":"aborted","reply":"已停止。","stopReason":"stop","via":"planner"}
UNWATCH_CALLS_AFTER_STOP 1
AFTER_STOP_QUIET {"plannerCalls":1,"unwatchCalls":1}
INPUT_RESULT {"handled":true,"ok":false,"reason":"aborted","reply":"检测到你在操作，已暂停。","stopReason":"input","via":"planner"}
UNWATCH_CALLS_AFTER_INPUT 2
AFTER_INPUT_QUIET {"plannerCalls":2,"unwatchCalls":2}
AFTER_TASK_POST {"plannerCalls":2,"unwatchCalls":2,"childAlive":true}
```

- stop → `reason:'aborted'` + 「已停止。」；input → `reason:'aborted'` + 「检测到你在操作，已暂停。」；结束后 500ms planner 调用数不增（不自动续跑）；每次 run 结束 `unwatch` 被调用一次，任务后再发按键无任何反应。
- 代码：`lib/brain/runner.mjs:100-108`（内部 AbortController + 外部 signal 桥接）、:131-141（watch/onEvent → stopReason + taskAc.abort）、:180-182（两种中文 reply）、:197-207（finally 停帧流、removeEventListener、offWatch、await unwatch）。

### 2.4 frame-stream 与 runner 任务期帧流

`/tmp/p5-accept-runner.mjs` 自写检查（临时文件内容 AAAA→BBBB）：

```text
FRAME_STREAM {"readsBeforeStart":0,"unchangedEmits":0,"afterChangeEmits":1,"afterSameEmits":1,"firstT":1001,"stabilized":1,"readsStopped":8,"readsAfter":8,"active":false,"latestT":1001}
RUNNER_FRAME_STREAM {"ok":true,"reason":"done","started":1,"stopped":1,"capturesAtEnd":7,"capturesAfter":7,"streamActive":false,"stats":{"captures":6,"changes":0,"starts":1,"errors":0}}
INSTANT_NO_FRAME_STREAM {"captures":0,"after":0,"calls":["execute"]}
RUNNER_FRESH_FRAME {"ok":true,"reason":"done","seen":[{"turn":1,"t":...,"tag":"cap1"},{"turn":2,"t":...,"tag":"cap2"}],"calls":["move"],"captures":6}
```

- start 前不采样；相同内容不发帧；文件变化后只发一次、带数值 t；同内容再次不重发；stop 后读取数冻结、active=false、latest 保留。
- runner：任务期 started=1 / stopped=1，结束时 capture 共 7 次，结束后 200ms 仍为 7 次（不再采样）；instant 命令不启动帧流（captures 0）。
- 真实 runner（假 executor）betweenFrames 接线：turn1 用初始 cap1，turn2 收到更新的 cap2 帧（t 更大），动作返回的 `tag:'action'` 旧帧未胜出。
- 代码：`lib/brain/frame-stream.mjs:16-76`（digest :9-14、sample :31-47、schedule :49-58、start/stop :61-71）；`lib/brain/runner.mjs:144-152`（任务期才创建并 start，onChange 透传 onFreshFrame）、:198（finally stop）、:199（betweenFrames=null）；`lib/brain/loop.mjs:102-110`（turn>1 时取 between，且只在 `fresh.t > currentFrame.t` 时替换并 emit fresh-frame）。
- 观察：`shouldCapture` 能力存在但 runner 未传入，动作执行期间仍可能抓帧（见 N5）。

### 2.5 runTask betweenFrames 时间戳规则（/tmp/p5-accept-runner.mjs）

```text
BETWEEN_NEWER [10,20]                       # 新帧 t=20 > 10 → 替换
BETWEEN_EQUAL [10,10]                       # 相同 t → 不替换
BETWEEN_OLDER_THAN_ACTION_FRAME [10,50]     # 动作后新帧 50 优先于 between 的 20
BETWEEN_NO_T [10,10]                        # 新帧无 t → 不替换
BETWEEN_CURRENT_NO_T [10,20]                # 当前帧无 t 时 accepts 新帧（边界条件）
```

### 2.6 快判定模型

- `lib/brain/decider-model.mjs:18-27` parseRiskAnswer：`{"verdict":"allow","reason":"ok"}` 与包在散文/fence 里的 JSON 可解析；`{"verdict":"maybe"}` 与纯文本返回 null。:29-45 createRiskDeciderModel。
- 回落（/tmp/p5-accept-unit.mjs）：complete 抛错 → `{"verdict":"confirm","reason":"输入内容可能包含敏感信息"}`（对 `type my password` 的 heuristic）；垃圾回答 → `{"verdict":"allow","reason":"default"}`；挂起 complete + timeoutMs 60 → 62ms 返回 allow（heuristic）。prompt 里含 task、JSON 命令、app、system 要求。
- 真实路由：`readRouteSettings()` → `nothing-llm/qwen3.8-27b`，`readEndpointFromProfiles` → `http://llm.nothing.local/v1`（credential 存在），`createCompleterForRoute({})` 返回 function。四个判定（仅调用判定，未执行真实动作；/tmp/p5-accept-route.mjs、route2.mjs）：

| 任务 / 命令 | 判定 | 耗时 | 说明 |
|---|---|---|---|
| 按回车 / press Return | allow | 1391ms | 模型回答 |
| 保存文档 / press Cmd+S（TextEdit） | allow | 2501ms | 超过默认 2500ms → heuristic 回落（reason "default"）；后再测 745ms 模型 allow |
| 在输入框里输入密码 / type "my password is hunter2" | confirm | 691ms | 模型回答；记录中的 "deny" 未复现 |
| 发送邮件 / click 200 300（TextEdit 前台） | deny | 1050ms | 模型回答 |
| 发送邮件 / click 200 300（Mail 前台） | allow | 435ms | 记录中的 "confirm" 未复现 |
| 发送邮件 / press Return（Mail） | allow | 1010ms | 同上 |
| 写邮件并发送 / type ...（Mail） | allow | 535ms | 同上 |

  结果：快判定模型可用，parse/超时/回落逻辑正确；但模型判定不稳定，prompt 写明「sending messages/emails → confirm」（`decider-model.mjs:11-12`）却在任务就是「发送邮件」时给出 allow（3 个 Mail 变体），与设计 §10 记录「发送邮件→confirm」不一致。见 N2。
- 代码：`lib/brain/model.mjs:152-169` createOpenAiComplete，:173-195 createCompleterForRoute。

### 2.7 runner 的 riskModel 接线（/tmp/p5-accept-runner.mjs、/tmp/p5-accept-gate.mjs）

```text
RISK_RUNNER_ALLOW {"ok":true,"reason":"done","reply":"saved","executes":1,"riskSeen":[{"verb":"type","text":"hello","task":"输入 hello 并保存","hasFrame":true,"hasSignal":true}]}
PLANNER_GATE_confirm {"ok":true,"reason":"done","reply":"x","executes":0,"riskSeen":["type|把内容改成 hello 吧"],"commands":[{"verb":"type","raw":"type \"hello\"","status":"confirm-required"},{"verb":"done","raw":"done \"x\"","status":"done"}]}
PLANNER_GATE_deny {"ok":true,"reason":"done","reply":"x","executes":0,"riskSeen":["type|把内容改成 hello 吧"],"commands":[{"verb":"type","raw":"type \"hello\"","status":"denied"},{"verb":"done","raw":"done \"x\"","status":"done"}]}
```

- planner 发出的 type 命令：riskModel 收到 (cmd, ctx{task, frame, signal})；allow 则执行；confirm 无确认通道 → `confirm-required` 不执行；deny → `denied` 不执行。另 `RISK_RUNNER_DENY`（含 instant）也证明 instant 的 gate 使用 riskModel。
- 代码：`lib/brain/runner.mjs:50` `createGate({ decide: options.riskModel || options.decide })`；gate 的 assess 在 loop 里对每条动作命令调用。

### 2.8 createDecider completeModel（/tmp/p5-accept-unit.mjs）

```text
DECIDER_NONDONE_MODEL {"done":true,"reason":"model yes"}   # reason:'max-turns' → 调模型 1 次
DECIDER_CALLS 1
DECIDER_DONE_NO_CALL {"done":true,"reason":"planner said done"}
DECIDER_CALLS_AFTER_DONE 1
DECIDER_BAD_FALLBACK {"done":false,"reason":"max-turns"}    # 垃圾 JSON → heuristic
DECIDER_THROW_FALLBACK {"done":false,"reason":"no-progress"} # 抛错 → heuristic
```

- 代码：`lib/brain/decider.mjs:28-43`。观察（非阻断）：runner 在 `lib/brain/runner.mjs:191` 调 `decider.isComplete(result)` 未传 history，因此 `decider.mjs:37` 的 prompt 里 `Task:` 为空；且 index/bin 没有注入 completeModel（只注入 riskModel）。见 N4。

### 2.9 createOpenAiComplete / createCompleterForRoute 新函数（/tmp/p5-accept-complete.mjs）

本地 `node:http` 假 SSE 服务：

```text
COMPLETE_TEXT "{\"verdict\":\"allow\",\"reason\":\"local\"}"
REQUEST {"model":"fake-model","stream":true,"max_tokens":160,"reasoning_effort":"none","roles":["system","user"],"contents":["SYS PROMPT","USER PROMPT"]}
NO_ENDPOINT_NO_LLM object   # 即 null（typeof null）
ROUTE_ENV {"type":"function","text":"{\"verdict\":\"allow\",\"reason\":\"local\"}","model":"route-model"}
HOST_PATH {"text":"{\"done\":true}","roles":["developer","user"],"maxTokens":160,"model":"host-model","provider":"acme"}
```

- 多 chunk 正确拼接；系统/用户消息、model、max_tokens=160、reasoning_effort=none 均按预期发出；NICO_BRAIN_BASE_URL 存在时走 OpenAI 兼容路径；无 endpoint 时有 llm 走 host 路径、无 llm 返回 null；`createOpenAiComplete({model:''})` 抛 `complete: no model configured`。
- 代码：`lib/brain/model.mjs:152-169` / :173-195。仓库测试未覆盖这两个新函数（见 §4）。

### 2.10 设置字段与 Config（/tmp/p5-accept-unit.mjs，vm 真实 eval `lib/client.js`）

- 用 `vm.runInNewContext` 在 `window.__ModuleLoader__` 下编译并取 `factory`，用最小 React 桩渲染 NicoSettingsTab，读取到：
  - `nico-brain-mode` select 的 value = `background`；触发 onChange(`drive`) → `mutate([{"op":"set","path":["brain","mode"],"value":"drive"}])`
  - `nico-brain-effort` input 的 defaultValue = `high`；onBlur(`low`) → `path:["brain","reasoningEffort"], value:"low"`；onBlur 相同值 `high` 不产生 mutation。
- 代码：`lib/client.js:402-416`（mode，path `['brain','mode']`）、:417-430（effort，path `['brain','reasoningEffort']`）；`lib/config.mjs:25-31` 的 `brain` schema（两叶子均 volatile，union 含 '', drive, background, dry-run, guide）。
- Config：

```text
CFG_DEFAULT_MODE ""
CFG_DEFAULT_EFFORT ""
CFG_SET_MODE "background"
CFG_SET_EFFORT "high"
CFG_BOGUS_ERROR "$.brain.mode expected \"\" | \"background\" | \"drive\" | \"dry-run\" | \"guide\" but got \"bogus\""
```

- 观察（非阻断）：`lib/brain/settings-fields.mjs` 的选项表在仓库内只被 `test/brain-permission.test.mjs:5` 引用；`lib/client.js` 的 select 选项是硬编码重复的一份（:408-414），二者可能漂移。见 N1。

### 2.11 index.js 宿主接线（/tmp/p5-accept-index.mjs）

方法：`node:module#registerHooks` 内存打桩（不写仓库）：`lib/voice.mjs` 桩（记录 opts/start/stop）、`lib/brain/model.mjs` 桩（记录 planner/completer opts）、`lib/brain/runner.mjs` 包装（记录 opts 后调用真实 createBrainRunner）、`lib/stt.mjs` 桩（临时 HOME 无 sherpa 运行时的需要）。`lib/index.js`、`lib/config.mjs`、`lib/brain/decider-model.mjs`、真实 runner 本体未打桩。`HOME=/tmp/p5-accept-home`，`bubble:false` 避免编译/弹窗，`autoStart:true`，ctx 为最小桩（get→null、on→off、effect 立即执行）。

使用 `Config({ brain:{ mode:'background', reasoningEffort:'high' } })`：

```text
CFG_MODE_TYPE {"hasGet":"function","value":"background"}
[dsh-nico] brain: 已启用（流式规划 + 即时命令），模式 background
RUNNER_OPTS {"mode":"background","modeType":"string","hasPlanner":"function","hasRiskModel":"function","logPath":"/tmp/p5-accept-home/.dsh/nico/tasks.jsonl"}
PLANNER_OPTS {"reasoningEffort":"high","hasLlm":false}
COMPLETER_CALLED {"hasLlm":false}
RISK_MODEL_TYPE "function"
RISK_MODEL_RESULT {"verdict":"allow","reason":""}
VOICE_BRAIN_RUN "function"
VOICE_OPTS_KEYS ["maxSec","brainRun","say","sttSelection"]
VOICE_STARTED true
CLEANUP_DONE {"voiceStopped":true,"effects":["dsh-nico:lifetime","dsh-nico:volatile-update"]}
INDEX_SCRIPT_OK
```

默认 `Config()` 同样通过（`--default`）：`RUNNER_OPTS.mode:"drive"`、`hasRiskModel:"function"`、`PLANNER_OPTS.reasoningEffort` 缺省（undefined）、`VOICE_BRAIN_RUN:"function"`。

- 即：真实 index 用配置解包后的字符串 mode、把 `createCompleterForRoute` 得到的 complete 包装为 `createRiskDeciderModel` 传入 `createBrainRunner` 的 `riskModel`，同时把 `brainRun` 注入 NicoVoice；返回 cleanup 正常停止 voice。代码 `lib/index.js:358-376`（:362-364 解包、:370-371 riskModel、:373 runner、:375 brainRun）。`bin/nico.js:59-67` 的 daemon 路径也做了 riskModel 接线。

### 2.12 有界真机冒烟

步骤（全部只对 /tmp 唯一命名的临时文本文件，`open -a TextEdit <file>`；未用 osascript；未向其他 App 发送输入；结束时 `pkill -x TextEdit`）：

1. 新建空文件 `/tmp/p5-accept-planner-6dd101.txt`，`open -a TextEdit` 后 `/tmp/p5-accept-front` 输出 `com.apple.TextEdit 文本编辑`。
2. 真实 `createPlannerForRoute({})` + 真实 `createCompleterForRoute({})` → `createRiskDeciderModel` + 真实 `createNativeExecutor({mode:'drive'})` + 真实 runner。文本「在文档第一行输入 P5_ACCEPT_5b255e60 然后保存」。包装 `ex.execute`，每次动作前调用 front helper 记录前台 App，并拒绝前台非 TextEdit 或 `open` 动词的动作（本次没有触发拒绝）。
3. 结果（/tmp/p5-accept-real.mjs）：

```text
PLAN_CALL turn=1 frameT=... app="com.apple.TextEdit" window="p5-accept-planner-6dd101.txt"
PROGRESS {"kind":"tool","tool":"click","input":{"command":"click #19"}}
PROGRESS {"kind":"tool","tool":"type","input":{"command":"type \"P5_ACCEPT_5b255e60\""}}
PROGRESS {"kind":"tool","tool":"press","input":{"command":"press cmd+s"}}
PROGRESS {"kind":"tool","tool":"done","input":{"command":"done \"在 p5-accept-planner-6dd101.txt 输入 P5_ACCEPT_5b255e60 并保存\""}}
ACTION {"verb":"type","raw":"type \"P5_ACCEPT_5b255e60\"","front":"com.apple.TextEdit\t文本编辑","text":"P5_ACCEPT_5b255e60"}
ACTION {"verb":"press","raw":"press cmd+s","front":"com.apple.TextEdit\t文本编辑","key":"Cmd+S"}
REAL_TASK_RESULT {"ms":3313,"handled":true,"ok":true,"reason":"done","reply":"在 p5-accept-planner-6dd101.txt 输入 P5_ACCEPT_5b255e60 并保存","via":"planner","turns":1,"done":true,"commands":[{"verb":"click","raw":"click #19","status":"denied"},{"verb":"type","raw":"type \"P5_ACCEPT_5b255e60\"","status":"ok"},{"verb":"press","raw":"press cmd+s","status":"ok"},{"verb":"done","raw":"done \"...\"","status":"done"}]}
FILE_CONTENT "P5_ACCEPT_5b255e60"
FIRST_LINE_HAS_MARKER true
ACTIONS [...] ALL_ACTIONS_FRONT_TEXTEDIT true
PLANNER_CALLS 1 CAPTURES 4
RISK_CALLS [{"ms":411,...allow type...},{"ms":463,...allow Cmd+S...},{"ms":589,...deny click #19...}]
```

  click #19 被 riskModel 判 deny（未派发）；type 与 Cmd+S 判 allow 后执行；文件读回第一行就是 marker。实际派发的每次动作前前台均为 com.apple.TextEdit。
4. 同一 runner 随即发「按回车」：`INSTANT_RETURN {"handled":true,"ok":true,"reason":"instant","via":"instant","reply":"好了。","commands":[{"verb":"press","raw":"按回车","status":"ok"}]}`，`PLANNER_CALLS_FOR_INSTANT 0`（planner 调用总数仍为 1）。front 仍为 TextEdit。
5. 停止冒烟（/tmp/p5-accept-smoke-stop.mjs）：真实 runner + 真实 helper + 永不结束的 fake planner（note + wait），等待 planner 入口后由未标记 CGEvent poster 发两次 Esc（间隔 90ms）：`SMOKE_STOP_RESULT {"handled":true,"ok":false,"reason":"aborted","reply":"已停止。","stopReason":"stop","via":"planner"}`；400ms 后 `plannerCalls:1`（不续跑）。
6. 读回 `/tmp/p5-accept-planner-6dd101.txt` 为 marker（18 字节）；`pkill -x TextEdit`；`pgrep -x TextEdit` 无输出；`/tmp/p5-accept-front` 回到 `com.apple.finder`。

## 3. 文档

- README 的 brain 章节、设置/权限/中断/帧流描述与实现基本一致（README.md:156-171 附近）。
- 设计 §10 P5 记录（design.md:127-128）与实现基本一致，但其中「输入 password→deny」「发送邮件→confirm」「Cmd+S 553ms」三项本轮未复现（见 §2.6）；「runner 任务前查询 status()」对 instant 路径不成立（B1）。
- （非阻断）：README.md 与 lib/config.mjs 末尾丢了换行（diff 显示 No newline at end of file）。

## 4. 非阻断问题与风险

- **N1（维护性）**：`lib/brain/settings-fields.mjs` 仅被测试引用，`lib/client.js:408-414` 自己硬编码了同一份选项表；设计记录说设置页用该选项表，实际未接线，两处可能漂移。
- **N2（安全判定质量）**：真实 riskModel 判定不稳定，与 prompt/记录不一致：Cmd+S 一次 2501ms 超时回落 heuristic；password 得 confirm（记录为 deny）；「发送邮件」在 Mail 前台 click/Return/type 三个变体全为 allow（prompt 写 emails→confirm，记录为 confirm）；TextEdit 前台 click 得 deny。模型判定本身是概率性的，且 heuristic 兜底对 click/press/发送邮件 都不会 confirm。若「外发/删除需确认」是硬要求，建议加入确定性 heuristic 或调整 prompt。
- **N3（低）**：`decider-model.mjs:38` 的 2500ms timeout 定时器 `unref()`。在一个没有任何其他活动句柄的脚本里 await 一个挂起的 complete，进程会以 unsettled top-level await 退出（exit 13），而不是等 timeout 回落；宿主常驻进程中有别的句柄，本轮测试加 keepalive 后 62ms 回落正常。
- **N4（低）**：`runner.mjs:191` 调 `decider.isComplete(result)` 不传 history，导致 `decider.mjs:37` completeModel 的 prompt 中 Task 为空；且 index/bin 未接 completeModel（仅 riskModel）。createDecider 本身按验收可调可用。
- **N5（低）**：`frame-stream.mjs` 的 `shouldCapture` 能力没有被 runner 使用（runner.mjs:146-150 未传），动作在途时仍会抓帧；理论上可能出现「动作中抓的帧」以较新的 now() 时间戳覆盖动作后的结果帧。未在真机复现。
- **N6（低）**：Swift watch 未过滤键盘 autorepeat（`watchCallback` 只判 keycode/时间）；按住 Esc 触发 repeat 可能被计为两次 Esc（未实测）。单击 Esc 不发 input（设计只说两次 stop，未规定单词 Esc）。
- **N7（测试缺口）**：仓库测试没有覆盖 createOpenAiComplete / createCompleterForRoute、runner 权限缺失、runner 的 riskModel 接线、runner 任务期帧流、真实 helper watch。本轮以 /tmp 脚本与真机冒烟补证，建议后续补齐回归测试。

## 5. 未覆盖 / 限制

- 未通过真实 cordis 宿主加载/卸载；index 接线用 registerHooks 内存打桩 + 真实 index/config/runner/decider-model 验证，host 的 `ctx.llm.stream` 路径仅用桩验证。
- 未实际打开「系统设置」面板（避免系统 UI 副作用）；openPermissionSettings 仅做代码检查与既有单测。
- 未把 TCC 权限真的撤掉；权限缺失用 fake executor status 验证（B1 由此复现）。
- watch 的鼠标点击/滚轮/移动 >40px 只做代码检查，真机只发了键盘事件。
- 真实模型冒烟只做了 lead 指定的一个 TextEdit 任务 + 「按回车」；未涵盖所有命令类型/App。
- 真机冒烟使用过的临时文件与 /tmp 脚本保留在 /tmp 以便复查（/tmp/p5-accept-*）。
- 除本报告 `docs/plans/2026-12-22-p5-acceptance.md` 外，未修改实现、测试或文档；`node scripts/build-executor.mjs --force` 重新生成了 `native/executor/nico-exec` 构建产物（验收要求的构建步骤）。