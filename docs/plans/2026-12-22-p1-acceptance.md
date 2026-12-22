# P1 流式 brain 核心独立验收报告

- 日期：2026-12-22
- 阶段：P1（只涵盖 `lib/brain/` 核心与测试；不含 P2/P3/P4）
- 验收者：`p1-accept`（全新 subagent，未参与实现，无实现过程上下文）
- 审查基线：`d244b57585391d034b2335f3a7d44608b408c1b5`；工作树中实现均为未跟踪文件，未发现对既有跟踪文件的修改
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §1–§4、§7 P1 行、§8；`docs/plans/2026-12-22-nico-freefall.md` P1 任务 1–6
- 本轮只新增本报告；没有修改实现、既有测试或既有文档。临时对抗测试均在 `/tmp`，用绝对路径 import 模块。

## 总体结论：FAIL

`node --test` 全量 186/186 通过，既有 5 项按住右⌘/松键相关回归测试通过，分片首行提前派发、严格串行、done/rejected、gate 并发与失败关闭、多轮新帧回流、六时钟落盘这些主路径均经实测成立。

但存在 3 个应阻断 P1 验收的问题：

1. **Abort 不能中断等待中的 gate / confirm（等待中不响应 signal 的 executor 也同样挂住）**，`runTask()` 在 `await dispatcher` 处永不返回，违反 §4 不变量 6。
2. **禁用元素（`enabled === false`）在 `type #N`、`focus #N`、`point #N` 上被接受**，只有 `press #N` / `click #N` 检查 enabled；违反设计 §3 第 63 行及实现计划任务 1。
3. **即时命令 `再滚一点` 未命中**（`再往下滚一点` 同样为 null），而实现计划任务 3 明确列出 `再滚一点`；该口令会落到 planner，不满足零模型的即时命令清单。

按 §8，任何 FAIL 阻止「完成」声明；修复后必须换新的无上下文 subagent 复验。

## 验收判据逐项

