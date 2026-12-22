# P5 独立验收报告（第二轮，2026-12-22）

- 验收者：全新无上下文子 Agent `p5-reaccept`（lead 委托；未参与实现，无实现过程上下文）
- 仓库：`/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`（当前工作区）
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §1–§8、§10 P5 记录；`docs/plans/2026-12-22-nico-freefall.md` P5 段；本轮 lead 的验收清单
- 环境：macOS 27.2.1 (26B131)，Node v25.5.0；真实 helper `status()`：accessibility / screenRecording / listenEvents / postEvents 均 true
- **总结论：PASS WITH ISSUES（无阻断项）。** 首轮唯一阻断 B1（权限检查在 runInstant 之后）已核实修复；本轮清单中的权限前置、安全地板、autorepeat、真实 watch/runner、帧流、快判定接线、设置/Config/index 与有界真机冒烟均通过。存在若干非阻断问题（见 §4），其中 N1 是 runner 的 `completeModel` 选项名实不符。

## 0. 阻断项

无。

首轮 B1 已修：`lib/brain/runner.mjs:112-124` 的 `status()` / `missingPermissions` 检查在 `:125` 的 `runInstant(...)` 之前，缺失时 `:121` 直接返回 `{handled:true, ok:false, reason:'permission', missing, via:'permission'}`，不会进入任何 capture/elements/execute/planner。本轮独立复现见 §2.1。

## 1. 逐项验收

| # | 检查项 | 结论 | 证据 |
|---|---|---|---|
| 1 | `node scripts/build-executor.mjs --force` | PASS | exit 0；输出 `[dsh-nico] built .../native/executor/nico-exec` |
| 2 | 全量 `node --test` | PASS | tests 257 / pass 257 / fail 0 / skipped 0（8319ms，exit 0） |
| 3 | 权限缺失时「按回车」「往下滚」「在文档输入…」均被前置拦截 | PASS | §2.1：4 种缺失场景 × 4 条文本全部 `handled:true, ok:false, reason:'permission'`；execute/capture/elements/watch/unwatch/planner 计数均为 0 |
| 4 | 权限齐全时 instant 正常执行 | PASS | §2.1：按回车 `via:'instant', ok:true`，execute=1；往下滚 capture=1、elements=1、execute=1 |
| 5 | 安全地板：任务=发送邮件，`click #N` 指向标题「发送」 | PASS | §2.2：用真实 `parseLine` 生成带 element 的 cmd，注入恒 allow 的 decide，结果 confirm |
| 6 | 安全地板：发送任务里的 `press Return`（含「按回车」instant） | PASS | §2.2：confirm |
| 7 | 安全地板：不相关按钮 | PASS | §2.2：标题「正文」btn → allow；文档任务中的 Return → allow |
| 8 | 注入 decide 抛错 / 返回非法 | PASS | §2.2：抛错 → deny（`gate error: boom`）；undefined / `{verdict:'maybe'}` → deny |
| 9 | `stricterGate` 不降级 | PASS | §2.2：confirm>allow、deny>confirm、allow<deny、null → deny 等 6 组全对 |
| 10 | runner 安全地板集成（riskModel 恒 allow） | PASS | §2.2：发送邮件 + `click #5` / `press Return` 均为 `confirm-required`、execute=0 |
| 11 | 真实 helper watch：未标记 Esc×2→stop、普通键→input | PASS | §2.3：`stop`；`input` + `kind:'key'` |
| 12 | 真实 helper watch：自身 press 的标记事件被排除 | PASS | §2.3：`execute press A` 成功（`pressed A`），之后 800ms 无事件 |
| 13 | 真实 helper unwatch 后无事件 | PASS | §2.3：unwatch 后发 a，600ms 无事件；watch 全过程总事件仅 stop、input 两条 |
| 14 | Esc autorepeat 不误触 stop | PASS | §2.3：带 `.keyboardEventAutorepeat=1` 的 3 个 Esc keyDown 无事件；随后两个正常 Esc 仍正常 stop |
| 15 | 真实 runner watch：未标记 Esc×2 → aborted「已停止。」 | PASS | §2.4：`{reason:'aborted', reply:'已停止。', stopReason:'stop'}`，无续跑，watch 已卸载（一次环境输入干扰见 §4 N3） |
| 16 | 真实 runner watch：普通键 → aborted「检测到你在操作，已暂停。」 | PASS | §2.4：`stopReason:'input'`，回复正确；之后无续跑、无残留事件 |
| 17 | frame-stream 行为 | PASS | §2.5：start 前 0 次采样；不变不发；变一次带数值 t；同内容不重发；stop 后冻结 |
| 18 | `runTask` betweenFrames 时间戳语义 | PASS | §2.5：t=10(初始)→10(同 t 不换)→30(换)→20(旧，不换)；seen [10,10,30,30]，fresh-frame 仅 turn3/t=30 |
| 19 | 真实 runner 任务期帧流启动/停止与 betweenFrames 接线 | PASS | §2.5：starts=1 stops=1；turn2 收到更新帧；0→3 次 capture（任务中）→结束后不变；instant 不增 capture |
| 20 | riskModel 接线与失败兜底 | PASS | §2.6：allow→执行 1 次；confirm→confirm-required；deny / 抛错→denied；model complete 抛错/垃圾/超时回落 heuristic（password→confirm，普通→allow） |
| 21 | `createDecider({completeModel})` 提示带任务 | PASS | §2.6：直接调用与通过 runner 注入 decider 时 prompt 均含 `Task: <任务文本>`；done 不调模型 |
| 22 | 附查：runner 的 `completeModel` 选项 | **FAIL（非阻断，N1）** | §2.6/§4 N1：runner 把它传给 `createDecider({complete:...})`，prompt 分支不可达 |
| 23 | 设置页 brain.mode / reasoningEffort 字段 path 与 mutate | PASS | §2.7：vm 真实执行 client.js，onChange → `[{op:'set',path:['brain','mode'],value:'drive'}]`；onBlur → reasoningEffort；同值不 mutate |
| 24 | `Config()` 默认可解包、`Config({brain})` 解包与校验 | PASS | §2.7：mode get() ''→background，effort ''→high，带 `.get()`；非法 mode 报 `$.brain.mode expected ...` |
| 25 | index.js 打桩宿主注入 brainRun / riskModel / mode | PASS | §2.7：configured 时 runner mode='background'（string）、planner effort='high'、riskModel=function、voice opts.brainRun=function；默认 mode='drive'；cleanup 停 voice |
| 26 | 有界真机冒烟：真实 planner+riskModel 在文档第一行输入并保存 | PASS | §2.8：真实 runner → type/focus/press cmd+s；文件读回第一行 `P5_R2_76c5f155`；每次动作前前台均为 TextEdit 且窗口为本文件 |
| 27 | 有界真机冒烟：「按回车」instant planner +0 | PASS | §2.8：`via:'instant', ok:true`，PLANNER_CALLS_FOR_INSTANT 0，动作前前台 TextEdit |
| 28 | 有界真机冒烟：真实 runner 长任务未标记 Esc×2 →「已停止。」 | PASS | §2.8：`reason:'aborted', reply:'已停止。', stopReason:'stop'`；随后 `pkill -x TextEdit`，无 TextEdit / 无 helper 残留 |

