# P4 独立验收报告（第二轮，2026-12-22）

- 验收者：全新无上下文子 Agent `p4-reaccept`（由 lead 委托，非 fork；独立于实现者，未参与实现）
- 仓库：`/Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico`（当前工作区）
- 验收对象：`lib/brain/decider.mjs`、`lib/brain/replay.mjs`、`lib/brain/runner.mjs`、`lib/brain/model.mjs`（reasoningEffort 透传）、`bin/nico.js`（replay/bench）、`lib/config.mjs`、`lib/index.js`、README、`test/brain-p4.test.mjs`
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §1–§6、§7 P4 行、§8、§10；`docs/plans/2026-12-22-nico-freefall.md` P4 段；lead 的本轮交付范围。
- **总结论：PASS WITH ISSUES，无阻断项。** 上一轮 B1、B2 均已独立动态复验为已修复；全量 `node --test` 240/240 通过；P4 的核心判据（点击类命令等待安全判定且有记录、replay 打印六时钟表）通过。剩余问题均为非阻断（§3）。

## 1. 上一轮阻断项复验

### B1 — 已修复（PASS）：返回 cleanup 与 ctx.effect 都能关闭 runner，cleanup 不抛错，原有清理仍执行

**代码复核**

- `lib/index.js:205` 是 `export function apply(`，`lib/index.js:235` 是 `const start = async () =>`。
- 全文件仅有一处 `let brainRunner = null`：`lib/index.js:217`，位于 apply 作用域、start 之前（独立脚本数出 `let brainRunner` 行号列表为 `[217]`，`let brainRunner = null` 出现 1 次）。
- `lib/index.js:225` 的 `ctx.effect` lifetime disposer 与 `lib/index.js:492-494` 的返回 cleanup 均先调用 `Promise.resolve(brainRunner?.close?.()).catch(() => {})`，再把 `brainRunner = null`，最后才 `bubbleClose()`；close 的同步异常被 try 包住。

**独立动态复验（真实 lib/index.js，非抄文档）**

用 `node:module#registerHooks` 仅在内存中替换 `lib/voice.mjs`（记录构造参数/stop 的桩）、`lib/brain/model.mjs`（桩 planner）、`lib/brain/runner.mjs`（包装真实 `createBrainRunner`，只记录 opts 并把 `close` 计数一次）；`lib/index.js` 本体是真实文件。`HOME`/`NICO_HOME`/`NICO_RT_ROOT` 都指向 `/tmp/nico-p4-r2`，不读写用户配置；另用一个假 bubble 可执行文件观察原有 `bubbleClose` 清理（spawn 的进程在 stdin 收到 `{"op":"close"}` 后 EOF）。

```text
$ HOME=/tmp/nico-p4-r2/home NICO_HOME=/tmp/nico-p4-r2/nico-home NICO_RT_ROOT=/tmp/nico-p4-r2/rt NICO_FAKE_BUBBLE_LOG=... node /tmp/nico-p4-r2/run-cleanup.mjs returned 2>&1
RUNNER_OPTS {"modeType":"string","modeString":"background","isLiveRef":false,"getValue":null,"hasPlanner":"function","logPath":"/tmp/nico-p4-r2/home/.dsh/nico/tasks.jsonl"}
VOICE_BRAIN_RUN_TYPE function
RUNNER_CLOSE_BEFORE 0
RETURNED_CLEANUP_OK
VOICE_STOPPED true
RUNNER_CLOSE_AFTER 1
THREW none
```

假 bubble 日志依次收到 `state: idle` 后收到 `{"op":"close"}` 并 EOF（`BUBBLE_LOG_TAIL` 含该 close 行与 `END`），证明 `bubbleClose()` 仍被执行。

```text
$ ... node /tmp/nico-p4-r2/run-cleanup.mjs effect 2>&1
EFFECT_LABELS dsh-nico:lifetime, dsh-nico:volatile-update
EFFECT_DISPOSER_TYPE function
EFFECT_DISPOSER_OK
VOICE_STOPPED true
RUNNER_CLOSE_AFTER 1
THREW none
```

两条生命周期路径均：无异常 → `voice.stop()` → `brainRunner.close()` 被调用（计数 1）→ `brainRunner = null` → `bubbleClose()` 生效。B1 修复成立。

### B2 — 已修复（PASS）：Config volatile 叶子已解包，runner 收到字符串 mode；默认 drive；brain 注入 voice

**代码复核**

