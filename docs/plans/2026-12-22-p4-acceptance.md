# P4 独立验收报告（2026-12-22）

- 验收者：全新无上下文子 Agent `p4-accept`（独立于实现者，未参与实现；非 fork）
- 仓库：`/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`
- 验收对象：`lib/brain/decider.mjs`、`lib/brain/replay.mjs`、`lib/brain/runner.mjs`、`bin/nico.js`（replay/bench）、`lib/config.mjs`、`lib/index.js`、README brain 章节、`test/brain-p4.test.mjs`
- **总结论：FAIL，阻断项 2 个（B1、B2）。** 核心离线功能大多通过，但本轮新增的宿主接线有两处硬错误：配置读取会让宿主 brain 初始化失败，cleanup 会抛 ReferenceError 且永远不会调用 `runner.close()`。按设计 §8，本轮不得声称完成，修复后需换全新的无上下文子 Agent 复验。

## 1. 阻断项

### B1 — 宿主 cleanup 引用了 `start()` 内的 `brainRunner`：cleanup 抛 ReferenceError，`runner.close()` 永远不会被调用

- **位置**：`lib/index.js:234` 开启 `const start = async () => {`；`lib/index.js:357-358` 的 `let brainRun = null; let brainRunner = null` 都在 `start()` 函数体内；`lib/index.js:485-493` 的返回 cleanup 位于 `apply()` 作用域。
- **机制**：cleanup 第 490 行 `try { brainRunner?.close?.()?.catch?.(() => {}) } catch {}` 里对未声明标识符的引用抛 `ReferenceError`，被空 catch 吞掉，`close()` 不可能执行；紧接着第 491 行 `brainRunner = null` 在 try 之外，模块严格模式下抛 `ReferenceError: brainRunner is not defined`，从而中断 cleanup（第 492 行 `bubbleClose()` 也执行不到）。另一个生命周期清理 `lib/index.js:223-225` 的 `ctx.effect` 回调只 `voice?.stop(); bubbleClose()`，同样没有关 runner。
- **动态复现**（不修改仓库；`/tmp/nico-p4-accept/cleanup/register.mjs` 用 `node:module#registerHooks` 只在内存替换 `voice.mjs`、`brain/model.mjs`、`brain/runner.mjs`，加载真实 `lib/index.js`；HOME/NICO_HOME 指向 /tmp，避免触碰用户状态）：
  ```text
  RUNNER_OPTS {"mode":"background",...}
  RETURNED_CLEANUP_THREW ReferenceError brainRunner is not defined
  VOICE_STOPPED_BY_CLEANUP true
  CLOSE_COUNT_AFTER_RETURNED_CLEANUP 0
  EFFECT_LABELS dsh-nico:lifetime, dsh-nico:volatile-update
  CLOSE_COUNT_AFTER_EFFECT_CLEANUPS 0
  ```
  用真实 runner 模块的版本（`/tmp/nico-p4-accept/cleanup/run-realrunner.mjs`）同样输出 `CLEANUP_THREW ReferenceError: brainRunner is not defined`。
- **影响**：P4 的实现记录「return cleanup 中 brainRunner.close()」不成立；原生执行器子进程在宿主卸载/插件停用后不会被关闭；cleanup 抛异常还会跳过 `bubbleClose()`，可能影响宿主 teardown。P3 验收遗留的 N3 实际上未修复，反而让 cleanup 变成会抛错。
- **修复方向（未代改）**：把 `brainRunner` 提升到 `apply()` 作用域（像 `voice` 一样在 apply 内声明），cleanup 和 `ctx.effect` 生命周期都调用 close，且清理逻辑不能向外抛（`brainRunner = null` 需在 try 内或用已声明变量）。

### B2 — `config.brain.mode` 是 volatile live reference，未解包就传给 runner：宿主 brain 初始化必失败，整个脑路径被禁用