## 2. 详细证据

### 2.1 权限前置（B1 复验）

- 代码：`lib/brain/runner.mjs:112-124`（status + missingPermissions 在任何屏幕访问/即时命令之前）→ `:125` 才调用 `runInstant`；`:115` 的 `options.checkPermissions !== false` 默认开启；`:121` 返回 `reason:'permission'`。`runInstant` 仅在 `:73-78` 的 scroll 分支 capture/elements，`:88` execute。`lib/brain/permission.mjs:15-24` missingPermissions。新增回归测试 `test/brain-runner.test.mjs:187-212`（3 条文本、4 个计数全 0、status=3）与 `:214-228`（ready permissions instant 仍工作）。
- 独立脚本 `/tmp/p5r2-unit.mjs`（4 种缺失场景：accessibility=false、screenRecording=false、listenEvents=false、postEvents=false(drive)；每条场景 4 条文本 `按回车`、`往下滚`、`在文档里输入 hello`、`在文档输入 hello`）：

```text
PERM_MISSING_OK accessibility=false texts=4
PERM_MISSING_OK screenRecording=false texts=4
PERM_MISSING_OK listenEvents=false texts=4
PERM_MISSING_OK postEvents=false(drive) texts=4
PERM_READY_PRESS {"via":"instant","ok":true,"reason":"instant","calls":{"status":1,"capture":0,"elements":0,"execute":1,"watch":0,"unwatch":0}}
PERM_READY_SCROLL {"via":"instant","ok":true,"reason":"instant","calls":{"status":1,"capture":1,"elements":1,"execute":1,"watch":0,"unwatch":0}}
PERM_NO_STATUS_ADVISORY_OK
```

  每条缺失用例断言：`handled===true`、`ok===false`、`reason==='permission'`、reply 以「需要授权」开头、missing 非空；`capture/elements/execute/watch/unwatch/plannerCalls` 全 0、`status===1`。旧 helper 无 `status()` 时仍按 advisory 跳过并使 instant 工作。
