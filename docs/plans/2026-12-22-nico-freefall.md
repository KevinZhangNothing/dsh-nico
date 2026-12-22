# Nico Freefall 风格流式 brain 实现计划

> 设计依据：`docs/plans/2026-12-22-nico-freefall-design.md`（用户已同意）。

**目标：** 在保留右⌘按住说话触发的前提下，把 Nico 的松键后执行流程改为流式逐行命令 + 本地即时命令 + 并行安全门 + 串行执行 + 新帧回流。

**架构：** 纯 Node 的 `lib/brain/` 核心（语法、增量解析、即时命令、安全门、循环、模型流适配、提示词）用假模型/假执行器离线测试；P2 再接入 Swift 原生执行 helper；P3 接入 `lib/voice.mjs` 并替换每句 spawn 的 DSH 路径；DSH 会话保留为长尾逃生舱。

**验收：** 每个阶段结束由全新无上下文 `subagent` 独立验收（见设计文档 §8）；验收报告落盘 `docs/plans/<date>-<phase>-acceptance.md`。

---

## P0 技术验证（已完成项标记）

1. [x] 视觉：用红色 64×64 PNG 直连 `nothing-llm/deepseek-v4.1-flash-fireworks` 的 `/chat/completions`，模型答 "Red"。
   - 观察：模型先输出 reasoning_content，2.8 s 才见首 token；规划器需要降低 reasoning effort 或换更快的视觉模型。
2. [x] DSH 流式 API：本机 `@deepseek-ai/dsh-llm` README 确认 `ctx.llm.stream({provider, model, messages})` 产出 token 级分片，以 `finish` 结束。
3. [x] headless 补丁缺口：`lib/dsh.mjs` 的 `renderPatch()` 生成模型条目只有 id/name；desktop 配置里同模型有 `input: [text, image]`。接入时补 `input`。
4. [ ]（P2 前置）确认 Swift helper 的 TCC 归属与 ScreenCaptureKit / AX 冒烟。

## P1 流式 brain 核心（已实现，待独立验收）

实现记录（2026-12-22）：`lib/brain/grammar.mjs`、`line-parser.mjs`、`instant.mjs`、`gate.mjs`、`loop.mjs`、`openai-stream.mjs`、`prompt.mjs` 已写入。第一轮独立验收 FAIL（见 `2026-12-22-p1-acceptance.md`），已修复：abort 通过 `withAbort` race 门控/确认/执行并传入 `ctx.signal`；元素禁用校验对所有元素动词生效；补「再滚一点」即时命令；SSE 改为完整事件帧解析（多行 data、CR-only、event:error 非 JSON、截断 JSON 报错）；纯元命令回复返回 `no-progress`；`copy` 补右下越界。新增回归测试 `test/brain-fixes.test.mjs`、`test/brain-sse-edge.test.mjs`；全量 `node --test` 200 项通过。尚未接入 `lib/voice.mjs`（P3）。

### 任务 1：命令行语法 `lib/brain/grammar.mjs`

- 导出 `parseLine(line, { width, height, elements })` → `{ kind:'command', verb, ...args, raw }` / `{ kind:'rejected', raw, reason }` / `null`。
- 支持动词：move、double、click、rightclick、drag、scroll、type、press、hold、release、wait、say、done、open、focus、inspect、point、note、task、copy。
- 去除列表符号/编号/反引号/代码围栏，接受 `click(10, 20)`；智能引号归一。
- 坐标必须在 `width x height` 内；`click` 支持 `left|right|middle` 与 `x1..x3`；`double` = click x2（至少返回 verb double）。
- 字符串类：`type`、`say`、`done`、`open`、`note`、`task`；无引号的小写 `type hello` 也接受；未闭合引号 → rejected。
- 元素类：`press #N`、`click #N`、`type #N "text"`、`focus #N`、`point #N ["label"]`；无元素表 → rejected；元素不存在或 enabled===false → rejected。元素表接受 Map 或对象。
- 未知动词返回 null（散文忽略）；已知动词但参数错 → rejected。
- 测试：`test/brain-grammar.test.mjs` 逐命令成功用例 + 越界 + 坏参数 + 元素/无元素表 + 散文。

### 任务 2：增量解析 `lib/brain/line-parser.mjs`