- `lib/config.mjs:29-30`：`brain.mode`（union，default ''，volatile）与 `brain.reasoningEffort`（string，default ''，volatile）；`lib/config.mjs:31` 是 `brain` 默认对象。
- `lib/index.js:294` 定义 `unwrap`（`.get()`）；`lib/index.js:362-366` 先用 `String(unwrap(config?.brain?.mode) || NICO_BRAIN_MODE || 'drive')` 得字符串 `brainMode`，用 `unwrap(config?.brain?.reasoningEffort)` 得 `brainEffort`，再传 `mode: brainMode` 给 `createBrainRunner`，传 `reasoningEffort: brainEffort` 给 `createPlannerForRoute`。
- `lib/brain/runner.mjs:40-42` 另有防御性解包（`options.mode` 带 `.get` 时取 `.get()`），随后才校验 `MODES.includes(mode)`。

**独立动态复验（真实 Config schema）**

```text
$ node /tmp/nico-p4-r2/run-validated.mjs
VALIDATED_MODE object get= background
VALIDATED_EFFORT object get= high
DEFAULT_MODE object get= ""
DEFAULT_EFFORT object get= ""
INVALID_MODE_REJECTED yes "$.brain.mode expected \"\" | \"background\" | \"drive\" | \"dry-run\" | \"guide\" but got \"bogus\""
REAL_RUNNER_WITH_LIVE_MODE function
[dsh-nico] brain: 已启用（流式规划 + 即时命令），模式 background
RUNNER_OPTS {"modeType":"string","modeString":"background","isLiveRef":false,"getValue":null,"hasPlanner":"function","logPath":"/tmp/nico-p4-r2/home/.dsh/nico/tasks.jsonl"}
PLANNER_OPTS {"reasoningEffort":"high","hasLlm":false}
VOICE_BRAIN_RUN_TYPE function
RETURNED_CLEANUP_OK
RUNNER_CLOSE_AFTER 1
```

即 `Config({ autoStart: true, brain: { mode: 'background', reasoningEffort: 'high' } })` 经过真实 `apply()` 后，传入 runner 的 `mode` 是字符串 `background`，`createPlannerForRoute` 收到 `reasoningEffort: 'high'`，`NicoVoice` 收到函数类型 `brainRun`（未回退 DSH）；返回 cleanup 成功并关闭 runner。

```text
$ node /tmp/nico-p4-r2/run-default.mjs
[dsh-nico] brain: 已启用（流式规划 + 即时命令），模式 drive
RUNNER_OPTS {"modeType":"string","modeString":"drive","isLiveRef":false,"getValue":null,"hasPlanner":"function","logPath":"/tmp/nico-p4-r2/home/.dsh/nico/tasks.jsonl"}
PLANNER_OPTS {"hasLlm":false}
VOICE_BRAIN_RUN_TYPE function
RETURNED_CLEANUP_OK
RUNNER_CLOSE_AFTER 1
```

默认 `Config({ autoStart: true })` → mode 为字符串 `drive`，brain 同样正常注入 voice。B2 修复成立。

## 2. 逐项验收结果