- **位置**：`lib/config.mjs:29` 为 `brain.mode: z.union([...]).default('').volatile()`；`lib/index.js:364` 直接 `mode: config?.brain?.mode || process.env.NICO_BRAIN_MODE || 'drive'`；`lib/brain/runner.mjs:39-40` 做 `if (!MODES.includes(mode)) throw new TypeError('unknown brain mode: ' + mode)`。
- **证据 1（schema 形状）**：`node /tmp/nico-p4-accept/config-ref.mjs`（导入真实 `lib/config.mjs` 调用 `Config({ brain: { mode: 'background' } })`）输出：
  ```text
  typeof mode: object ctor: Object
  has get: function get() = background
  MODES.includes(mode): false
  default mode type: object get(): ''
  ```
  即 schema 校验后的 volatile 叶子是带 `.get()` 的引用对象；默认值 '' 也是对象。现有代码本身已知道这点：`lib/index.js:291-293` 注释「Volatile Config leaves arrive as live references」，`lib/settings.mjs:20-22` 的 `unwrap` 也专门处理。`lib/index.js:293` 有 `unwrap`，但第 364 行没有用。
- **证据 2（真实 runner 直接调用）**：`node /tmp/nico-p4-accept/runner-mode-ref.mjs`：
  ```text
  THREW TypeError: unknown brain mode: [object Object]
  PLAIN_STRING_MODE: ok
  ```
- **证据 3（宿主 apply 端到端）**：`/tmp/nico-p4-accept/cleanup/run-realrunner.mjs` 用 `Config({ autoStart: true, brain: { mode: 'background' } })` 调真实 `apply()`（voice/model 打桩、真实 runner）：
  ```text
  [dsh-nico] brain 初始化失败，使用 DSH 会话：unknown brain mode: [object Object]
  VOICE_BRAIN_RUN_TYPE object   （brainRun 为 null，未注入）
  ```
  异常被 `lib/index.js:359-371` 的 catch 吞掉，`brainRun` 保持 null，所有语音都回退旧 DSH 路径。也就是说在真实宿主里，P4 新增的 `config.brain.mode` 接线不仅设置不生效，还会让 P1–P3 的 brain 整体失效（即便配置保持默认 '' 也会失败）。以普通字符串传 `mode: 'background'` 的 harness 能通过（`RUNNER_OPTS.mode` 为 background），说明只差在 volatile 引用未解包。
- **修复方向（未代改）**：用 `.get()` 解包（可复用第 293 行 `unwrap`）后再传；同时建议修正 `lib/index.js:367` 打印的是 env 而非生效 mode 的问题（见 N6）。

## 2. 逐项验收结果