| # | 判据 / 不变量 | 结论 | 独立证据 |
|---|---|---|---|
| 1 | 假模型分片下首行在流结束前派发 | **PASS** | `test/brain-loop.test.mjs:12-36` 用 `yield click` → 等 executor → `yield done`，通过；另写对抗测试把 `click 10 10` 拆成两个 chunk，execute 后 generator 仍停在 `yield done` 之前：`execute` 已发生，事件序列为 `text, command, dispatch, execute`（`/tmp/nico-p1-adversarial.test.mjs:22`）。实现：`lib/brain/loop.mjs:225-238` 逐 chunk feed，`:163-210` 行到即入队并发起 gate。 |
| 2 | 执行严格串行 | **PASS** | `test/brain-loop.test.mjs:38-60` maxActive=1；对抗测试让后两行 gate 先 resolve，仍得到执行顺序 `[1,2,3]` 且 maxActive=1，证明 gate 可乱序完成但不能越序/并发执行（`/tmp/nico-p1-adversarial.test.mjs:41`）。实现是单 dispatcher 循环逐项 `await execute`：`lib/brain/loop.mjs:102-161`。 |
| 3 | done 即止 | **PASS** | `test/brain-loop.test.mjs:62-80` 确认 done 后行列不执行且 generator 被提前 `return`；对抗测试同结论并确认 `done "stop"` 后同 chunk 与后续 chunk 都不执行。实现遇 `parser.done` 立即停止读流（`lib/brain/loop.mjs:238`），队列仍由 dispatcher 排空（`:246-248`）。 |
| 4 | rejected 后跳过本回复剩余行，且下一轮能恢复 | **PASS** | `test/brain-loop.test.mjs:82-101`；对抗测试用 `move 4 4` → 越界 `click` → `done` 确认只有 `move 4 4` 执行、第 2 轮 history 有 `Rejected: ...` 并 done。实现：`lib/brain/line-parser.mjs:14-23`、`lib/brain/loop.mjs:166-170`。 |
| 5 | gate 先行；gate 并行评估；deny / 无确认 confirm 不执行；失败关闭 | **PASS** | `test/brain-loop.test.mjs:103-168` 通过；对抗测试验证 3 条命令的 gate 在第 1 条 resolve 前全部进入（call 数 3），乱序 resolve 仍按输入序执行；直接给 loop 传返回 `maybe` 的 gate 也按 deny 处理并写入 `Safety gate denied` history。实现：`lib/brain/loop.mjs:206-208` 立即起 gate Promise、`:109-138` 分类、`:13-18` unknown → deny、`:251-256` plan 错误路径；`lib/brain/gate.mjs:24-38` catch/invalid → deny。 |
| 6 | 可取消：AbortSignal 立即停止流消费、等待中的执行与后续规划 | **FAIL（阻断）** | 既有 `test/brain-loop.test.mjs:208-220` 只覆盖「executor 自己 `ac.abort()` 后立刻 resolve」；没覆盖 gate/confirm 等待。对抗测试 `abort interrupts a pending safety gate`、`... confirmation`、`... executor` 三项均超时后失败：abort 后 120ms `runTask` 仍未返回，直到手写 resolver 放行才以 aborted 收尾（`/tmp/nico-p1-adversarial.test.mjs:132-134`，helper 见 `:97` 起，日志 `/tmp/p1-adversarial.log`）。实现 `nextWithAbort` 只 race 流读取（`lib/brain/loop.mjs:20-37,225-227`），但 `:109` 无 race 地 await gate Promise，`:129` await confirm，`:144` await execute，最后 `:248` 无 race 地 await dispatcher；且 turnContext（`:88`、`:207`）根本没有 signal，gate 无法协作取消。 |
| 7 | 有界：maxTurns 到达返回 `max-turns`；无 done 无动作返回 `no-progress` | **部分 FAIL（非阻断）** | `test/brain-loop.test.mjs:222-241` 覆盖纯散文 → `no-progress` 及 maxTurns → `max-turns`，PASS。但仅有 `say` / `note` / `task` 元命令的回复被 `sawCommand` 当作有动作（`lib/brain/loop.mjs:172` 在 `:179-203` 的元命令分支之前置 true），`:260` 的 no-progress 判断不触发。实测 `maxTurns:3`：`{reason:'max-turns', turns:3}`，并产生 9 条 `status:'meta'` 记录（`/tmp/nico-p1-extra-probe.mjs`）；同一回复若只有 `say`（设计 §3 明说「不算动作」）应 `no-progress`。仍被 maxTurns 限制，不会无限循环，但原因与不变量 5 不符。 |
| 8 | 每轮重取最新 frame / elements / history | **PASS** | `test/brain-loop.test.mjs:170-191` 验证第 2 轮 plan 收到 execute 返回的新 frame 与 assistant/tool history；`:193-206` 验证 executor 抛错也进入 history。实现 `lib/brain/loop.mjs:152-158`、`:216`。 |
| 9 | 每条命令的六时钟并落 JSONL | **PASS（有保留）** | `test/brain-loop.test.mjs:243-264` 用注入 now 验证字段和先后关系；`lib/brain/loop.mjs:277-283` 追加一行 JSON。保留：`logPath` 缺省 null（`:49`），无默认 `~/.dsh/nico/tasks.jsonl`，连接方若不传就不写；denied/confirm-required 等无 `dispatch`/`settled`（合理但不符合字面「每条命令都有全部时钟」）。这是 P3 接线前可接受的小问题。 |
| 10 | 即时命令纯本地（零模型） | **FAIL（阻断，范围有限）** | `lib/brain/instant.mjs` 只 import `grammar.mjs`，`matchInstant` 是同步纯函数，`test/brain-instant.test.mjs` 的 5 个测试全过；但 `再滚一点` 返回 null（`再往下滚一点` 也 null），而计划任务 3（`docs/plans/2026-12-22-nico-freefall.md:45`）明确列了它。根因：`lib/brain/instant.mjs:17-24` 的滚动词组只接受「往下滚/向下滚…一点」或「again/再来一次」，`:47-50` 的 repeat 只匹配 again/再来一次，不匹配「再滚一点」。它因此进入 planner，不满足该口令零模型。 |
| 11 | 语法：P1 全部动词、容错、越界/非法 rejected、元素校验 | **FAIL（阻断，仅元素 enabled 校验）** | 动词/别名/括号/智能引号/越界/引号未闭合/散文/未知等：`test/brain-grammar.test.mjs` 8 项通过，独立抽查也是 PASS。**但**禁用元素仅对 press/click 生效：`lib/brain/grammar.mjs:151-160`（point）、`:162-165`（focus）、`:166-172`（type）都在 `:176` 的 `enabled === false` 检查之前 return。临时测试（`/tmp/nico-p1-adversarial.test.mjs:156`）显示 `type #4 "hello"`、`focus #4`、`point #4 "label"` 对 enabled:false 元素均返回 `kind:'command'`。设计 §3 第 63 行要求元素引用必须有本轮表、存在且 enabled（未限定动词）；计划任务 1 第 30 行同样未限定。既有测试只测了 `press #4`（`test/brain-grammar.test.mjs:51-67`），所以 43 项全过不能覆盖该缺口。 |
| 12 | `node --test` 全过 | **PASS** | `node --test`：tests 186，pass 186，fail 0，duration_ms 6575.135167。`node --test test/brain-*.test.mjs`：tests 43，pass 43，fail 0。186 = 计划所述既有 143 + brain 43（8 个测试文件）。 |
| 13 | 用户约束：按住右⌘说话、松开提交，不常驻监听、不说中执行 | **PASS（只到回归范围）** | 本轮只有 `lib/brain/` 与 brain 测试为新增，`lib/voice.mjs`、音频/监听等既有文件没有被修改（`git status --short` 只有未跟踪设计/计划文档、`lib/brain/`、8 个 `test/brain-*.test.mjs`）。既有右⌘相关测试 `node --test test/voice-command-release.test.mjs test/voice-preview.test.mjs` 5/5 通过，全量也通过。注意：P3 才是实际接入；本阶段无法端到端验证「松键后首行早于规划流结束」的产品链路。 |