- `class LineParser`，构造参数同 parseLine 的选项；`feed(chunk)` 返回结果数组，`flush()` 处理流结束时未换行的尾行。
- 分片可任意切在行中、引号中；`\r\n` 兼容。
- 收到 `done` 命令后，本回复后续行返回 `{kind:'ignored', raw, reason:'after-done'}`。
- 收到 `rejected` 后，本回复后续行返回 `{kind:'ignored', raw, reason:'after-rejected'}`。
- 测试：`test/brain-line-parser.test.mjs`（分片重组等价、跨分片引号、done 后续忽略、rejected 后续忽略、flush 尾行）。

### 任务 3：即时命令 `lib/brain/instant.mjs`

- `matchInstant(text, { last } = {})` → `{ action: { verb, ... }, raw }` 或 null；整句锚定，可剥句尾标点。
- 中文/英文：上/下/左/右滚、滚到顶/底、再滚一点、again/再来（用 last）、回车/escape/tab/delete/空格等按键、`press cmd+t`、打开 <app>/open <app>、`输入 <text>`/`type <text>`。
- 测试：`test/brain-instant.test.mjs`：每类命中 + 不误伤（「滚到底然后截图」→ null）。

### 任务 4：安全门 `lib/brain/gate.mjs`

- `createGate({ decide })`：`decide(cmd, ctx)` 可注入；默认本地启发式 `heuristicGate`。
- 返回 `{ verdict: 'allow'|'confirm'|'deny', reason }`。
- 默认：`say`/`done`/`note`/`task`/`wait`/`move`/`scroll`/`inspect`/`point` → allow；`type` 文本含密码/验证码/付款/转账等或 `press` 涉及 cmd+q 之类退出类 → confirm；其他 allow。
- 测试：`test/brain-gate.test.mjs`。

### 任务 5：流式规划循环 `lib/brain/loop.mjs`

- 导出 `runTask(options)`；选项：`task`、`plan`、`execute`、`gate`、`frame`、`elements`、`maxTurns=12`、`signal`、`onEvent`、`logPath`、`now`、`clock`。
- 循环：每轮 `for await (chunk of plan({task, frame, elements, history, turn, signal}))`；增量 feed；对每个命令：入队、立即开始 gate 评估；串行 dispatcher 等 gate 结果后 execute；`done` 结束接受新行。
- 处理 rejected → 记入 history 反馈，跳过本回复剩余行；ignored 不处理。
- 执行结果 `{ok, summary, frame, elements}`：更新 frame/elements/history；失败也进 history 供下一轮修正。
- 流结束：`done` 已入队 → 停；无命令也无 done → 返回 `{ok:false, reason:'no-progress'}`；否则进行下一轮直到 maxTurns。
- 取消：signal abort → 停止读流，等待/中止当前执行（把 signal 传给 execute），返回 `{ok:false, reason:'aborted'}`。
- 六时钟：每条命令记录 observed/lineStart/lineDone/queued/gateStart/gateDone/dispatch/settled（相对任务起点）；任务结束若提供 logPath 追加一行 JSON。
- 返回 `{ ok, reason, summary, turns, spoken:[...], notes:[...], commands:[...], log }`。
- 测试 `test/brain-loop.test.mjs`：
  - 流未结束首行已执行（用 gate 控制流）：fake plan 在产出第一行后 await `firstExecuted` 再产出第二行；验证首行执行发生在流结束前。
  - 两条命令严格串行（执行器记录执行区间不重叠）。
  - `done` 后剩余行不执行。
  - rejected 后剩余行跳过；下一轮仍可继续并完成。
  - gate deny/confirm → 不执行；confirm 无确认 → 跳过并记录。
  - 多轮：第一轮流无 done，执行返回新 frame；第二轮 plan 收到新 frame；第二轮 done 结束。
  - abort 中途停止；maxTurns 到上限返回 max-turns；不产出命令返回 no-progress。
  - 日志字段与时间顺序（lineDone ≤ dispatch ≤ settled）。

### 任务 6：模型流与提示词

- `lib/brain/openai-stream.mjs`：`streamChatCompletion({ baseUrl, apiKey, model, messages, maxTokens, reasoningEffort, signal, fetchImpl })` 异步生成器；解析 SSE `data:` 行，产出 `delta.content`；`[DONE]` 结束；非 2xx 抛带状态的错误。用本机 `node:http` 假 SSE 服务测 `test/brain-openai-stream.test.mjs`。
- `lib/brain/prompt.mjs`：`PLANNER_SYSTEM_PROMPT`（语法表 + 坐标约定 + done 规则 + 简短）、`buildPlannerMessages({ task, frame, history })`（历史拼为文本；frame 若提供 `{jpeg, width, height, t}` 带图消息由适配器转成 OpenAI image_url，P1 先生成文本摘要 + 图片块占位描述，具体多模态映射留给 P3）。测试 `test/brain-prompt.test.mjs`：提示词包含全部动词与 `done`。

