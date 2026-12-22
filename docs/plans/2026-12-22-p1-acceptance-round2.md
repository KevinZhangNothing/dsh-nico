# P1 流式 brain 核心 — 第二轮独立验收报告

- 日期：2026-12-22
- 阶段：P1（只涵盖 `lib/brain/` 核心与 `test/brain-*.test.mjs`；不含 P2/P3/P4）
- 验收者：`p1-reaccept`（本轮由 lead 重新委派的无上下文 subagent，未参与实现；上一轮报告只当作待核实的旧证据）
- 复核基线：`d244b57585391d034b2335f3a7d44608b408c1b5` 工作区 + 全部为未跟踪文件的 P1 交付。`git diff --stat` 为空；`git status --short` 只有设计/计划文档、三份旧文档与 10 个 brain 测试文件、7 个 brain 模块。
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §1–§4、§7 的 P1 行、§8；`docs/plans/2026-12-22-nico-freefall.md` P1 任务 1–6；`docs/plans/2026-12-22-p1-acceptance.md`（仅作待核实材料）。
- 本轮只新增本报告；未修改实现代码、已有测试或既有文档。所有临时/对抗测试都写在 `/tmp`，用绝对路径 import。

## 总体结论：PASS WITH ISSUES（无阻断项）

设计文档 §7 的 P1 四项验收判据全部经独立实测成立：

- 假模型分片下首行在流结束前派发：PASS
- done / rejected / abort / gate 行为符合 §4 不变量：PASS
- 即时命令零模型（`matchInstant` 纯函数）且「再滚一点」命中：PASS
- `node --test` 全过：200 tests / 200 pass / 0 fail，exit 0

上一轮报告的三个阻断项 B1（abort 不中断 pending gate/confirm/execute）、B2（禁用元素在 type/focus/point 上被接受）、B3（「再滚一点」未命中）均已修复，并由本轮不共享实现上下文的对抗测试重新验证通过。

全量测试与独立对抗测试均通过。剩余问题均为非阻断的小问题/口径差异/未覆盖风险（见文末），不影响 P1 验收判据，但建议在 P3 接线前处理「SSE `event: error` 带非 error 形状 JSON 被忽略」「可取消后的 iterator 清理」「默认日志路径」等项。

## 上一轮阻断项复核

| 旧阻断项 | 复核结论 | 本轮独立证据 |
|---|---|---|
| B1 abort 时 pending gate / confirm / 不响应 signal 的 execute 会挂住 | **PASS（已修复）** | 代码：`lib/brain/loop.mjs:51-60` 的 `withAbort` race；gate 等待 `:132-133`，confirm `:152-155`，execute `:170-172`，dispatcher 等待 `:287`，并给确认/执行上下文传 `signal`（`:104`、`:152`、`:170`）。独立测试 `/tmp/nico-p1-r2-loop.test.mjs:347-443` 用 never-settling 的 gate/confirm/execute（execute、gate、confirm 都不响应 signal）验证 abort 后 runTask 在 600ms 判定内返回 `reason:'aborted'`，且 gate/confirm/exec 均未 dispatch；`:417` 验证预先 aborted 时 plan/execute 0 次调用；`:428` 验证 abort 后迟到的 gate allow 不发 dispatch。`/tmp/nico-p1-r2-loop.test.mjs:530` 验证 done 已收到但排队 dispatch 等待 gate 时 abort 仍返回 aborted。另 `/tmp/nico-p1-r2-abort-probe.mjs` 连跑 5 次，返回瞬间 3 条命令均已 `status:'aborted'`、`ran:[]`。 |
| B2 禁用元素在 type / focus / point 上被接受 | **PASS（已修复）** | 代码：`lib/brain/grammar.mjs:151` 在元素动词分支统一检查 `enabled === false`，位于 point `:152-161`、focus `:163-165`、type `:167-172`、press/click `:174-178` 分支之前。独立测试 `/tmp/nico-p1-r2-grammar-instant.test.mjs:11-25` 对 5 个元素动词 ×（Map / 普通对象表 / 空表 / 无表）逐一断言 rejected，对 enabled 元素断言 command；另断言 `enabled` 缺省时按计划口径仍接受。仓库回归测试 `test/brain-fixes.test.mjs:92-98` 通过。 |
| B3 「再滚一点」未命中即时命令 | **PASS（已修复）** | 代码：`lib/brain/instant.mjs:52-61` 增加 `再/继续 [往] [上下左右] 滚/翻/滑 [一点|一下|一屏|一页...]` 纯正则分支，支持复用上次 scroll 方向（无 last 时默认 down，`amount:'little'`）。独立测试 `/tmp/nico-p1-r2-grammar-instant.test.mjs:90-123` 验证 `再滚一点`、`再往下滚一点`、`继续往上滚一点` 命中且同步返回，`last` 为上滚时复用 up；带多步附加语（如 `再滚一点然后截图`）仍返回 null 交回 planner。仓库回归 `test/brain-fixes.test.mjs:105-112` 通过。 |