| # | 检查项 | 结果 | 证据摘要 |
|---|---|---|---|
| 1 | 用户约束：保留右⌘按住说话/松开提交，无常驻监听/说中执行 | PASS（静态） | `git diff lib/voice.mjs` 仅新增 brain 调用与 abort 接线；`lib/voice.mjs:287-301` 在 `_waitForCmdRelease()` 之后才调用 `_brainRun`；`lib/voice.mjs:91-92` down/up 设置/释放 `_cmdHeld`；`lib/config.mjs:16` 既有 `handsFree` 默认 false（不是本轮新增）；全量测试含 `voice-command-release.test.mjs`、`handsfree.test.mjs` 通过 |
| 2 | 全量 `node --test` | PASS | `ℹ tests 240` / `ℹ pass 240` / `ℹ fail 0` / `ℹ duration_ms 7980.79`；单跑 `node --test test/brain-p4.test.mjs` 为 6/6 通过 |
| 3 | 语法检查 bin/nico.js、lib/index.js、lib/config.mjs（及 P4 其它文件） | PASS | Node v25.5.0；`node --check` 对 bin/nico.js、lib/index.js、lib/config.mjs、lib/brain/{decider,replay,runner,model}.mjs、test/brain-p4.test.mjs 均退出 0（OK） |
| 4 | decider 启发式、注入判定器、失败回退 | PASS | `/tmp/nico-p4-r2/functional.mjs` 81 断言全过；`DECIDER_OK checks=15`（addressed/complete 基本用例、注入结果采用、注入抛错/畸形回退）；`lib/brain/decider.mjs:8-46` |
| 5 | 点击类命令等待安全判定且有记录 | PASS | 真实 runner + 60ms 异步 gate：`{"verb":"click",...,"gateStart":1.3,"gateDone":62.2,"verdict":"allow","dispatch":62.2,"settled":62.3,"status":"ok"}`；`gateDone-gateStart≥50ms`，`gateDone ≤ dispatch ≤ settled`；3 条物理命令都经过 gate，done 无 dispatch/settled；JSONL 落盘 |
| 6 | replay 打印六时钟表 | PASS | `NICO_TASKS_LOG=/tmp/nico-p4-r2/tasks-round2.jsonl node bin/nico.js replay 1` 输出 `observed lineStart lineDone queued gateStart gateDone dispatch settled` 表头（8 个时钟字段），click 行数值与 JSONL 一致；`replay 1`、`replay 点击登录按钮`、无参 `replay` 均退出 0；越界 `replay 2` 退出 1 |
| 7 | bench 汇总 | PASS | `node bin/nico.js bench` 输出 `runs: 1 ok: 1 avgElapsedMs: 62 ...` 及 click/press/type/done 的 n/ok/denied/confirm/avgLineToDispatchMs；缺失文件 `runs: 0` 退出 0；`commands: 5` 错形状不再崩（`summarizeBench` 用 `Array.isArray` 过滤） |
| 8 | replay/bench 选择器与坏日志稳健性 | PASS（有非阻断残留，见 §3） | 数字序号、任务文本、无参选择器；不存在的文件 replay 退出 1 有提示；坏 JSON 行被跳过；合法 JSON 的 `commands:5` 已不抛错（`lib/brain/replay.mjs:48`）；但 123/{} 这类标量仍被计入 runs（§3 N4） |
| 9 | 长尾逃生舱 | PASS | 16 条长尾短语 `isLongTailRequest===true`，6 条普通 UI 短语 false；长尾 `runner.run('用终端查看日志')` → `handled:false, reason:'long-tail'`，planner 调用 0、capture/elements/execute 计数 0、`runner.executor===null`；`按回车` 仍走 instant 且零模型（execute 1 次、capture 0） |
| 10 | P3 N1：已派发但 ok:false 后模型流出错不再回退 DSH | PASS | 假 planner yield `click 100 200` 后 throw + execute 返回 ok:false → `handled:true, ok:false, reason:'error'`，command 状态 error，execute 只调用 1 次；无任何命令即 throw → 仍 `handled:false`（`lib/brain/runner.mjs:127-136`） |
| 11 | `runner.close()` 本体与宿主接线 | PASS | 假 executor：`await runner.close()` 后 close 计数 1、`runner.executor===null`，二次 close 不再调用（`lib/brain/runner.mjs:148`）；宿主两条 cleanup 路径的 close 计数 1（§1 B1） |
| 12 | `Config` brain 叶子与 mode 默认值 | PASS | 真实 `Config`：`brain.mode` 是带 `.get()` 的对象，`get()` 为 `background`；`Config({})` 的 `get()` 为 `''` → index 解析成默认 `drive`；非法 mode 被 schema 拒绝并抛错；直接传 live reference 给真实 runner 不再抛错 |
| 13 | `brain.reasoningEffort` 透传到 planner HTTP 请求 | PASS | 真实 Config→真实 index→真实 `createPlannerForRoute`→真实 model→本地 HTTP：`INDEX_HTTP_REQUEST {"url":"/v1/chat/completions","model":"vision-test","reasoning_effort":"high","stream":true}`；不传时默认 `reasoning_effort:"none"`；直连 `createPlannerForRoute` 同样检查通过（`lib/brain/model.mjs:134-142`、`lib/brain/openai-stream.mjs:96`） |
| 14 | README brain 章节 | PASS（有文档偏差，见 §3） | `README.md:156-166` 存在，覆盖两条路径/开关/原生层/日志回放/安全/未实现；`brain.mode` 同义现已成立；但时钟列表漏了 `queued`，未写 `brain.reasoningEffort`、`NICO_TASKS_LOG` |
| 15 | `test/brain-p4.test.mjs` | PASS（测试缺口见 §3） | 6 个 test 全过；新增 live-ref mode、坏 commands 形状、index 声明 scope 的源码断言；但 cleanup 仍是源码字符串断言（非动态），未覆盖 effect 路径、config 端到端、CLI、reasoningEffort |
| 16 | 无上下文独立验收约束 | PASS | 本报告由独立子 Agent `p4-reaccept` 编写（非 fork，不继承实现上下文）；实现者未参与本报告结论 |