### 任务 7：回归与验收

- 运行 `node --test`（现有 143 项 + 新增 brain 测试）。
- 写 `docs/plans/2026-12-22-p1-acceptance.md` 时**只由独立子 agent** 来写：用 `subagent` 新建无上下文验收者，交给它设计文档 §4/§7、实现计划、仓库路径和 `node --test` 命令；要求它自己读代码、设计额外检查（例如构造分片边界与并发时序漏洞）、给出逐项 PASS/FAIL 与证据。
- 有 FAIL → 修复 → 换新的无上下文子 agent 复验。

## P2 原生执行 helper（已实现，待独立验收）

实现记录（2026-12-22）：`native/executor/NicoExec.swift` + `scripts/build-executor.mjs` + `lib/brain/executor.mjs`；测试 `test/brain-executor.test.mjs`（11 项，含假 helper 进程与真实 helper expectedApp 守卫）、`test/brain-executor-integration.test.mjs`（runTask 端到端）、`scripts/fake-executor.mjs`（测试夹具）。第一轮独立验收 FAIL 后已修：dispatch 读 params.expectedApp 并传给 executeCommand；type 用 AX value 前后比对 + 剪贴板 Cmd+V 回退（TextEdit 实测首句即通过）+ 未写入返回 ok:false；第二轮独立验收 FAIL（capture 并发挂起、桥无请求超时、spawn EACCES 后 child 未清空）。已修：Swift 捕获跨进程 flock + syncAwait 12s 超时，桥每请求 timeoutMs=30s（EXECUTOR_TIMEOUT），child 'error' 清空引用；新增超时与 EACCES 恢复测试。第三轮独立验收 FAIL（并发 capture 仍死锁、超时后桥保留死 child）。根因是 ScreenCaptureKit 并发不稳；改为调用 `/usr/sbin/screencapture` CLI 抓主屏 + ImageIO 降采样 JPEG，桥超时时 SIGKILL helper 并重置 child/队列，旧 child 的 exit/error 被忽略。全量 `node --test` 215 项通过；两个 helper 并发 capture 3 轮全部成功；TextEdit 有界冒烟通过。协议改为 stdin/stdout 逐行 JSON（不是 Unix socket）；连续变化帧推流未实现，改为动作后按需截帧。

- 新建 `native/executor/` Swift 包：`capture`（ScreenCaptureKit 按需帧）、`ax`（元素表/按压/设置值/聚焦）、`input`（CGEvent 点击/键盘/滚动）、`settle`（AX 观察 + 超时）、`modes`（background/drive/dry-run/guide）、`stdin/stdout JSON 行协议`。
- 执行器实现与 `lib/brain/loop.mjs` 的 `execute` 同形接口：`executor.mjs` 作为 Node 桥。
- 验收：真机五个动作链路（TextEdit 临时文件：打开 → focus #N → type → Cmd+S → 读回 → scroll → click #N → Cmd+W）；前台 App 改变时命令被拒；任务外 helper 不被 spawn。

## P3 接入语音与模型（已实现，待独立验收）

实现记录（2026-12-22）：
- `lib/brain/model.mjs`：`readRouteSettings/readCredential/readEndpointFromProfiles`（文件解析），`createOpenAiPlanner`（vision data URL，reasoning_effort 默认 none），`createHostPlanner`（ctx.llm.stream 的 text-delta，纯文本），`createPlannerForRoute`。
- `lib/brain/runner.mjs`：`createBrainRunner`，`instantToCommand`；instant 零模型；非 instant 走 runTask + native executor；无 planner/模型失败（无已成功动作）→ handled:false 回退 DSH。默认 `drive` 模式（`NICO_BRAIN_MODE` 可改）。
- `lib/voice.mjs`：`brainRun` 注入、`NICO_BRAIN=0` 关闭、`cancelTurn()` abort brain；brain 未处理走旧 `_runCommand`。
- `lib/index.js`：构造 planner（host llm 或解析端点）与 runner，注入 NicoVoice；`bin/nico.js` daemon 同样。
- `lib/dsh.mjs` renderPatch 模型条目加 `input: [text, image]`。
- 测试：`brain-model.test.mjs`（5）、`brain-runner.test.mjs`（7）、`brain-voice-route.test.mjs`（5）、`brain-runner-http.test.mjs`（2，真实 node:http SSE 计数证明 instant 0 HTTP 请求、planner 请求带 image_url）。
- 宿主真机有界自测（TextEdit 临时文本文件，真实 `qwen3.8-27b`）：instant「按回车」planner 0 次调用；「在文档的第一行输入 P3_PLANNER_OK 然后保存」→ type #11 → press cmd+s → done，文件包含 P3_PLANNER_OK（vision 输入来自截图 data URL）。
- 未做：Esc 两次停止、键鼠动暂停的 OS 级接线；连续变化帧推流（现在动作后按需抓帧）。
- 验收：全新无上下文 subagent。