- 未真的撤销 TCC；权限缺失由 fake executor 的 status 模拟（与首轮同）。`node bin/nico.js permissions` 本轮实测：`accessibility=true screenRecording=true listenEvents=true postEvents=true`、`权限齐全。`

### 2.2 安全地板（gate）

- 代码：`lib/brain/gate.mjs:5-9` SECRETS / COMMIT_TARGET / SEND_TASK；`:11-36` heuristicGate（click/press 的 element title/description/value/raw 命中 COMMIT_TARGET 且 task 命中 SEND_TASK → confirm；press Return 且 SEND_TASK → confirm；cmd+q 等 → confirm；type 敏感词 → confirm）；`:41-46` stricterGate（按 allow<confirm<deny 取更严格者，缺 verdict → deny）；`:48-68` createGate：local 先算、注入 decide 后取 stricter、抛错/未知 verdict → deny。
- `/tmp/p5r2-unit.mjs` 输出（用真实 `parseLine('click #5', {elements: Map{5:{title:'发送'}}})` 得到带 `element.title='发送'` 的 cmd）：

```text
FLOOR_SEND_CLICK {"verdict":"confirm","reason":"可能是发送/提交/付款类操作，需要确认"}
FLOOR_SEND_RETURN {"verdict":"confirm","reason":"发送/提交类任务里按回车，需要确认"}
FLOOR_SEND_RETURN_INSTANT {"cmd":{"verb":"press","key":"Return"},"verdict":{"verdict":"confirm","reason":"发送/提交类任务里按回车，需要确认"}}
FLOOR_UNRELATED_BUTTON {"verdict":"allow","reason":"default"}
FLOOR_DOC_RETURN {"verdict":"allow","reason":"default"}
FLOOR_ENGLISH_TASK_CLICK_SEND {"verdict":"allow","reason":"default"}
FLOOR_COORD_CLICK_SEND_TASK {"verdict":"allow","reason":"default"}
GATE_DECIDE_THROWS {"verdict":"deny","reason":"gate error: boom"}
GATE_INVALID_VERDICT {"verdict":"deny","reason":"gate returned an unknown verdict"}
STRICTER_GATE_OK [["confirm","allow","confirm"],["allow","deny","deny"],["deny","allow","deny"],["allow","confirm","confirm"],["deny","confirm","deny"],[null,"allow","deny"]]
RUNNER_FLOOR_SEND_CLICK {"ok":true,"reason":"done","commands":[{"verb":"click","raw":"click #5","status":"confirm-required"},{"verb":"done","raw":"done \"x\"","status":"done"}],"executes":0}
RUNNER_FLOOR_SEND_RETURN {"ok":true,"reason":"done","commands":[{"verb":"press","raw":"press Return","status":"confirm-required"},{"verb":"done","raw":"done \"x\"","status":"done"}],"executes":0}
RUNNER_RISK_THROW {"ok":true,"reason":"done","commands":[{"verb":"type","raw":"type \"hello\"","status":"denied"},{"verb":"done","raw":"done \"x\"","status":"done"}],"executes":0}
```

  另测了恒 allow 模型下 `type "my password..."` 仍为 confirm（本地层不被模型降级），以及 decide 返回 undefined/{'maybe'} → deny。仓库回归测试 `test/brain-safety-floor.test.mjs:5-32` 存在（3 项）。
- **覆盖边界（N2，非阻断）**：SEND_TASK 只含中文关键词，英文任务（如 `send this email`）下 click Send 元素仍 allow；坐标点击（无 element title、raw 为 `click 200 300`）在发送任务下也 allow；两者都依赖模型判定。见 §4 N2。

### 2.3 真实 helper watch / autorepeat