## P1 验收判据与 §4 不变量逐项

| # | 判据 / 不变量 | 结论 | 独立证据（代码 + 实测） |
|---|---|---|---|
| 1 | 流式分片下，首个完整命令在流结束前派发 | **PASS** | 代码：`lib/brain/line-parser.mjs:26-37` 收到 `\n` 即产出；`lib/brain/loop.mjs:263-277` 逐 chunk feed，`:275` handle，`:244-248` 立起 gate 并 wake，dispatcher `:119-198` 在流仍 `await` 时执行。实测：仓库 `test/brain-loop.test.mjs:12-36`（plan 等 execute 后才 yield done）通过；`test/brain-integration.test.mjs:8-58`（真实 node:http SSE 服务等 executor 回调才发 done）通过。本轮独立测试 `/tmp/nico-p1-r2-loop.test.mjs:26-56` 把 `click 10 10` 拆成 `click 1` / `0 10\n` 两 chunk，执行器断言此时 `plan-yields-rest` 尚未出现，事件序列 `dispatch:click` 早于 `command:done`；`:58-76` 断言行到达时 gate 先于 plan 的第二 chunk 起跑；`/tmp/nico-p1-r2-sse.test.mjs:72-93` 还证明 HTTP SSE 响应未结束前就 yield 首段。 |
| 2 | 执行严格串行（gate 可并行） | **PASS** | 代码：dispatcher 单循环逐项 `await withAbort(execute,...)`（`loop.mjs:169-188`），后一条只有前一条 `settled` 后才 shift。实测：`test/brain-loop.test.mjs:38-60` maxActive=1；本轮 `/tmp/nico-p1-r2-loop.test.mjs:77-112` 3 条命令的 gate 全部并行起跑，乱序 resolve（3→2→1）时仍按输入顺序 `[1,2,3]` 执行、maxActive=1；`:114-133` 不等时长（move 25ms / click 5ms）得到严格 start/end 序列；`:492-518` 在第一条 execute 未结束（plan 等 exec start 后才 yield 第 2 条）时第二条 gate 已被评估，seq `gate:1 → exec-start:1 → gate:2`，而 execute 仍是串行。 |
| 3 | done 即止：后续行不接受，队列排空后结束 | **PASS** | 代码：`line-parser.mjs:22` 置 done，`:17` 之后行返回 ignored；`loop.mjs:216-220` 置 sawDone，`:277` 遇 `parser.done` 立刻停止读流，`:285-287` 关队列并等 dispatcher 排空，`:298` 才 break；`:288` closeIterator。实测：`test/brain-loop.test.mjs:62-80` 断言 generator 被提前 return（finally 执行）；本轮 `:135-155` 同 chunk + 后续 chunk 的 click 均未执行且 plan 只调 1 次；`:157-172` 无尾换行的 `done` 在流结束 flush 后生效；`:477-490` done 到达但已排队命令的 gate 未决时 runTask 仍等待并发完该命令（reason=done, 命令 status ok）；`:530-543` done 后排队 gate 未决时 abort 返回 aborted。 |
| 4 | rejected 跳过本回复剩余行，下一轮可恢复 | **PASS** | 代码：`line-parser.mjs:21` 置 rejected，`:18` 之后行 ignored；`loop.mjs:203-207` rejected 进 history（`Rejected: ...`），`:243` 的 sawAction 不置，`:299` 因 sawRejected 进入下一轮。实测：`test/brain-loop.test.mjs:82-101` 2 轮恢复；本轮 `:174-196` 越界 click 后的 `done` 与 `click` 都不执行、第 2 轮 history 含 Rejected 并 done，gate 只看到 `move 1 1`；`:198-206` 只有 rejected 的轮次受 maxTurns 限制，turns=3、reason=max-turns。 |
| 5 | 安全门先行、并行；deny/confirm/异常失败关闭；元命令不过门 | **PASS** | 代码：`loop.mjs:244-248` 行到即 `gateObj.assess`（Promise），`:132-146` deny 不 dispatch 并写 history，`:148-164` confirm 只有明确 `true` 才放行，无 confirm 函数/返回非 true/抛错 → `confirm-required` + history，`:165-172` 只有通过后才 dispatch；`:13-18` 未知 verdict → deny，`:135-138` gate reject → deny；`gate.mjs:24-39` createGate 异常/非法 → deny。实测：本轮 `:291-310` 覆盖 undefined/null/maybe/大小写/字符串/同步抛错/async reject/deny 共 8 种，全部 0 执行且 status=denied、history 含 Safety gate denied；`:312-336` 覆盖无 confirm 函数、false、throw、字符串 `'true'` 均不执行且 confirm 只对 confirm verdict 调用，`true` 时执行并收到 cmd/decision/ctx；`:338-345` createGate 同；`:492-518` gate 并行。既有 `test/brain-loop.test.mjs:103-168`、`test/brain-gate.test.mjs:5-31` 通过。状态探针 `/tmp/nico-p1-r2-status-probe.mjs`：confirm-required 与 denied 记录 `dispatch`/`settled` 均为 undefined（符合 §4 第 79 行）；say/note/task 的 status=meta 且不调用 gate（`:208-241`、`:227-241` 验证 gateCalls=0）。 |
| 6 | 可取消：AbortSignal 立即停止流消费、等待中的 gate/confirm/execute 与后续规划 | **PASS** | 代码：`loop.mjs:20-37` stream 的 next 与 abort race；`:51-60` 通用 withAbort race；`:132` gate、`:152` confirm、`:170` execute、`:287` dispatcher 全部 race；`:104` gate/confirm 上下文与 `:170` execute 上下文均含同一个 signal；`:96-97` 每轮起点检查 aborted；`:296` aborted 终态优先。独立实测（`/tmp/nico-p1-r2-loop.test.mjs`）：`:347-363` never-settling gate → 600ms 内返回 aborted、gate signal===ac.signal、0 dispatch；`:365-380` never-settling confirm → 同样；`:382-399` 忽视 signal 的 execute → 及时返回 aborted，命令 status=aborted，exec signal===ac.signal；`:401-415` plan 停在 next → 及时 aborted，plan 收到 signal；`:417-426` pre-aborted → plan/exec 0 次；`:428-442` abort 后迟到的 gate allow 不 dispatch；`:530-543` done 已见仍可 abort。仓库 `test/brain-fixes.test.mjs:17-80` 四项也通过。abort 探针 5/5 轮返回时命令状态都为 aborted。 |
| 7 | 有界：maxTurns 达上限返回 max-turns；无 done 无动作返回 no-progress；纯元命令不加轮 | **PASS** | 代码：`loop.mjs:95` `for (turn=1; turn<=maxTurns; turn++)`、`:300` max-turns、`:302` 兜底；`:107` sawAction 只在 `:243` 的物理/视觉命令分支置 true，say/note/task 在 `:222-240` 就 continue（旧报告 N2 已修），`:299` 检查 `!sawAction && !sawRejected`。实测：本轮 `:208-225` 纯 say/note/task → `no-progress`、turns=1、plan/gate/execute 各 0/0/0 调用；`:227-241` meta+done → done 且 gate 0 次；`:243-251` 默认 maxTurns=12（12 次 plan、12 次 execute）；`:253-262` 最后一轮才 done 仍报 done，最后一轮空转报 no-progress；`:520-528` 空流 no-progress 且仅 1 次 plan；`:198-206` 只有 rejected 的轮次也受 maxTurns 界；`test/brain-loop.test.mjs:222-241` 通过。 |
| 8 | 每轮重新取最新 frame / elements / history | **PASS** | 代码：`loop.mjs:104` turnContext 用当前快照，`:255` plan 收到当前 frame/elements/history.slice()，`:181-187` execute 结果更新 currentFrame/currentElements 并写 history（`:297` 写 assistant turn 文本）；`:170` execute 收到当前 frame。实测：本轮 `/tmp/nico-p1-r2-loop.test.mjs:264-289` 第 2 轮 plan 收到 frame2、elements2，并且 history 中有第 1 轮的 assistant/tool 条目，gate 看到 el=1 后 el=2；`test/brain-loop.test.mjs:170-206` 覆盖新帧与 executor error 进 history。 |
| 9 | 语法（§3）：全部 P1 动词、容错、越界 rejected、元素存在且 enabled | **PASS** | 语法实现 `lib/brain/grammar.mjs:127-305`（`VERBS` `:19-23`、容错 `:29-47`、字符串 `:185-205`、坐标动词语法 `:209-304`）；元素分支 `:143-179` 先查表/存在/enabled（`:144-151`），无表或不存在 rejected。本轮 `/tmp/nico-p1-r2-grammar-instant.test.mjs:53-61` 逐一合法用例覆盖 20 个动词；`:11-34` 覆盖 5 个元素动词的 disabled 校验与 id 合法性；`:36-50` 覆盖边界含 `copy`/`inspect` 右下界；`:63-67` 覆盖畸形 rejected 与散文 null；`:69-88` LineParser 对所有切分点（含 `\r\n`、引号、括号）等价、`after-done`/`after-rejected` 不泄漏。仓库 `test/brain-grammar.test.mjs`、`test/brain-line-parser.test.mjs`、`test/brain-fixes.test.mjs:92-103` 通过。 |
| 10 | 即时命令零模型，含「再滚一点」；整句锚定不误伤 | **PASS** | 代码：`lib/brain/instant.mjs:1-4` 只 import `grammar.mjs` 的 `parseKeyCombo`，无任何模型/网络/fetch 依赖，`matchInstant` 是同步纯函数；`:17-24` 中英滚动、`:47-50` again/再来（需要 last）、`:52-61` 再滚一点、`:63-74` 按键、`:76-89` open/type；`:15` 与 `:26-28` 整句锚定/标点归一。本轮 `/tmp/nico-p1-r2-grammar-instant.test.mjs:90-123` 覆盖滚/滚到顶底/再滚/按键/打开/输入/again 并断言返回 action；`:111-116` 多步附加语返回 null。仓库 `test/brain-instant.test.mjs:5-43` 通过。 |
| 11 | SSE 解析边界 | **PASS** | 代码：`lib/brain/openai-stream.mjs:9-61` 为完整 SSE 事件状态机（LF/CRLF/CR，空行派发，多 data 行以 LF 连接，comment/id/retry 忽略，EOF flush）；`:63-82` 解析 `[DONE]`、error、malformed 抛错、忽略 reasoning；`:84-143` fetch 请求、非 2xx 带 status、无 body、abort 检查、releaseLock。本轮 `/tmp/nico-p1-r2-sse.test.mjs` 13 项通过：`:22-33` 每个字符切分点结果一致（含 CRLF、event 字段、多 data 行、UTF-8 中文 emoji）、`:35-44` CR/LF 跨 chunk、`:46-58` 多 data 行/空 data/注释/id/retry、`:60-70` 逐字节 UTF-8、`:72-93` HTTP SSE 未结束即 yield、`:95-109` 请求体/URL/headers/extra/注入 fetch、`:111-116` 配置/HTTP 错误/无 body、`:118-123` abort、`:125-131` JSON error、`:133-137` malformed、`:139-148` EOF 截断 JSON 抛错 / 无尾空行 [DONE] 在 EOF 可用。仓库 `test/brain-openai-stream.test.mjs:15-79`、`test/brain-sse-edge.test.mjs:26-60`、`test/brain-integration.test.mjs:8-58` 均通过。 |
| 12 | 六时钟每条命令记录并落 JSONL | **PASS** | 代码：`loop.mjs:210-213` 建 timing（observed/lineStart/lineDone/queued），`:244` gateStart，`:139` gateDone，`:166` dispatch，`:178-180` settled/status/summary，`:316-322` 有 logPath 时 mkdir + append JSONL。本轮 `/tmp/nico-p1-r2-loop.test.mjs:444-458` 用注入 now 验证 8 个时间字段均为 number 且 lineStart ≤ lineDone ≤ queued ≤ gateStart ≤ gateDone ≤ dispatch ≤ settled，并验证嵌套目录自动创建/文件仅 1 行且 reason/ok 正确；仓库 `test/brain-loop.test.mjs:243-264` 通过。状态探针证实 denied/confirm-required 无 dispatch/settled。 |
| 13 | `node --test` 全过 | **PASS** | `node --test`：tests 200 / pass 200 / fail 0 / duration_ms 7492.313917 / exit 0，日志 `/tmp/p1-round2-node-test.log`。`node --test test/brain-*.test.mjs`：tests 57 / pass 57 / fail 0 / duration_ms 315.966625，10 个 brain 测试文件。 |
| 14 | 用户约束（按住右⌘说话、松开提交；不常驻监听、不说中执行）与 P1 交付范围 | **PASS（仅回归范围）** | 本轮 `git status --short` 没有已跟踪文件改动，`git diff --stat` 为空：`lib/voice.mjs`、`lib/recorder.mjs`、`lib/early.mjs` 等未改；`grep -rn 'brain/' lib bin scripts` 除 `lib/brain/` 自身外无引用，确认未做 P3 接入。`node --test test/voice-command-release.test.mjs test/voice-preview.test.mjs`：5/5 pass（`lib/voice.mjs:71,88,104` 仍是等 right-⌘ release 后执行）。全量 200 项亦包含 handsfree / voice-early 等既有测试。P3 的实际接入不在本轮范围。 |
| 15 | 旧报告判定待核实、§8 独立验收 | **PASS** | 本轮由 lead 重新委派的无上下文 subagent 执行，未参与实现；上一轮报告仅用于定位 B1–B3。所有独立测试在 `/tmp`，不修改实现/既有测试。 |