## P5 收尾（第二轮独立验收 PASS WITH ISSUES，无阻断）

第二轮 p5-reaccept：PASS WITH ISSUES。另修正 completeModel 传参名与英文发送任务安全地板；全量 259 项通过。

第一轮 p5-accept FAIL：权限检查位于 runInstant 之后，缺失权限时即时命令仍会执行。已把 status 检查前移到任何命令之前并补回归测试；同时加入本地安全地板（stricterGate，发送/提交/付款类目标与发送任务里的 Return 必 confirm）、Esc autorepeat 过滤、decider 模型提示带任务文本。测试 257 项通过。


- `lib/brain/permission.mjs` + `nico permissions` + runner 任务前权限检查；helper `status` 增 `listenEvents`。
- Swift `watch`/`unwatch`（listen-only tap，Esc×2 stop，人工输入 input，自身合成事件带 userData 标记排除）；桥 `watch/unwatch/onEvent`；runner 每任务内部 AbortController 与 finally 清理；真机实测 stop 约 1s、input 约 0.9s。
- `lib/brain/frame-stream.mjs`（任务期哈希门控帧采样）；`loop.mjs` 增 `betweenFrames` 轮间取新帧；runner 任务期启动/停止。
- `lib/brain/decider-model.mjs`（快判定风险模型 + 启发式兜底 + 超时）；model.mjs 增 `createOpenAiComplete` / `createCompleterForRoute`；runner 支持 `riskModel`、decider `completeModel`；index.js/daemon 用同一路由创建 riskModel。
- 设置页 brain.mode / reasoningEffort 字段（lib/client.js）+ `lib/brain/settings-fields.mjs`。
- 测试：brain-permission/brain-frame-stream/brain-decider-model + loop 轮间新帧共 12 项新增；全量 252 项通过。

## P4 判定器、逃生舱、replay/bench、设置（已实现，待独立验收）

实现记录（2026-12-22）：
- `lib/brain/decider.mjs`：`addressedHeuristic`、`completeHeuristic`、`createDecider({addressed, complete})`；runner 调用 `isComplete` 返回 `done`。
- `lib/brain/runner.mjs`：`isLongTailRequest`（终端/命令行/shell/git/npm/pip/运行脚本/写文件/查看日志/改代码/跑测试）→ `handled:false` 交给 voice 的旧 DSH `_runCommand`；`anyActed` 修复 P3 N1。
- `lib/brain/replay.mjs` + `bin/nico.js` 的 `replay [序号|任务文本]`、`bench`；读 `~/.dsh/nico/tasks.jsonl`（`NICO_TASKS_LOG` 可覆盖）。
- `lib/config.mjs` 增 volatile `brain.mode`、`brain.reasoningEffort`；index.js 把 `config.brain.mode` 传给 runner 并 return cleanup 中 `brainRunner.close()`。
- README 增「流式电脑操作 brain」章节。
- 未做：设置 GUI 字段（仅 config 叶子可被读写）、结构化快判定模型的接线、独立离线假 App 基准（现用已有任务日志做 bench）。
- 验收：全新无上下文 subagent `p4-accept` 第一轮 FAIL（B1 brainRunner 作用域；B2 volatile live reference 未解包）。已修：brainRunner 提到 apply 作用域并在 cleanup/effect 中 close；brain.mode 与 reasoningEffort 解包后传入 planner；runner 也防御性解包；bench 容错。回归测试 6 项（test/brain-p4.test.mjs）。待全新无上下文 subagent 复验。