## 阻断问题的复现材料

### B1. Abort 时 gate / confirm 永久等待

代码路径：

- `lib/brain/loop.mjs:54` 建立 gate 对象；`:88` 的 turnContext 只有 `{task, turn, frame, elements}`，没有 signal。
- `:207` 的 gate 调用因此拿不到 signal，也无 `Promise.race`；`:109` 的 `await item.decision` 会一直等。
- confirm 在 `:129` 被无 abort race 地 await；execute 在 `:144` 被 await，即使 signal 已 abort 也要等 promise 自己 settle。
- stream 侧在 `:225-227` 确实用 `nextWithAbort` 立即跳出，但随后 `:246-249` 设 closed、唤醒 dispatcher、`await dispatcher`；dispatcher 卡在 gate/confirm/execute 时任务无法返回，`:257` 的 aborted 检查永远到不了。

对抗测试（`/tmp/nico-p1-adversarial.test.mjs:97-134`，使用 `node --test --test-reporter=spec /tmp/nico-p1-adversarial.test.mjs`）：

```
✖ abort interrupts a pending safety gate (123.72ms)
✖ abort interrupts a pending confirmation (124.38ms)
✖ abort interrupts a pending executor even if it ignores the signal (124.25ms)
AssertionError: runTask did not return promptly after abort while waiting on gate / confirm / execute
```

补充：三个探针的 gate / confirm / execute Promise 都在 abort 后手动 resolve 时才完成，并最终得到 `reason:'aborted'`；也就是说 abort 标记生效，但取消响应被阻塞。原测试的 abort 场景是 execute 自己 `ac.abort()` 后立刻 resolve（`test/brain-loop.test.mjs:214-217`），绕过了这一缺口。

### B2. 禁用的元素引用被接受

命令与探针输出：

```
parseLine('press #4', {width:1000,height:800,elements:Map{[4,{enabled:false}]}})  → rejected（正确）
parseLine('type #4 "hi"', ...)   → {kind:'command', verb:'type', el:4, element:{enabled:false}}
parseLine('focus #4', ...)        → {kind:'command', verb:'focus', el:4, element:{enabled:false}}
parseLine('point #4 "x"', ...)    → {kind:'command', verb:'point', el:4, element:{enabled:false}}
```

相关行：`lib/brain/grammar.mjs:151-178`；要求行：设计 §3 第 63 行、实现计划第 30 行。

### B3. 即时口令「再滚一点」不命中

```
matchInstant('往下滚一点')  → {action:{verb:'scroll',direction:'down',amount:'page'}, ...}
matchInstant('再滚一点')    → null
matchInstant('再往下滚一点') → null
```