- 步骤：新建唯一文件 `/tmp/p5r2-watch-23d5ccbd.txt`，`open -a TextEdit <file>`，`/tmp/p5r2-front` 断言前台为 `com.apple.TextEdit` 且窗口 title 为该文件；`/tmp/p5r2-watch.mjs` 用真实 `createNativeExecutor({mode:'drive'})` + `watch({escWindowMs:600, moveThresholdPx:40})`。每次发键前都断言前台。
- 代码：`native/executor/NicoExec.swift:786-821` watchCallback（`:788` 先排除 `eventSourceUserData==nicoEventMarker`；`:795` `keyboardEventAutorepeat != 0` 直接 return；`:797-805` Esc 600ms 双击；`:807-817` 鼠标/滚轮 input；`:771-775` nicoPost 打 `0x4e49434f` 标记）；`:823-868` startWatch；`:870-879` stopWatch；`:888-893` status 四布尔；`lib/brain/executor.mjs:237-240` status/watch/unwatch/onEvent。

```text
WATCH_STATUS {"listenEvents":true,"accessibility":true,"screenRecording":true,"pid":6069,"postEvents":true}
WATCH_RETURNED {"watching":true,"escWindowMs":600,"moveThresholdPx":40}
POSTER escrep ... down autorepeat=1 keycode=53 userData=0  (×3)
AFTER_ESC_AUTOREPEAT []
AFTER_ESC2 [{"at":1797919455493,"event":"stop"}]
AFTER_A [{"at":1797919455848,"kind":"key","event":"input"}]
SELF_PRESS_RESULT {"ok":true,"summary":"pressed A", ...}
EVENTS_AFTER_SELF_PRESS []
UNWATCH_RETURNED {"watching":false}
EVENTS_AFTER_UNWATCH []
P5R2_WATCH_OK totalEvents=2 events=["stop","input:key"]
```

- autorepeat 模拟方式：自写 Swift poster（`/tmp/p5r2-poster.swift`）用 `CGEvent(keyboardEventSource:nil, virtualKey:53, keyDown:true)`，`setIntegerValueField(.keyboardEventAutorepeat, value:1)` 后 `.post(tap:.cghidEventTap)`；命令输出确认 `autorepeat=1`。3 个带 autorepeat 的 Esc 没有事件；随后两个正常 Esc 仍产生 stop（说明过滤未破坏正常双击）。
- 自身 `execute({verb:'press', key:'A'})` 返回 ok，summary `pressed A` 且在有 watch 的情况下 800ms 没有产生 input 事件。
- 注意：本轮 watch 前进程里 TextEdit 未运行；打开的是 /tmp 新文件。mouse click/scroll/移动>40px 的 input 分支本轮未主动发鼠标事件（只代码确认；桌面另有环境输入，见 N3）。

### 2.4 真实 runner 的 stop / input

- 代码：`lib/brain/runner.mjs:100-107` 内部 AbortController/外部 signal 桥接；`:131-139` 任务期 watch + onEvent 转 stopReason；`:180-182` 两种中文回复；`:197-207` finally 停帧流、removeEventListener、offWatch、await unwatch（1.5s 上限）。真实 executor + 真实 runner，planner 为 yield note 后永不结束的生成器。

```text
EVENTS_BEFORE_STOP []
POSTER esc1 ... (×2，间隔 120ms；每次前断言 TextEdit 前台)
STOP_RESULT {"handled":true,"ok":false,"reply":"已停止。","reason":"aborted","via":"planner","stopReason":"stop"}
EVENTS_AT_STOP [{"at":1797919459586,"event":"stop"}]  STOP_ELAPSED_MS 1018
AFTER_STOP_QUIET plannerCalls=1    EVENTS_AFTER_STOP []
INPUT_RESULT {"handled":true,"ok":false,"reply":"检测到你在操作，已暂停。","reason":"aborted","via":"planner","stopReason":"input"}
AFTER_INPUT_QUIET plannerCalls=2   EVENTS_AFTER_INPUT []
P5R2_RUNNER_WATCH_OK
```

- 结果：stop/input 文案与 stopReason 正确；中止后未自动续跑（plannerCalls 1→1、2→2）；每次结束再发 a 无事件（unwatch 生效）。
- **环境干扰记录（N3）**：第一次 stop 尝试（单个 poster 进程连发两次 Esc，`esc2`）拿到了 `stopReason:'input'`、回复「检测到你在操作，已暂停。」；同一文件、同一 runner 用两次独立 `esc1` 重跑得到上表的 stop 通过。随后自写原始 CGEventTap 探针在无本脚本发键的 5s 内看到 181–223 个 `.mouseMoved` 事件及 1 个 leftMouseDown；`esc2` 探针三次均收到 stop，但也夹有 `kind:'mouse'` 的 input 事件。这是桌面环境其他输入触发「人工输入→暂停」的结果（设计行为），不是 Esc 双击逻辑的确定性失败。