| # | 检查项 | 结果 | 证据摘要 |
|---|---|---|---|
| 1 | 用户约束：右⌘ 按住说话/松开提交不变，无常驻监听/说中执行 | PASS（静态） | `git diff lib/voice.mjs` 仅有 brainRun 调用与 abort 接线；`config.mjs:16` handsFree 默认 false；voice.mjs:297 有 `NICO_BRAIN=0` 闸；未新增麦克风监听路径 |
| 2 | 全量 `node --test` | PASS | `node --test`：tests 237 / pass 237 / fail 0，duration ≈ 8.0s |
| 3 | 语法检查 bin/nico.js、lib/index.js、lib/config.mjs（及 P4 其它文件） | PASS | 逐个 `node --check` 均 exit 0，输出 ALL_SYNTAX_OK |
| 4 | decider 的 addressed/complete 启发式、注入判定器与失败兜底 | PASS（有非阻断问题） | `/tmp/nico-p4-accept/functional.mjs`：基本用例、注入结果原样采用、注入抛错/返回畸形→回退启发式均通过 |
| 5 | 点击类命令等待安全判定且有记录 | PASS | 真 `runTask`/runner + 延迟 60ms 异步 gate：click `gateStart=1.5, gateDone=62.7, dispatch=62.7, settled=62.8, status=ok, verdict=allow`；落盘 JSONL 含全部字段 |
| 6 | replay 打印六时钟表 | PASS（有既有语义问题） | `/tmp/.../tasks-pristine.jsonl` + `NICO_TASKS_LOG=... node bin/nico.js replay 1`：表头 observed/lineStart/lineDone/queued/gateStart/gateDone/dispatch/settled，click 行与日志逐值一致 |
| 7 | bench 汇总 | PASS | `node bin/nico.js bench`：runs 1 / ok 1 / avgElapsedMs 116，按 verb 的 n/ok/denied/confirm/avgLineToDispatchMs；缺失文件 runs 0 不崩 |
| 8 | replay [n|文本] 选择器、缺失/坏行稳健性 | PASS（坏 JSON 跳过；合法 JSON 错形状见 N1） | `replay 1`、`replay 点击登录按钮`、无参均 exit 0；不存在文件/空文件 replay exit 1 有提示；混入 `not json`、`{ broken` 行后仍正常。合法 JSON 但 `commands:5` 会让 bench 崩（N1） |
| 9 | 长尾请求 handled:false 且不触碰屏幕/不调用 planner；普通 UI 仍走 brain | PASS（边界误判见 N4） | 16 条长尾短语全 handled:false/reason=long-tail，capture/elements/execute/planner 计数均 0，executor 未懒创建；`打开 Safari` instant handled:true；`点击登录按钮` planner 路径 handled:true/reason:done |
| 10 | P3 N1：已派发但 ok:false 后模型流出错不再 handled:false、不重复动作 | PASS | planner 先 yield `click 100 200` 再 throw、execute 返回 ok:false → `handled:true, ok:false, reason:error`，commands[0].status=error，execute 仅 1 次；无动作先抛错仍 handled:false |
| 11 | config brain 叶子（mode/reasoningEffort）schema | PASS | `Config({brain:{mode:'background'}})` 接受；`Config({})` 有默认叶子；非法 mode 被拒并抛错 |
| 12 | `config.brain.mode` 传给 runner | **FAIL（B2）** | 代码第 364 行确实传，但传入的是 volatile 引用对象，真实 runner 抛 `unknown brain mode: [object Object]`，宿主 brain 初始化失败 |
| 13 | 宿主 cleanup 调用 `runner.close()` | **FAIL（B1）** | cleanup 抛 `ReferenceError: brainRunner is not defined`，close 计数为 0（返回 cleanup 与 ctx.effect 两条路径均未调用） |
| 14 | `runner.close()` 本体的资源关闭 | PASS | 桩 executor：`await runner.close()` 后 close 计数 1、`runner.executor === null` |
| 15 | README brain 章节 | PASS（有文档偏差） | `README.md:156-166` 存在，覆盖两条路径/开关/原生层/日志回放/安全/未实现；但「宿主配置 brain.mode 同义」当前因 B2 不成立，且未写 NICO_TASKS_LOG 等（见 N8） |
| 16 | `test/brain-p4.test.mjs` | PASS（测试缺口见 N9） | 文件存在，3 个 test 随全量 237 通过；未覆盖 anyActed、cleanup、config 接线、CLI 入口 |

### 2.1 全量测试与判定器细节

```text
$ node --test
ℹ tests 237
ℹ pass 237
ℹ fail 0
ℹ duration_ms 8008.339125
```