## 实际执行的命令与结果

环境：macOS，Node `v25.5.0`，仓库 `/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`，工作树未提交。

| 命令 | 结果 | 日志 |
|---|---|---|
| `node --test` | **tests 200 / pass 200 / fail 0**，exit 0，duration_ms 7492.313917 | `/tmp/p1-round2-node-test.log` |
| `node --test test/brain-*.test.mjs` | **tests 57 / pass 57 / fail 0**，10 个 brain 测试文件 | `/tmp/p1-r2-brain-only.log` |
| `node --test test/voice-command-release.test.mjs test/voice-preview.test.mjs` | **tests 5 / pass 5 / fail 0** | `/tmp/p1-r2-voice.log` |
| `node --test --test-reporter=spec /tmp/nico-p1-r2-loop.test.mjs` | **tests 29 / pass 29 / fail 0** | `/tmp/p1-r2-loop-tests.log` |
| `node --test --test-reporter=spec /tmp/nico-p1-r2-grammar-instant.test.mjs` | **tests 9 / pass 9 / fail 0** | `/tmp/p1-r2-grammar-tests.log` |
| `node --test --test-reporter=spec /tmp/nico-p1-r2-sse.test.mjs` | **tests 13 / pass 13 / fail 0**（含 1 项 PROBE，它断言当前行为并在日志打印） | `/tmp/p1-r2-sse-tests.log` |
| `node /tmp/nico-p1-r2-abort-probe.mjs` | 5/5 次：abort 返回瞬间 3 命令全部 `aborted`、执行 0 次、reason=aborted | 终端输出 |
| `node /tmp/nico-p1-r2-status-probe.mjs` | confirm-required/denied 无 dispatch/settled；return 无 nested `log` key | 终端输出 |