### 2.5 frame-stream / betweenFrames

- 代码：`lib/brain/frame-stream.mjs:16-76`（digest :9-14；start/stop :61-71；哈希门控 :39-45）；`lib/brain/loop.mjs:93-110`（turn>1 才 between，`fresh.t > currentFrame.t` 才换并发 fresh-frame）；`lib/brain/runner.mjs:144-152`（任务期才创建并 start，:146-150 未传 shouldCapture；:198 stop）。
- `/tmp/p5r2-unit.mjs` 输出：

```text
FRAME_STREAM_REAL {"reads":6,"changes":1,"t":5000,"readsStableAfterStop":true}
BETWEEN_FRAMES {"ok":true,"reason":"done","framesSeen":[10,10,30,30],"betweenCalls":[10,30,20],"fresh":[{"turn":3,"t":30}]}
RUNNER_FRAME_STREAM {"ok":true,"reason":"done","seenFrames":[1,1797919390037],"fresh":[1797919389985,1797919390037],"starts":1,"stops":1,"before":0,"during":3,"after":3,"streamActive":false}
RUNNER_INSTANT_NO_STREAM {"via":"instant","ok":true,"captureDelta":0,"starts":1,"stops":1}
```

  frame-stream 真文件测试：start 前 80ms reads=0、active=false；start 后读到；内容不变不 onChange；写新内容仅 onChange 一次且 t 为数值；同内容不重发；stop 后 reads 不再增长、active=false、latest 保留。runner 测试用自建 `createFrameStream` 包装成 `frameStreamInstance`（start/stop 计数），turn1 wait + 等待 120ms 让流采样，turn2 看到更新帧；结束后 150ms capture 次数不变，instant 不再触发 capture。
- 观察（既有 N5）：`frame-stream.shouldCapture` 存在但 runner 未使用，动作执行期间仍可采样。

### 2.6 riskModel / decider completeModel

- 代码：`lib/brain/runner.mjs:50` `createGate({decide: options.riskModel || options.decide})`、`:52` decider 构造（见 N1）、`:191` `decider.isComplete({...result, task:text})`；`lib/brain/decider-model.mjs:29-45` createRiskDeciderModel（timeout / fallback heuristic）；`lib/brain/decider.mjs:28-43` completeModel 分支（:37 prompt 带 result.task）。
- `/tmp/p5r2-unit.mjs` 与 `/tmp/p5r2-risk-extra.mjs`：

```text
RUNNER_RISK_ALLOW {"ok":true,"reason":"done","executes":1,"seenCtx":[{"cmd":{"verb":"type","text":"hello",...},"task":"在文档里输入 hello","hasFrame":true,"hasSignal":true}]}
RUNNER_RISK_CONFIRM {"ok":true,"reason":"done","commands":[... type status confirm-required ...],"executes":0}
RUNNER_RISK_DENY {"ok":true,"reason":"done","commands":[... type status denied ...],"executes":0}
RUNNER_RISK_THROW ... type status denied ... executes:0
RISK_COMPLETE_THROW_FALLBACK {"verdict":"confirm","reason":"输入内容可能包含敏感信息"}
RISK_TIMEOUT_FALLBACK {"r":{"verdict":"allow","reason":"default"},"ms":61}
DECIDER_DIRECT_TASK_PROMPT ... user="Task: 把文档保存好\nPlanner result reason: max-turns\nLast commands: []"
DECIDER_INJECTED_TASK_PROMPT {"done":true,...,"user":"Task: 任务 保存文档\nPlanner result reason: no-progress\nLast commands: [{\"verb\":\"wait\",\"status\":\"ok\"}]"}
DECIDER_DONE_SKIPS_MODEL_OK
```