### 2.1 关键输出摘要（补充）

- 全量测试：`node --test 2>&1 | tail -25` → `tests 240 / pass 240 / fail 0 / cancelled 0 / skipped 0 / todo 0 / duration_ms 7980.788458`。
- 功能脚本：`node /tmp/nico-p4-r2/functional.mjs` → `DECIDER_OK checks=15`、`REPLAY_BENCH_OK checks=48`、`ANYACTED_OK checks=52`、`LONGTAIL_OK checks=76`、`CLOSE_OK checks=81`、`ALL_FUNCTIONAL_OK checks=81`。
- 点击日志：`observed:1797917778016`（绝对 epoch ms）、`lineStart:0.8`、`lineDone:1.3`、`queued:1.3`、`gateStart:1.3`、`gateDone:62.2`、`dispatch:62.2`、`settled:62.3`、`verdict:'allow'`、`status:'ok'`。
- reasoningEffort：`CFG_EFFORT_UNWRAPPED "high"` → `REQUEST_WITH_CONFIG_EFFORT {... "reasoning_effort":"high" ...}` → `REQUEST_DEFAULT_EFFORT {... "reasoning_effort":"none" ...}` → `REASONING_EFFORT_HTTP_OK requests=2`；另有 `INDEX_TO_HTTP_REASONING_OK`。

## 3. 非阻断问题

1. **N1（既有，P1 起）`observed` 不是相对任务起点的毫秒**：`lib/brain/loop.mjs:212` 取 `currentFrame?.t`，而帧时间来自 `lib/brain/executor.mjs:170` 的 `Date.now()`；实测 click 的 `observed=1797917778016`，同一行其它时钟是 0.8–62.3ms。违反设计 §4「相对任务起点的毫秒」口径，replay 表两套时基并列易误读；不影响 P4「打印六时钟表」的判据。
2. **N2 `addressedHeuristic` 对部分针对 Nico 的问句误判为 false，且 `isAddressed` 无生产调用方**：`addressedHeuristic('你能帮我打开 Safari 吗？')` 与 `addressedHeuristic('把其他窗口关掉可以吗？')` 均为 `{addressed:false,confidence:'low',reason:'seems addressed to someone else'}`（`lib/brain/decider.mjs:6,14` 的 `^(你|您)` 与 `他` 规则命中问句）；`grep -RIn isAddressed lib bin test` 只在 `decider.mjs:32` 定义与 `test/brain-p4.test.mjs:18` 测试出现，runner 只消费 `isComplete`。按计划 P4 只要求 runner 调用 isComplete，不阻断。
3. **N3 长尾正则边界误判**：`isLongTailRequest('在文档里输入 git')===true`（普通输入文本被 `git\b` 捕获，会回退 DSH）；`isLongTailRequest('open the terminal and run ls')===false`、`isLongTailRequest('这个脚本什么意思')===false`（漏判）。正则见 `lib/brain/runner.mjs:16`。功能覆盖满足本轮要求，属启发式精度问题。
4. **N4 bench 仍会把合法 JSON 的标量/空对象当日志任务计数**：在正常日志后追加 `{"task":"junk","commands":5}`、`123`、`{}` 后，`node bin/nico.js bench` 输出 `runs: 4`（应为 1 条有效任务），`avgElapsedMs` 也被稀释；`commands:5` 已不再抛错且 replay 正确过滤，但 `summarizeBench`（`lib/brain/replay.mjs:45-48`）没有 entry 形状校验。
5. **N5 NICO_HOME / NICO_TASKS_LOG 路径语义不一致**：`lib/brain/runner.mjs:45` 默认把 `NICO_HOME` 当 home 拼 `/.dsh/nico/tasks.jsonl`，而 `lib/paths.mjs:6` 与 `README.md:172` 把 `NICO_HOME` 当 `~/.dsh/nico` 状态根；`lib/index.js:366` 用 `join(homedir(), '.dsh', 'nico', 'tasks.jsonl')` 忽略 `NICO_HOME`（实测 harness 中 `NICO_HOME=/tmp/nico-p4-r2/nico-home` 而 runner logPath 仍是 `/tmp/nico-p4-r2/home/.dsh/nico/tasks.jsonl`）；`bin/nico.js:119,129` 只认 `NICO_TASKS_LOG`/homedir；写日志的 runner 不认 `NICO_TASKS_LOG`。
6. **N6 README 文档偏差**：`README.md:164` 的时钟列表漏 `queued`（代码 `lib/brain/replay.mjs:13` 有 8 个）；README 未写 `brain.reasoningEffort`、`NICO_TASKS_LOG`。`README.md:162` 的 `brain.mode` 同义现已有效。
7. **N7 `brain.reasoningEffort` 只对能解析出 HTTP 端点的 OpenAI 兼容 planner 生效**：`createHostPlanner`（`lib/brain/model.mjs:106-130`）不接受 `reasoningEffort`；走 `ctx.llm.stream` 宿主 planner 时该设置被忽略。本轮只按 lead 要求验证了 HTTP 请求字段透传。
8. **N8 设计 §7 P4 行列出的「设置页、权限引导」仍缺**：`lib/config.mjs` 只提供可由宿主读写的 volatile 叶子，未新增设置 GUI 字段；`client.js` 无 brain 设置项；实现计划也写明「未做：设置 GUI 字段」。按 lead 本轮给定的交付范围未列为阻断，但若按设计 §7 字面验收，这是范围缺口。
9. **N9 自动化测试仍有缺口**：`test/brain-p4.test.mjs:78-90` 的 cleanup 测试只是源码字符串断言，非动态执行；没有 effect lifetime 清理、Config→index 接线、CLI 入口、reasoningEffort 透传的自动化测试。独立 harness 已覆盖，但后续改动可能回归。