- `/tmp/nico-p4-accept/functional.mjs` 退出 0，13 组 PASS 断言：`addressedHeuristic('按回车')` addressed=true/high；空串与 `hasHotkey:false` 为 false；`你吃饭了吗？` 为 false；`completeHeuristic` 对 done=true、max-turns/no-progress/error/aborted=false、commands 含 done=true；`createDecider` 的注入值原样返回、注入抛错和畸形结果均回退启发式；`isComplete` 在 runner 中把 done 传回结果（`q.done===true`）。
- `addressedHeuristic` 的非阻断缺陷：`addressedHeuristic('你能帮我打开 Safari 吗？')` 和 `addressedHeuristic('把其他窗口关掉可以吗？')` 都返回 `addressed:false`（`lib/brain/decider.mjs:6,14` 的 `^(你|您)` 与 `他` 触发「像在问别人」分支）。另外 grep 确认生产路径没有调用 `isAddressed`（只有 decider.mjs 定义、test 调用）；runner 只在 `lib/brain/runner.mjs:132-134` 用 `isComplete` 决定返回值的 `done` 标志。按 P4 计划（仅要求 runner 调 isComplete）不阻断。

### 2.2 点击等待安全判定（实测）

生成脚本 `/tmp/nico-p4-accept/make-run-log.mjs` 用真实 `createBrainRunner` + 真实 `createGate`（decide 异步 sleep 60ms）与假 executor，planner yield `click 100 200`、`press esc`、`type "hello"`、`done "结束"`，写 `/tmp/nico-p4-accept/tasks-pristine.jsonl`。落盘 click 命令：

```json
{"index":1,"verb":"click","status":"ok","verdict":"allow","observed":1797917357908,"lineStart":0.9,"lineDone":1.5,"queued":1.5,"gateStart":1.5,"gateDone":62.7,"dispatch":62.7,"settled":62.8}
```

`gateDone <= dispatch` 对 click/press/type 三条均成立，且 gate 耗时约 61ms 证明异步判定被等待；JSONL 也持久化 verdict。`done` 命令正确没有 dispatch/settled。`loop.mjs:132-140,166,178-180,212` 是记录来源，`loop.mjs:316-321` 写入 JSONL。

### 2.3 replay / bench 的 CLI 证据

```text
$ NICO_TASKS_LOG=/tmp/nico-p4-accept/tasks-pristine.jsonl node bin/nico.js replay 1
task: 点击登录按钮
  ok=true reason=done turns=1 elapsedMs=116
  #	verb	status	observed	lineStart	lineDone	queued	gateStart	gateDone	dispatch	settled
  1	click	ok	1797917357908	1	2	2	2	63	63	63	  did click
  2	press	ok	1797917357908	28	28	28	28	89	89	89	  did press
  3	type	ok	1797917357908	54	55	55	55	116	116	116	  did type
  4	done	done	1797917357908	55	55	55	-	-	-	-	
$ NICO_TASKS_LOG=/tmp/.../tasks-pristine.jsonl node bin/nico.js bench
runs: 1  ok: 1  avgElapsedMs: 116  firstActionWhileStreaming: 0
verb	n	ok	denied	confirm	avgLineToDispatchMs
click	1	1	0	0	61
press	1	1	0	0	61
type	1	1	0	0	62
done	1	0	0	0	-
```

- 同一 fixture 加 `not json`、空行、`{ broken` 后（`tasks-mixed.jsonl`）replay/bench 仍 exit 0 且结果一致（坏 JSON 行被 `readLogs` 跳过，`replay.mjs:6-11`）。
- 空文件：bench `runs: 0` exit 0；replay stderr `nico: 没有匹配的任务记录（…）` exit 1。不存在文件同样：bench runs 0 exit 0，replay exit 1。`replay 2`（越界）exit 1。文本选择器按整句精确匹配（`replay.mjs:32-39`，CLI `bin/nico.js:115-123`）。
- 真实 `~/.dsh/nico/tasks.jsonl` **不存在**（`ls` 确认），所以全部用 `/tmp` 里由真实 runTask 产出的 JSONL + `NICO_TASKS_LOG` 验证，未读真实日志。

### 2.4 长尾逃生舱与一般 UI 实测