## 独立对抗测试文件（全部 /tmp，绝对路径 import）

- `/tmp/nico-p1-r2-loop.test.mjs`（29 项）：流式早派发（拆 chunk）、gate 先于后一 chunk、gate 并行/乱序 resolve、严格串行、随机 chunk 切分（60 轮）、done 即止（同 chunk/后续 chunk/无换行 flush/done 后等待排队命令）、rejected 与下一轮恢复、纯元命令、maxTurns（3/默认 12/最后一轮 done/最后一轮空转）、新 frame/elements/history、gate 失败关闭（8 种）、confirm 4 种非 true 与 true、abort 五类等待（gate/confirm/execute/plan/迟到 gate）、pre-aborted、done 后 abort、空流、错误 plan、六时钟/JSONL。
- `/tmp/nico-p1-r2-grammar-instant.test.mjs`（9 项）：5 个元素动词 × 禁用元素、4 种表形态、element id 合法性、坐标边界（含 copy/inspect）、20 个动词的合法样例、畸形 rejected/散文 null、LineParser 所有切分点、LineParser 状态隔离、即时口令命中与多步不误伤。
- `/tmp/nico-p1-r2-sse.test.mjs`（13 项）：SSE 每个切分点等价、CR/LF/CRLF、多 data 行/空 data、注释/id/retry、UTF-8 逐字节、HTTP 未结束即 yield、请求格式/注入 fetch、非 2xx/缺配置/无 body、abort、JSON error、malformed、EOF 截断 JSON、无尾空行 [DONE]。文件末尾 `PROBE: event:error with JSON that has no error field` 用于记录非阻断缺口。