`lib/brain/instant.mjs:17-24` 的正则没有「再滚一点」分支；`:47-50` 只识别「again/再来一次」等的 repeat。计划第 45 行把它列为 P1 即时命令。既有测试 `test/brain-instant.test.mjs:5-15` 只测了「往下滚一点」等，没有「再滚一点」。

## 非阻断问题与边界缺口

### N1. OpenAI SSE 适配器是「按行取 data:」，不是完整 SSE 事件解析（建议修，不阻断 P1 主判据）

已验证通过（`/tmp/nico-p1-sse-adversarial.test.mjs` 7 项中的 3 项 PASS）：

- 逐字节分片能跨 JSON、跨 UTF-8 多字节字符重组并产出「你好🙂\n」；
- `data:` 前缀后无空格、chunk 边界落在 JSON 中间、`data: [DONE]` 被拆分、`\r\n` 行尾都能处理；
- SSE 注释、`id:`、`retry:` 字段被忽略；
- `data: {"error":{"message":"overloaded"}}` 会抛错（`test/brain-openai-stream.test.mjs:50-63` 通过）；
- 非 2xx 带 status 抛出（`test/brain-openai-stream.test.mjs:42-48` 通过），`reasoning_content` 不输出。

失败/缺口（4 项）：

1. 标准 SSE 的多行 data 字段（事件以空行结束，多条 `data:` 合并）当前按每条 `data:` 单独 JSON.parse，结果整段内容丢失（`out: []`）；
2. 仅用 `\r` 的 SSE 行分隔符被当成一行，输出空；
3. `event: error` 加非 JSON data（如 `data: upstream overloaded`）被 `JSON.parse` catch 成 null，**静默不抛错**，流正常结束；
4. EOF 前被截断的 JSON `data:` 字段也被静默忽略；已产出的前置 delta 仍 yield 成功，调用方拿不到错误。

代码：`lib/brain/openai-stream.mjs:34-49` 的 `handleLine` 做 `JSON.parse` 且 `catch { return null }`；`:62` 只按 `\n` 切行；`:69-75` 对 EOF 残余 `buf` 也静默忽略。对常见 OpenAI 兼容端点（单行 JSON `data:` + LF/CRLF）可以工作，因此不把它列阻断；但作为验收发现应记录：若接入点会使用标准 SSE 多行事件或非 JSON 错误帧，会丢内容或吞错。建议换成按空行分隔的完整 SSE event 解析器，并让畸形/被截断帧抛错。

### N2. 仅元命令的回复返回 max-turns 而不是 no-progress

`say/note/task` 在 `lib/brain/loop.mjs:172` 先把 `sawCommand` 置 true，之后这些分支（`:179-203`）直接 continue；`:260` 的 no-progress 永远不会对纯元命令回复触发。实测 `maxTurns:3`、每轮只有 `say/note/task`：`{reason:'max-turns', turns:3}`，并记录 9 条 meta 命令。不变量 5 和设计 §3 第 59 行「say 不算动作」不一致；由于仍被 maxTurns 限制，列为非阻断，但会浪费最多 12 次 planner 调用（默认 maxTurns=12）。

### N3. `copy` 未检查矩形的右下越界

`lib/brain/grammar.mjs:296-301` 只调用 `inBounds(x,y)`；对比 `inspect` 在 `:273-280` 检查 `x+w,y+h` 是否超出 frame。探针：`parseLine('copy 990 790 100 100', {width:1000,height:800})` 返回 `kind:'command'`。`copy` 只在实现计划第 26 行的 P1 动词表出现，属于 P1 语法「越界返回 rejected」的小缺口。

### N4. prompt 的图片占位与多时钟默认落盘

- `lib/brain/prompt.mjs:48-54` 只把 frame 变成 `Screenshot: WxH pixels, origin top-left.` 文本，完全没读 `frame.jpeg`，也没有计划第 78 行说的「图片块占位描述」；具体多模态映射留 P3 是计划写明的，所以此处只记为部分达成。
- `lib/brain/loop.mjs:49` 的 `logPath` 默认 null，只有显式传入才写 JSONL；设计 §4 第 79 行写的默认 `~/.dsh/nico/tasks.jsonl` 未作为默认值出现（P1 计划只要求「若提供 logPath」）。P3 接线时必须由调用方补上，否则没有任务日志。
- loop 不把 `say/note/task/done` 交给 gate（`:179-203` 直接处理）。它们不是物理动作，且 heuristic gate 本来对它们 allow，所以按设计「不算动作」可接受；但 §4「每条命令」的字面表述与调用路径有出入，建议文档澄清。