- `isLongTailRequest` 真：`用终端查看日志`、`打开终端`、`命令行`、`shell`、`git 提交一下`、`git status`、`npm install`、`pip install requests`、`运行脚本`、`运行一下这个脚本`、`帮我写一个脚本`、`写文件`、`创建文件`、`查看日志`、`改代码`、`跑测试`（16 条）。
- 假：`按回车`、`在文档里输入 hello`、`打开 Safari`、`点击登录按钮`、`往下滚`、`把窗口关掉`（6 条）。
- 桩 executor（capture/elements/execute/close 全计数）+ 计数 planner：对 16 条长尾逐一 `runner.run()` → `handled:false / reason:'long-tail'`，前后计数 JSON 完全相同（capture/elements/execute/planner 都是 0）；`runner.executor === null`（没有懒创建）。`runner.mjs:89` 在 instant 和任何 capture 之前即返回（`reason` 见 `runner.mjs:16-20,89`）。
- 普通 UI：`打开 Safari` → `handled:true, via:'instant'`，execute 1 次、planner 0 次；`点击登录按钮` → `handled:true, via:'planner', reason:'done', turns:1, done:true`，commands 为 click(ok)+done(done)。
- 边界误判（非阻断）：`isLongTailRequest('在文档里输入 git') === true`（本该是普通的输入文本请求，被 git 正则吞掉，会回退 DSH）；`open the terminal and run ls`、`这个脚本什么意思` 为 false。正则是子串匹配且不区分语境。

### 2.5 N1 任何已派发动作后不再回退

`/tmp/nico-p4-accept/functional.mjs` 输出：

```text
N1 result: {"handled":true,"ok":false,"reason":"error","via":"planner","reply":"没完成。","commands":[{"verb":"click","raw":"click 100 200","status":"error"}]}
```

execute 只调用 1 次；反向用例（planner 未输出任何命令就 throw）仍为 `handled:false, error:'died before any dispatch'`。`lib/brain/runner.mjs:125-129` 的 `anyActed = …some(c => c.dispatch != null || c.status === 'ok' || c.status === 'error')`。

### 2.6 cleanup 与 config 接线（阻断，见 §1）

- 用普通对象 config（`brain.mode:'background'`）时，harness 显示确实传到了 runner（`RUNNER_OPTS.mode==='background'`）；但这不代表真实宿主（B2）。
- 用 `Config(...)` 校验后的 config 调真实 `apply()`，日志为 `[dsh-nico] brain 初始化失败，使用 DSH 会话：unknown brain mode: [object Object]`，`VOICE_BRAIN_RUN_TYPE object`（`brainRun` 实际是 null）。
- harness 调返回 cleanup 抛 `ReferenceError: brainRunner is not defined`，close 计数 0；调 `ctx.effect` 的两个 disposer 后 close 计数仍 0。

## 3. 非阻断问题