## 非阻断问题与未覆盖 / 风险

以下各项均不影响 §7 的 P1 判据，也不改变上面的 PASS 结论；记录以备 P3 接线时处理。

1. **SSE `event: error` 的 JSON 数据若不是 `{"error": ...}` 形状，仍会被静默忽略。** `/tmp/nico-p1-r2-sse.test.mjs:150-158` 的 PROBE 输出为 `threw=false got=["after"]`。`lib/brain/openai-stream.mjs:63-81` 只对非 JSON 的 `event:error` 抛错；JSON 解析成功后只检查 `obj.error` 或 `choices`。这是上一轮 SSE 边界修复后的残留窄口，建议以后在 `event === 'error'` 且未识别出 error 时也抛错。
2. **SSE 在无 `[DONE]` 的正常 EOF 上会当成功结束。** 仓库 `test/brain-sse-edge.test.mjs:50-54` 明确把该行为当预期（“正常 stream ending without [DONE] still yields its content”）。若网络在事件边界处被截断，已到达的合法命令仍会执行；现在 EOF 半截 JSON 已改为抛错（本轮 `:139-148` 验证），但“无 [DONE] 且无 half-event 的截断”无法识别。属残余风险，不是 §7 判据。
3. **`lib/brain/prompt.mjs:48-54` 只给出 frame 尺寸文本（`Screenshot: WxH pixels, origin top-left.`），没有计划任务 6 字面说的「图片块占位描述」，也没有读 `frame.jpeg`。** 计划本身把多模态映射留给 P3，因此记为部分达成/非阻断。
4. **logPath 默认 null，不提供设计 §4 所写的 `~/.dsh/nico/tasks.jsonl` 默认路径**（`lib/brain/loop.mjs:65`、`:316-321`）。P1 计划只要求「若提供 logPath 追加一行 JSON」；P3 接线者必须在调用处传默认路径，否则无任务日志。
5. **abort 后 iterator 的清理是 fire-and-forget**（`lib/brain/loop.mjs:39-44`、`:288`）。本轮已验证 runTask 会立即返回，且 signal 已传入 plan/gate/confirm/execute（`loop.mjs:104`、`:170`，测试断言 signal 同一对象）；但 async generator 若正卡在一个永不 settle 的 `await` 上，其 `finally` 需等该 await settle 才运行。要真正释放每次流资源，仍需被调方配合 signal。
6. **API/口径小差异**：`runTask` 返回 `{...log}`，没有计划第 66 行字面列出的 nested `log` 字段（探针 `hasLogKey false`；所有实质字段扁平存在，`loop.mjs:78-81,323`）；`double X Y` 归一为 `{verb:'click', count:2}` 而非字面 `verb:'double'`（`grammar.mjs:226-229`，既有测试与实现一致，设计表把它当别名）；这些未观察到对行为或测试的影响。
7. **未覆盖（按阶段范围，不是失败）**：P1 只交付纯 Node 核心与假模型/假执行器。真实语音接入、实际请求数为 0 的证明、松键后首行早于真规划流结束的端到端、即时命令在 voice 路径上走统一安全门（`matchInstant` → gate → execute）、真实 macOS 执行器、默认墙钟/默认日志路径均未在 P1 验证（属 P2/P3/P4）。本轮能证明的是 `matchInstant` 是同步纯函数、无任何模型/网络模块 import，且管线各组件假模型下满足不变量。
8. **未验证到的极端细节**：`inspect` / `copy` 的 region 真实执行语义属 P2 执行器，本轮只验证了它们的语法边界。`enabled` 缺省的元素按计划字面（只有 `enabled===false` 拒绝）接受，若未来认为缺省应拒绝，需同时改文档与测试。

## 工作区和文档状态

- 复核期间 `lib/brain/*.mjs` 与 `test/brain-*.test.mjs` 的 mtime 均早于本轮开始；12:04 的 sha256 快照与收尾快照一致，未观察到实现变更（文件哈希见验收者侧终端记录）。
- `git diff --stat` 为空，未跟踪文件仍只有设计/计划文档、上一轮报告、`lib/brain/` 与 10 个 brain 测试文件；本轮新增本报告后，`git status --short` 多出 `docs/plans/2026-12-22-p1-acceptance-round2.md`。
- 全量 200 项 = 既有 143 项 + brain 57 项（10 个文件）；上一轮报告中的 186/43 是修复前基线，本轮重新实测。