- 结论：riskModel 的 allow/confirm/deny 接线、模型抛错 fail-closed deny、createRiskDeciderModel 对 complete 抛错/超时的 heuristic 回落均正确；runTask 的 gate 接受 task/frame/signal。createDecider({completeModel}) 在 `result.task` 或注入 decider 的 runner 路径下 prompt 的 Task 正确；done 时不调模型。
- **N1（非阻断，附查 FAIL）**：`createBrainRunner({completeModel})` 的选项被 `runner.mjs:52` 传成 `createDecider({ complete: options.completeModel, ... })`。实测 `RUNNER_COMPLETEMODEL_OPTION_SHAPE {"done":false,"reason":"no-progress","seen":1,"firstArgKeys":["task","startedAt","ok","reason","turns",...],"firstArgHasSystemUser":false,"secondArgType":"undefined"}` —— 调用约定是 `complete(result, history)`，返回的字符串不是 `{done}` 对象所以 `done:false`；`createCompleterForRoute` 风格函数（期望 `{system,user}`）若从 runner 的 `completeModel` 传入，prompt 分支不可达且系统/用户内容为 undefined。直接把 `createDecider({completeModel})` 作为 `options.decider` 注入则正常（上表）。是否算硬性验收取决于“runner 支持 decider completeModel”这一句；生产 index/bin 目前只注入 riskModel，故列为非阻断。

### 2.7 设置 / Config / index

- 设置：真实 eval `lib/client.js`（vm + 最小 React 桩，不加载浏览器）。`value.brain={mode:'background',reasoningEffort:'high'}`：渲染 `nico-brain-mode` select value=background（5 个选项为空/drive/background/dry-run/guide）、`nico-brain-effort` input defaultValue=high；onChange(drive)→mutation `[{op:'set',path:['brain','mode'],value:'drive'}]`；onBlur(low)→`[{op:'set',path:['brain','reasoningEffort'],value:'low'}]`；onBlur(high) 不产生 mutation（共 2 次）。代码 `lib/client.js:402-430`、`lib/brain/settings-fields.mjs:4-17`、`lib/config.mjs:28-31`。
- Config：`Config()` → brain.mode.get()=''、reasoningEffort.get()=''；`Config({brain:{mode:'background',reasoningEffort:'high'}})` → get() 分别为 background/high（typeof get === 'function'）；非法 mode 抛 `$.brain.mode expected "" | "background" | "drive" | "dry-run" | "guide" but got "bogus"`。`lib/index.js:362-364` 用 unwrap（:294）解包后传入 runner/planner。
- index 打桩（`node:module#registerHooks` 内存替换 `lib/voice.mjs`、`lib/brain/model.mjs`、`lib/brain/runner.mjs`（记录 opts 后调用真实 createBrainRunner）、`lib/stt.mjs`；真实 index/config/runner/decider-model；`HOME=/tmp/p5r2-home`；ctx 最小桩）：configured `Config({brain:{mode:'background',reasoningEffort:'high'}})`：

```text
RUNNER_OPTS {"mode":"background","modeType":"string","hasPlanner":"function","hasRiskModel":"function","logPath":"/tmp/p5r2-home/.dsh/nico/tasks.jsonl"}
PLANNER_OPTS {"reasoningEffort":"high","hasLlm":false}
COMPLETER_CALLED {"hasLlm":false}
RISK_MODEL_TYPE "function"  RISK_MODEL_RESULT {"verdict":"allow","reason":"stub"}
VOICE_BRAIN_RUN "function"  VOICE_OPTS_KEYS ["maxSec","brainRun","say","sttSelection"]
VOICE_STARTED true  CLEANUP_DONE {"voiceStopped":true,"effects":["dsh-nico:lifetime","dsh-nico:volatile-update"]}
P5R2_INDEX_OK configured
```

  `--default`：mode='drive'、hasRiskModel=function、brainRun=function、`reasoningEffort` undefined，`P5R2_INDEX_OK default`。即真实 index 把配置解包后的字符串 mode、`createCompleterForRoute` 的 complete → `createRiskDeciderModel` → `riskModel`、planner、`brainRun` 注入 NicoVoice。

### 2.8 有界真机冒烟

限制与步骤：只新建 `/tmp/p5r2-smoke-76c5f155.txt`（唯一随机名），`open -a TextEdit <file>`；所有动作前 `/tmp/p5r2-smoke.mjs` 用 `/tmp/p5r2-front`（Swift NSWorkspace，含窗口 title）断言前台 `com.apple.TextEdit` 且窗口本文件；未向其他 App 发输入；结束后 `pkill -x TextEdit` 并确认 `pgrep` 无 TextEdit、无 nico-exec。冒烟/真实桌面动作阶段未用 osascript；但环境探测阶段（打开 TextEdit 之前）曾执行过一次只读 `osascript -e 'tell application "System Events" to get name ...'` 查询前台 App，它没有派发任何输入事件；此后改用自写 Swift 前台助手。（如果按最严格字面要求，这算一次只读查询的约束偏差。）