- **N1（bench 对合法 JSON 错形状不稳健）**：`/tmp/nico-p4-accept/tasks-wrongshape.jsonl` 在正常日志后加 `{"task":"junk","commands":5}`，`node bin/nico.js bench` exit 1：`TypeError: number 5 is not iterable`，栈在 `lib/brain/replay.mjs:48`。`replayEntries` 有 `Array.isArray(e.commands)` 过滤（第 33 行），`summarizeBench` 没有。另 `tasks-scalar.jsonl` 追加 `123`/`"str"`/`[]`/`{}` 后 bench 把它们计入 `runs: 5`（ok: 1、avgElapsedMs: 23），数字错误但不崩。坏 JSON 行本身能被跳过。建议 `readLogs`/`summarizeBench` 对 entry 形状做统一校验。
- **N2（observed 时钟不是相对任务起点）**：设计 §4 写「每条命令记录（相对任务起点的毫秒）：observed…」。实际 `lib/brain/loop.mjs:212` 取 `currentFrame?.t`，而帧时间来自 `lib/brain/executor.mjs:170` 的 `Date.now()`；实测 observed=1797917357908，同表其他时钟是 1.5…116.3ms。replay 直接打印，两套时基混排会导致误读。此字段语义由来已久（P1），不阻断 P4「打印六时钟表」。
- **N3（地址判定启发式有误判且未接入）**：见 §2.1。`addressedHeuristic('你能帮我打开 Safari 吗？')` → addressed:false；`isAddressed` 无生产调用方（grep 只在 decider.mjs 与 test）。按 P4 计划（runner 仅调用 isComplete）不算不达标，但「addressed」目前不影响任何行为。
- **N4（长尾正则边界）**：见 §2.4。`在文档里输入 git` 误判为 long-tail；英文 terminal 场景/单独的「脚本」不命中。
- **N5（`brain.reasoningEffort` 是未被读取的配置叶子）**：仅 `lib/config.mjs:30-31` 声明；`grep -RIn reasoningEffort lib bin test README.md` 除模型实现（`openai-stream.mjs`/`model.mjs` 的 `reasoningEffort` 参数及 `NICO_BRAIN_REASONING` 默认）外，没有读取 `config.brain.reasoningEffort` 的代码，`createPlannerForRoute` 也无此入参。改这个设置没有任何效果（plan 承认「未做设置 GUI 字段」，但叶子本身也应接线才配称作设置）。
- **N6（模式日志打印错值）**：`lib/index.js:367` `log('brain: 已启用…模式 ' + (process.env.NICO_BRAIN_MODE || 'drive'))` 未用生效的 config mode。harness 中 config=`background` 却打印「模式 drive」。
- **N7（NICO_HOME 语义与日志路径不一致；NICO_TASKS_LOG 只读不写）**：`lib/brain/runner.mjs:43` 把 `NICO_HOME` 当 home 拼 `/.dsh/nico/tasks.jsonl`，但 `lib/paths.mjs:6` 把 `NICO_HOME` 当 Nico 状态根 `~/.dsh/nico`（README.md:172 同义）；`lib/index.js:364` 又用 `join(homedir(),…)` 忽略 NICO_HOME；`bin/nico.js:119,129` 的 replay/bench 也只用 homedir 或 NICO_TASKS_LOG。设置 NICO_HOME 后写入/读取会分叉。`NICO_TASKS_LOG` 只有 bin 的 replay/bench 读取（grep 仅 bin/nico.js:119,129），runner 写日志不认它，README 未记载这个变量。
- **N8（README 偏差）**：README.md:162 的「宿主配置 brain.mode 同义」因 B2 目前不成立；README.md:164 的时钟列表漏了 queued；未提 `brain.reasoningEffort` 与 `NICO_TASKS_LOG`；第 166 行列出未实现项，符合实际。
- **N9（测试缺口）**：`test/brain-p4.test.mjs` 只有 3 个 test（decider/replay 格式化/long-tail），未测 `anyActed`、cleanup、config 接线、CLI 入口；`node --test` 237 全绿仍能带着 B1/B2。建议按本轮脚本补回归测试。

## 4. 未覆盖 / 风险

- 按任务约束未启 daemon、未做真实右⌘/键鼠/TCC 冒烟、未改用户配置；`~/.dsh/nico/tasks.jsonl` 不存在，无法用真实任务日志验证；replay/bench 用真实 `runTask` 生成的 /tmp JSONL 验证。
- 未做真实 cordis 宿主加载/卸载的端到端执行：B1/B2 是用真实 `lib/index.js`/`lib/config.mjs`/`lib/brain/runner.mjs` 加 loader-hook 桩的 harness 复现的；Config 的 volatile 引用形状由真实 schema 输出 + 仓库现有注释佐证。
- 设置页 GUI 字段、权限引导未在本轮「本轮交付范围」内（plan 亦标明未做），未验收；设计 §7 P4 行的完整「设置页、权限引导」仍缺。
- 真实视觉模型/规划效果、连续变化帧推流等不是本轮范围；未验。
- 验收者未修改任何实现、测试或文档；仅写入本报告。