## 覆盖不足与残余风险

- 未接 P3：无法在本阶段端到端验证「说『往下滚』完全不发起模型请求」、松键后首行早于规划流结束、旧 DSH 回退。本轮能验证的是 `matchInstant` 纯函数与 `runTask`/`streamChatCompletion` 模块级行为。
- 未接 P2：执行器只是假 execute；真实的系统动作、settle、权限、原生门控不在本轮。
- 六时钟日志只在单测注入 now 下验证；没有验证与真实 wall clock、真实 JSONL 追加并发、默认路径的关系。
- Abort 的残余：`closeIterator` 是 fire-and-forget（`lib/brain/loop.mjs:39-44,249`）；generator 卡在 pending `next()` 时 `return()` 不能马上执行 finally，可能残留被等待的 iterator/网络资源。原有 abort 测试没有断言资源已清理。
- `streamChatCompletion` 未区分「正常带 `[DONE]` 结束」与「EOF 没有 `[DONE]`」；结合 `LineParser.flush()` 会把没有换行的尾行解析成命令，网络被截断在半个命令上时，若残余恰好是合法命令会被执行。设计把 flush 尾行列为要求，故此处是残余风险而非违反；建议后续按 [DONE] 或连接状态判定完整性。
- gate 是本地启发式，不是 P4 判定器；默认 `type` 只按敏感关键词、`press` 只按 `Cmd+Q` 等黑名单，验收只确认了已写明的默认行为，未作为完整安全证明。

## 实际执行命令与日志

环境：Node `v25.5.0`，仓库 `/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`，工作树未提交。

| 命令 | 结果 | 日志 |
|---|---|---|
| `node --test` | **186 pass / 0 fail**（duration_ms 6575.135167） | `/tmp/p1-node-test.log` |
| `node --test test/brain-*.test.mjs` | **43 pass / 0 fail**（8 个 test 声明数合计 43） | 终端输出，未另存 |
| `node --test test/voice-command-release.test.mjs test/voice-preview.test.mjs` | **5 pass / 0 fail** | 终端输出 |
| `node --test --test-reporter=spec /tmp/nico-p1-adversarial.test.mjs` | **5 pass / 5 fail**（3 个 abort 探针、1 个 disabled element、1 个再滚一点） | `/tmp/p1-adversarial.log` |
| `node --test --test-reporter=spec /tmp/nico-p1-sse-adversarial.test.mjs` | **3 pass / 4 fail**（event:error 非 JSON、multi-line data、CR-only、截断 JSON） | `/tmp/p1-sse-adversarial.log` |
| `node /tmp/nico-p1-extra-probe.mjs` | 输出 `meta-only reason=max-turns`、`copy overflow kind=command` | 终端输出 |

全量 `node --test` 与 brain-only 测试均一次通过；另外写出的对抗测试不以仓库测试为基线，也不修改它们。对抗测试文件：`/tmp/nico-p1-adversarial.test.mjs`、`/tmp/nico-p1-sse-adversarial.test.mjs`、`/tmp/nico-p1-extra-probe.mjs`，均用绝对路径 import `lib/brain/*.mjs`。

## 交付范围核对

`git status --short` 在收到任务时只有以下未跟踪项：`docs/plans/2026-12-22-nico-freefall-design.md`、`docs/plans/2026-12-22-nico-freefall.md`、`lib/brain/`（7 个模块）、`test/brain-*.test.mjs`（8 个文件）。没有对既有跟踪文件的 diff（`git diff --stat` 为空），与「本轮只交 P1」的范围声明一致。验收完成后仅新增本报告。

## 复验要求

修复阻断项 B1–B3 后，应当使用新的无上下文 subagent 重新执行全量 `node --test` 与上述对抗场景；本报告的 FAIL 不得由实现者自行宣布通过或改写。建议同时补进仓库测试：pending gate/confirm 下的 abort、三个元素的 disabled 校验、`再滚一点` 即时命中，以及 SSE 多行/非 JSON 错误事件。