1. 真实 `createPlannerForRoute({})`（route nothing-llm/qwen3.8-27b，endpoint http://llm.nothing.local/v1） + `createCompleterForRoute({})` → `createRiskDeciderModel` → runner `riskModel`；真实 `createNativeExecutor({mode:'drive'})`；executor.execute 包一层：每次动作前断言前台 TextEdit + 本文件，白名单 verb（click/double/rightclick/focus/type/press/scroll/wait/say/done/note/task），其它 verb 直接拒绝。任务「在文档第一行输入 P5_R2_76c5f155 然后保存」。

```text
FRONT before any model call "com.apple.TextEdit\t文本编辑\tp5r2-smoke-76c5f155.txt"
PLAN_CALL {"turn":1,"frameT":1797919700708,"app":"com.apple.TextEdit","window":"p5r2-smoke-76c5f155.txt","elements":24}
RISK click #2 allow 720ms / type "P5_R2_76c5f155" allow 620ms / press cmd+s allow 735ms / focus #19 allow 1611ms
ACTION click #2 → ACTION focus #19 → ACTION type → ACTION press cmd+s（每次前 FRONT 均为 TextEdit + 本文件）
REAL_TASK_RESULT {"ms":6539,"handled":true,"ok":true,"reason":"done","reply":"输入P5_R2_76c5f155并保存","via":"planner","turns":1,"done":true,"commands":[{"verb":"click","raw":"click #2","status":"error"},{"verb":"focus","raw":"focus #19","status":"ok"},{"verb":"type","raw":"type \"P5_R2_76c5f155\"","status":"ok"},{"verb":"press","raw":"press cmd+s","status":"ok"},{"verb":"done","raw":"done \"输入P5_R2_76c5f155并保存\"","status":"done"}]}
FILE_CONTENT "P5_R2_76c5f155"  FIRST_LINE_HAS_MARKER true  ACTIONS_ALL_FRONT_TEXTEDIT true
PLANNER_CALLS_AFTER_TASK 1 RISK_CALLS 4
```

2. 同一 runner 随即 `run('按回车')`：

```text
RISK press allow reason=default 2501ms   # 2500ms 超时回落启发式 allow
INSTANT_RETURN {"handled":true,"ok":true,"reason":"instant","via":"instant","reply":"好了。","commands":[{"verb":"press","raw":"按回车","status":"ok"}]}
PLANNER_CALLS_FOR_INSTANT 0
```

3. 同一 TextEdit 上 runner 长任务（yield note 后永不结束的 planner），两次独立 `esc1`（每次前断言前台 TextEdit）：

```text
LONG_STOP_RESULT {"handled":true,"ok":false,"reply":"已停止。","reason":"aborted","via":"planner","stopReason":"stop"}
LONG_PLAN_CALLS 1  PLANNER_CALLS_TOTAL 1  RISK_CALLS_TOTAL 5
P5R2_SMOKE_OK  NO_TEXTEDIT  SMOKE_EXIT=0  SMOKE_FILE_FINAL=/tmp/p5r2-smoke-76c5f155.txt
SMOKE_FILE_ON_DISK P5_R2_76c5f155$
```

4. 另一次较早的 smoke（`/tmp/p5r2-smoke-ea31f436.txt`，marker P5_R2_ea31f436）同样 `REAL_TASK_RESULT ... ok:true reason:done`、`FIRST_LINE_HAS_MARKER true`、instant via instant、long stop `stopReason:'stop'`、`P5R2_SMOKE_OK`；那次验收脚本自身的 120s 定时器未清理使 node 未退出、外层 bash 在 pkill 前超时，我随后手动 `pkill -x TextEdit` 并确认文件为 `P5_R2_ea31f436`、无进程残留。上面第 1–3 条是修正脚本后的干净重跑。
5. 两次 smoke 的 `click #N`（#10/#2）executor 都返回 error（status error），随后 `focus #19` 或直接 type 成功，最终文件 marker 正确。这是 executor 的既有行为观察（本轮未改 executor 的点击逻辑），非本轮验收失败；记录见 N5。

## 3. 文档核对

- 设计 §10 / 计划 P5 记录声称的「权限 status 前移」「安全地板 stricterGate」「autorepeat 过滤」「decider 提示带任务」「257 项测试」与代码/实测一致（decider 提示带任务仅对 `createDecider`/注入 decider 成立，见 N1）。
- `README` 与 `docs` 没有在本轮再逐句复核（上一轮已做过）；本轮只按要求写本报告，不改其它文件。