## 4. 未覆盖 / 风险

- 按约束未做真机键盘/鼠标/TCC 冒烟，未启动 daemon，未修改用户配置；未做真实 cordis 宿主的加载/卸载端到端（用 `node:module#registerHooks` 内存打桩 + 真实 index.js 本体 + 真实 Config 验证接线）。
- 未用真实视觉模型，HTTP 透传用本地 `node:http` 假 SSE 服务验证；`~/.dsh/nico/tasks.jsonl` 当前不存在（`ls` 确认），无法读真实任务日志，replay/bench 使用真实 `runTask` 在 `/tmp` 生成的 JSONL 验证。
- 原生执行器真机行为未在本轮复验（属 P2）；本轮 `runner.close` 用假 executor 计数 + 宿主包装器验证。
- 设置页 GUI 字段与权限引导（设计 §7 P4 行原有文字）未实现也未验收，详见 §3 N8；`brain.reasoningEffort` 在 host planner 路径不生效（§3 N7）。
- 本轮真实 `apply()` 的 harness 只覆盖 start 成功后 cleanup/effect 路径；未验证 start 中途失败、重复 apply 的 `live` 去重路径。
- `close()` 在 cleanup 里是被 `Promise.resolve(...).catch()` 触发、未被 await 的（cleanup 是同步函数）；只验证到 close 被调用，未验证真实 executor 慢关闭时宿主是否会等待子进程退出。

## 5. 复验方法与脚本位置

临时脚本（均在 `/tmp/nico-p4-r2`，不在仓库内）：`hooks.mjs`（voice/model/runner 内存打桩与真实 runner 包装）、`run-cleanup.mjs`（returned cleanup / effect 两条路径 + 假 bubble）、`run-validated.mjs`、`run-default.mjs`、`run-index-http.mjs`、`reasoning-http.mjs`、`functional.mjs`、`rt/bubble`（假 bubble）。关键命令：

```text
node --test                                   # 240/240 pass
node --check <各 P4 文件>                       # 全部 OK
node /tmp/nico-p4-r2/functional.mjs            # 81 断言全过
node /tmp/nico-p4-r2/run-cleanup.mjs returned  # RETURNED_CLEANUP_OK / RUNNER_CLOSE_AFTER 1
node /tmp/nico-p4-r2/run-cleanup.mjs effect    # EFFECT_DISPOSER_OK / RUNNER_CLOSE_AFTER 1
node /tmp/nico-p4-r2/run-validated.mjs         # 模式 background / reasoningEffort high / brainRun function
node /tmp/nico-p4-r2/run-default.mjs           # 模式 drive
node /tmp/nico-p4-r2/run-index-http.mjs        # INDEX_TO_HTTP_REASONING_OK
node /tmp/nico-p4-r2/reasoning-http.mjs        # REASONING_EFFORT_HTTP_OK
NICO_TASKS_LOG=/tmp/nico-p4-r2/tasks-round2.jsonl node bin/nico.js replay 1
NICO_TASKS_LOG=/tmp/nico-p4-r2/tasks-round2.jsonl node bin/nico.js bench
```

本轮除本报告外未修改仓库内任何实现、测试或文档；旧报告 `docs/plans/2026-12-22-p4-acceptance.md` 仅作为待核实旧证据，未采信其自我声明。