## 4. 非阻断问题与风险

- **N1（功能/接线，非阻断）** `createBrainRunner({completeModel})` 被 `lib/brain/runner.mjs:52` 放进 `createDecider({complete: ...})`，而不是 `createDecider({completeModel: ...})`。该选项因此被当作 `(result, history) => {done}` 的直接判定函数，不是模型 prompt 函数；`decider.mjs:30-43` 的 prompt 分支从 runner 的该选项不可达，`createCompleterForRoute()` 返回的 complete 若这样传会收到 `{system:undefined,user:undefined}` 的 prompt。生产 index/bin 未注入 completeModel（只注入 riskModel），所以不阻断当前线上路径；如要兑现计划中「runner 支持 decider completeModel」，应把选项改传 `completeModel` 并补一条 runner 级测试。
- **N2（安全地板覆盖边界）** `SEND_TASK`（gate.mjs:9）只含中文关键词，实测英文任务 `send this email` + `click Send` 返回 allow；坐标点击（`click 200 300`，无 element title）在「发送邮件」任务下也 allow。安全地板只在「任务命中发送类词 + 动作文本命中提交类词」的交叉处生效，不能替代模型判定；真实模型的 send 误判（首轮 N2）只在这个窄范围被兜住。
- **N3（环境输入会让任务暂停）** watch 把任何未标记键鼠/滚轮/移动>40px 当作 input。验收桌面有其他输入活动（原始 tap 5s 内 181–223 次 mouseMoved + 偶尔 leftMouseDown），导致第一次 runner stop 尝试得到 `input` 暂停而非 stop；重跑/探针得到 stop。产品按设计如此，但任何背景输入（包括其他自动化）都会打断任务；本轮 stop 结论基于重跑的成功结果，并保留了这次环境干扰记录。
- **N4（真机快判定超时）** 烟测的 instant「按回车」riskModel 一次耗时 2501ms，超过默认 timeoutMs=2500，回落 heuristic 的 `allow, reason:'default'`（仍通过）；说明默认超时边界与首轮一样偶发触发。
- **N5（烟测 click #N 报 error）** 两次 smoke 中 planner 的 `click #N`（#10、#2）executor 都返回 error；之后 `focus #19`/type/cmd+s 成功，文件 marker 正确。属既有 P2 执行层行为（本轮未触及点击实现），记为观察。
- **N6（测试覆盖）** autorepeat 过滤、decider completeModel prompt 任务文本、runner `completeModel` 选项、真机 watch 未纳入仓库 `node --test`（本轮用 /tmp 脚本 + 真机补证）。新增仓库测试是 `test/brain-safety-floor.test.mjs`（3 项）和 `test/brain-runner.test.mjs:187-228`（权限 2 项）。
- **N7（既有维护性）** `lib/client.js:408-414` 的 mode 选项是硬编码一份，没有引用 `lib/brain/settings-fields.mjs` 的 `BRAIN_MODE_OPTIONS`（上一轮 N1 延续）；`frame-stream.shouldCapture` 仍未被 runner 使用（上一轮 N5 延续）。

## 5. 未覆盖 / 限制

- 没有真的撤销 TCC 权限；权限缺失用 fake executor `status()` 验证（真 helper `status()` 全 true）。没有真的打开「系统设置」权限面板（`openPermissionSettings` 只做代码与既有测试检查）。
- 没有由本轮主动向 TextEdit 发鼠标点击/滚轮/移动事件来验证 watch 的 mouse 分支（只读代码；环境自身有鼠标 input 事件）。
- 宿主真实 cordis 加载/卸载未做；index 接线用 registerHooks 内存打桩 + 真实 index/config/runner/decider-model 验证（model/voice/stt 为桩）。
- 真机冒烟只覆盖 TextEdit 临时文件、一个输入并保存任务、「按回车」与一次长任务 Esc×2；模型判定有随机性（本轮看到的 verdict 与耗时只代表当次）。
- 约束偏差与清单：除本报告外未修改实现/测试/文档；按任务要求跑 `node scripts/build-executor.mjs --force` 会重写构建产物 `native/executor/nico-exec`。全部 /tmp 脚本与日志保留在 `/tmp/p5r2-*.mjs`、`/tmp/p5r2-*.out`、`/tmp/p5r2-*.swift`、`/tmp/p5r2-*`（包括 smoke 临时文件与 watch 临时文件）。环境探测阶段曾有一次只读 osascript 前台查询（见 §2.8），之后未再使用。
