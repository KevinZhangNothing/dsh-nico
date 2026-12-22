# P2 原生执行层独立复验报告（第四轮）

- 日期：2026-12-22
- 验收者：全新无上下文 subagent `p2-reaccept4`（未参与实现；只依据设计文档、实现计划、仓库与可运行命令）
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §5 / §7 P2 行 / §8 / §10；`docs/plans/2026-12-22-nico-freefall.md` P2 段；旧报告 `2026-12-22-p2-acceptance.md`、`…-round2.md`、`…-round3.md` 仅作待核实旧证据。
- 范围：`native/executor/NicoExec.swift`、`scripts/build-executor.mjs`、`scripts/fake-executor.mjs`、`lib/brain/executor.mjs` 及其测试（`test/brain-executor.test.mjs`、`test/brain-executor-integration.test.mjs`）。未接 voice（P3）与 DSH 逃生舱（P4）。
- 被测源码：`NicoExec.swift` 828 行，SHA-256 `897d5dec7b1a177cc3a9f257e6772989e234a697039f937bd426997d37317279`；`lib/brain/executor.mjs` 235 行，`38c9d5016642ade70ba70ad5977cc0d39d72718688910708d753c134c0451ab4`；`scripts/build-executor.mjs` 29 行，`dab8fafe4d5ebab294a961e2ab783c3b835591cef4b69a6e89b926d980dba94b`；`scripts/fake-executor.mjs` 44 行，`d189a68e057072303aac35ce10a5e36aa2b3f859f02fab5fb0b55feea014c187`；`test/brain-executor.test.mjs` 273 行，`f60e454f39a249ae4bde1a50b23569c8ac647a7cade7ecb183978ef492d58e71`；`test/brain-executor-integration.test.mjs` 68 行，`a9c86d608f22e6a68b3f5b5ef25ce5cfa7ed458b7480af5f2ff5b04db7b3f376`；`native/executor/nico-exec` 192,984 bytes，`328cad04f0f3b4216ada85f6d85c8f3f490225157b2345cf528d6d4f5f2011d8`。
- 验收期间未修改实现、测试或既有文档；唯一写入仓库的是本报告（`package.json` 的 M 状态验收开始前即存在，未触碰）。指定的 `--force` 重建重写了 helper 二进制（内容 SHA-256 与验收开始前一致）；验收前后 6 个源文件 + 二进制的哈希逐一相同（`hashes-before.txt` vs `hashes-after.txt`，`SOURCES_UNCHANGED`）。
- 证据目录：`/tmp/nico-p2-reaccept4.0fLeYu/`（`build.log`、`node-test.log`、`concurrent-capture.{mjs,log}`、`targeted-bridge.{mjs,log}`、`blocker.log`、`modes-real.{mjs,log}`、`smoke-round4.mjs`、`smoke-round4.log`（首跑）、`smoke-round4-run2.log`、`smoke-summary-run2.json`、`smoke-offscreen.{mjs,log}`、`offscreen-summary.json`、`axprobe.swift`/`axprobe`、各次临时文本）。

## 总体结论：PASS WITH ISSUES

**无阻断项。** 上一轮的两个阻断项都已修复并经独立复验通过：

1. **B1'（跨 helper 并发 capture）— 已修**：capture 改走 `/usr/sbin/screencapture` CLI（`NicoExec.swift:254-282`，调用在 :260），两个独立 executor（pid 82099/82100 两个不同 helper 进程）并发 capture 连续 5 轮全部成功，且串行跨进程、同一 helper 连拍、错峰发起全部成功（`concurrent-capture.log`）；总耗时 3.74s，无 12s 超时。
2. **B2'（硬阻塞 helper 超时后桥不可用）— 已修**：桥在请求超时时把 `child` 置 null、`SIGKILL` 旧 helper、`failAll` 并以 `EXECUTOR_TIMEOUT` reject（`executor.mjs:122-141`）；超时后 `exec.child === null`，旧 pid 在 21-22ms 内死亡，下一次 `status()` 用新 pid 成功，连续两轮均恢复。
3. **click #N 回退可见范围检查 — 已加且有效**：真实 TextEdit 中一个中心在屏幕外的 AXTextArea `click #10` 被拒（`ok:false`，`AXPress failed and the element centre is off-screen (no click attempted)`），AX 文本与文件均未变化；可见 AXScrollArea `click #3` 仍走 drive 回退成功（`NicoExec.swift:665-687`）。
4. **有界 TextEdit 真机冒烟 68/68 PASS**（`smoke-summary-run2.json`）：过期 frame 拒绝且 AX 全文/文件哈希零变化 → focus #10 → 立即 type（含中文）→ 三段 type → Return → Cmd+S 文件读回（4 个 marker 逐字、stale marker 不存在、初始 19732 字完整保留）→ scroll 到底（滚动条 1）→ 可见元素 click #3 → Cmd+W 关窗 → pkill；每次动作前 16 次 `capture().app.bundleId === 'com.apple.TextEdit'` 断言全 PASS。
5. **指定构建 exit 0；全量 `node --test` 215/215 通过（0 fail / 0 skipped / 0 cancelled）**。

## 1. 指定构建与全量测试

```
$ node scripts/build-executor.mjs --force
[dsh-nico] built /Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico/native/executor/nico-exec
EXIT=0    real 2.56s   （build.log）
$ shasum -a 256 native/executor/nico-exec
328cad04f0f3b4216ada85f6d85c8f3f490225157b2345cf528d6d4f5f2011d8  （重建前=重建后）
```

```
$ timeout 300 node --test > node-test.log 2>&1
ℹ tests 215
ℹ suites 0
ℹ pass 215
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 7719.111291
EXIT=0
```

全量 215 项（比第三轮 214 多 1 项，新增 `test/brain-executor.test.mjs:245-273` 的硬阻塞 helper 用例）通过。与 executor 相关的覆盖：懒启动 :29-37、dry-run/guide :62-77、并发调用串行化 :89-101、abort :103-133、崩溃恢复 :135-151、expectedApp 守卫 :165-210、超时 :212-230、EACCES :232-243、硬阻塞 :245-273。测试绿不等于验收：以下独立脚本另行运行。

## 2. 针对性检查（/tmp 脚本）

### 2.1 多 helper 并发 capture（B1' 复验）— PASS

```
$ EV=/tmp/nico-p2-reaccept4.0fLeYu
$ EV=$EV /usr/bin/time -p timeout 30 node $EV/concurrent-capture.mjs
{"pids":{"a":82099,"b":82100},"distinct":true,"aChild":82099,"bChild":82100}
{"phase":"concurrent","round":1}
{"who":"concurrent-1-b","ok":true,"ms":278,"width":1512,"height":982,"scale":1,"app":"com.apple.finder"}
{"who":"concurrent-1-a","ok":true,"ms":295,...}
… 第 2-5 轮两端均 ok（201/228、204/222、206/224、208/209ms）
{"phase":"sequential","round":1..3}    a 后 b 全 ok（183-193ms）
{"phase":"same-helper","round":1..4}    单 helper 连拍 4 次全 ok（180-183ms）
{"phase":"stagger","round":1..2}        a 发起后 100ms 起 b，全 ok
{"fail":0}
real 3.74  EXIT=0
```

外层是 `timeout 30`；5 轮并发无一超时或失败，与 round3「一个成功、另一个 12s 超时并把后续拖死」的旧结果对照明显。静态：`captureMainDisplay` 调 `runProcess("/usr/sbin/screencapture", ["-x","-m","-t","png", tmp], timeoutSeconds: 8)`（`NicoExec.swift:224-243,254-282`），ImageIO/CGContext 降到逻辑像素并写 JPEG；不再调用 `SCScreenshotManager`。`withCaptureLock`/`syncAwait` 仍在源码但已无调用点（:30-42、:47-60，见 §5 N1）。

（说明：该脚本第一次启动时我漏传 EV 环境变量，在 import 阶段 TypeError 退出，未 spawn helper；补环境变量后重跑即上面结果。）

### 2.2 硬阻塞 helper 超时 → SIGKILL → 下一调用新 helper 成功（B2' 复验）— PASS

`targeted-bridge.mjs`：先用一个只快速回应 `status`、收到 `execute` 就 `Atomics.wait` 60s 的假 helper；`timeoutMs=300`，同一 executor 连续做两轮。

```
$ EV=$EV BLOCKER_LOG=$EV/blocker.log timeout 30 node $EV/targeted-bridge.mjs
INFO blocked-helper initial status {"pid":82217}
INFO cycle 1 {"dt":300,"code":"EXECUTOR_TIMEOUT","message":"native executor request timed out after 300ms (execute)","childAfterReject":null}
PASS blocked cycle 1: rejects EXECUTOR_TIMEOUT {"dt":300}
PASS blocked cycle 1: child cleared right after timeout reject
PASS blocked cycle 1: old helper pid 82217 killed {"deadMs":22}
INFO cycle 1 next status {"pid":82218,"accessibility":true}
PASS blocked cycle 1: next call after timeout succeeds
PASS blocked cycle 1: recovered via new helper pid {"old":82217,"new":82218}
PASS blocked cycle 1: child set to recovered helper
INFO cycle 2 {"dt":302,"code":"EXECUTOR_TIMEOUT",...}
PASS blocked cycle 2: old helper pid 82218 killed {"deadMs":21}
INFO cycle 2 next status {"pid":82219,"accessibility":true}
...
FAILS=0  EXIT=0
```

依据：`executor.mjs:122-141` 的超时分支删除 pending 项、`cleanup()`、构造带 `code='EXECUTOR_TIMEOUT'` 的 Error、`child = null`、`c.kill('SIGKILL')`、`failAll(e)`、重置 `queue`/`execQueue`，随后 reject；`c.on('error'/'exit')` 用 `if (child !== c) return` 忽略被替换旧 child（:89、:94）。另一轮「只丢一次回包、helper 仍活着」的超时恢复也由 `test/brain-executor.test.mjs:212-230` 覆盖并随全量测试通过。

### 2.3 spawn EACCES 后 child 清空、恢复 — PASS

同 `targeted-bridge.log`：

```
PASS eacces: first status rejects with EACCES  {"message":"spawn .../fake-exec EACCES","code":"EACCES"}
PASS eacces: child cleared after spawn error
INFO eacces recovery status {"accessibility":true,"screenRecording":true,"postEvents":true,"pid":82221}
PASS eacces: next call after chmod succeeds
PASS eacces: fresh child set after recovery
```

实现：`executor.mjs:85-92`（`error` 事件仅在 `child===c` 时清 child 并 failAll），下次 `ensureChild`（:52-61）重新 spawn；对应测试 `test/brain-executor.test.mjs:232-243`。

### 2.4 懒启动 / 构造后不 spawn — PASS

同一脚本用 `spawn` 注入计数包装真实 helper：

```
INFO lazy after 800ms {"spawns":0,"child":null,"childPid":null,"captureDirExists":false}
PASS lazy: construction + 800ms: no spawn
PASS lazy: construction + 800ms: child null
PASS lazy: construction + 800ms: captureDir absent
INFO lazy after first status {"spawns":1,"pid":82222,"childPid":82222,"spawnAtMs":802}
PASS lazy: first call spawns exactly one helper
PASS lazy: close clears child
```

`executor.mjs` 没有构造期 timer/capture：唯一 setTimeout 是请求超时（:123）与 close 杀进程（:220）；capture 只由显式 `capture()`（:167-171）或 OK 动作后刷新（:200-207）调用；`close()` 清 child 并 quit/500ms 后 SIGKILL（:211-223）。**桥层 PASS**；真实语音任务边界（松键前不抓屏、任务结束不再抓）要 P3 接入后才可端到端验。

### 2.5 模式（真实 helper）— PASS（范围见注）

```
$ EV=$EV timeout 30 node $EV/modes-real.mjs
INFO background click  {"ok":false,"summary":"coordinate click needs drive mode (background only does accessibility actions)"}
… move/scroll/type/press 均 ok:false 且 "needs drive mode" 或 "switch to drive mode"，hasFrame:false
PASS background no screenshots/frames created
INFO dry-run {"ok":true,"summary":"dry-run: type ","hasFrame":false}
PASS dry-run: echo-only ok without refresh / no capture dir created
INFO guide {"ok":true,"summary":"guide: type ","hasFrame":false}
PASS guide: echo-only ok without refresh / no capture dir created
INFO real capture app {"w":1512,"h":982,"scale":1,"app":{"bundleId":"com.apple.finder",...}}
INFO stale {"ok":false,"summary":"frontmost app changed since the frame was taken (expected com.example.not-frontmost, got com.apple.finder/访达); command skipped","dt":1,"hasFrame":false}
PASS real helper stale frame refused
PASS stale frame refusal short-circuits before wait {"dt":1}
PASS stale frame produces no refresh result
FAILS=0
```

- background：坐标 click/move/scroll/type/press 全被拒且无 refresh（`NicoExec.swift:695-730` 的 mode guard）；dry-run/guide 仅回显、无动作（:610-613，早于 expectedApp/scope 检查，因只回显可接受）；真实 helper 对伪 bundleId 的 frame 在 `wait` 前即拒（:625-631），1ms 返回，说明守卫在 verb 分派之前。drive 由 §3 真机冒烟覆盖。
- 注：background 的正向 AX 路径（click #N/AXPress、press #N、type #N 设值、focus #N）本轮**未真机**执行（本轮真机范围限定 TextEdit + drive），只有静态代码（:634-690）与单测/旧证据；`open` verb 也未真机测。

## 3. 有界 TextEdit 真机冒烟 — PASS（68/68）

只打开 `/tmp` 下唯一命名的临时文本文件（`open -a TextEdit <file>`，通过 shell），仅 drive 模式；未用 osascript/AppleScript 读窗口；只读 AX 核验用 /tmp 自编的 `axprobe`（AXUIElementCopyAttributeValue，只读）与 Node `fs` 读文件。每段动作前都调用真实 `capture()` 并断言 `app.bundleId === 'com.apple.TextEdit'`，不等即抛错停止；动作前 16 次断言全 PASS（`grep -c '^PASS BEFORE' smoke-round4-run2.log` = 16）。全部失败尝试也留在证据目录。

- 第二次（正式）文件：`/tmp/nico-p2-reaccept4.0fLeYu/nico-p2-reaccept4-round4-fe2388a9.txt`，nonce `fe2388a9`；初始 19732 字符 / 222 行 / sha `4b4dff8a…`；初始 AX 全文与文件逐字相等（`smoke-round4-run2.log:6`）。最终 19824 字符 / sha `dbf349a9947b90c2435b8e947641c5311f344e40b3b0133bb65acd72defec1f9`。
- 首跑（`smoke-round4.log`）67/68：唯一 FAIL 是验收脚本错误地把「Return 应在整份 AX 文本末尾追加换行」当预期（实际是光标处，即 `第三段` 后插一个 U+000A）；同轮文件读回与 AX 值一致、marker 与初始内容检查全 PASS。仅修改 /tmp 脚本断言为公共前缀/后缀比对（恰好 1 个 delta，charCode 10），重跑 68/68；实现/测试未动。两次日志都保留。

| 步骤 | 结果与证据（round2 日志） |
|---|---|
| 过期 frame（把 `frame.app.bundleId` 伪造成 `com.example.not-frontmost`）的 drive `type` | **PASS**：`ok:false, summary:"frontmost app changed since the frame was taken (expected com.example.not-frontmost, got com.apple.TextEdit/文本编辑); command skipped"`；无 refresh；AX 全文 19732 字符逐字不变；文件 sha 不变；stale marker 不在 AX 值中（:11-16）。 |
| `focus #N` | **PASS**：17 个元素中 AXTextArea #10（enabled，frame x=152,y=105,w=656,h=5515.5）；`focus #10` → `ok:true,"focused element #10"`，572ms，返回新 frame/elements（:17-22）。 |
| focus 后立即 type（含中文） | **PASS**：focus 结束→type dispatch 间隔 340ms（中间只有一次必须的 capture 断言和解析，无人工 sleep）；`typed 29 chars via clipboard paste fallback`；AX 19732→19761；包含 `R4FOCUS_fe2388a9_立即输入中文_一点验证`（:23-28）。 |
| 多段 type（3 个独立 type 命令，21/21/20 字符，含 \n 与中文） | **PASS**：三次都 `ok:true`，均走 clipboard paste fallback；AX 19823，含 `R4SEG_A/B/C_fe2388a9` 三个 marker（:29-42）。 |
| `press Return` | **PASS**：`ok:true,"pressed Return"`；公共前后缀比对显示恰好插 1 个 U+000A（cp=91, cs=19732, deltaLength=1, charCode=10；19823→19824）（:43-47）。 |
| `press Cmd+S` → 读回文件 | **PASS**：`ok:true,"pressed Cmd+S"`；568ms 后文件 19824 字符（初始 19732，delta 92 = 预期 92）；focus marker、三个 SEG marker 全在；stale marker 不在；inserted 块连续且按序；去掉 inserted 块后 === 初始文本；文件 === 保存前 AX textarea 值（:48-59）。 |
| scroll → 到底 | **PASS**：在 AXScrollArea #3 中心 (480,300) 连发 6 次 `scroll … 0 -600`，全部 ok；垂直 AXScrollBar 值 0.185→0.124→0.269→0.440→0.647→0.899→**1**（:60-81）。 |
| 可见元素 `click #N` | **PASS**：点 AXScrollArea #3（frame {152,105,656,390}，中心 480,300 在 frame 1512×982 内；actions 仅 AXScrollLeft/Right/Up/DownByPage，无 AXPress）→ `ok:true,"clicked element centre (drive fallback)"`；文件仍等于已保存内容（:82-89）。 |
| `press Cmd+W` + 关窗 | **PASS**：`ok:true,"pressed Cmd+W"`；axprobe：bundleId 仍 TextEdit 但 windowCount 0、windowTitles []；随后 pkill 后 pgrep 无 TextEdit（:90-97）。 |
| 每段动作前 bundleId 断言 | **PASS**：16/16（stale、focus、type1、3 个 multi type、Return、Cmd+S、6 次 scroll、click、Cmd+W），无一次前台不是 TextEdit。 |

**额外：off-screen click 检查（补核本轮声称的修复）— PASS（18/18）**，`smoke-offscreen.log` / `offscreen-summary.json`：新 TextEdit 临时文件（初始 16320 AX 字符），AXTextArea #10 frame {x:152,y:105,w:656,h:2886}，中心 y=1548 > 982 屏高。`click #10` → `ok:false, summary:"AXPress failed and the element centre is off-screen (no click attempted)"`（1ms），无 refresh，AX 全文 16320 未变、文件 sha 未变；可见 AXScrollArea 点击仍成功（drive fallback）；Cmd+W 后 windowCount 0；pkill 后无 TextEdit。对应实现 `NicoExec.swift:665-687`。

## 4. 按验收判据逐项

| 判据（设计 §5/§7/§10 + 本轮要求） | 结论 | 证据摘要 |
|---|---|---|
| 指定 `node scripts/build-executor.mjs --force` | PASS | exit 0，real 2.56s，binary sha 前后同 `328cad…`（§1） |
| 全量 `node --test` | PASS | 215/215 pass，0 fail，0 skipped，exit 0（§1） |
| 两个独立 helper 并发 capture（多轮） | PASS | 5 轮并发、3 轮串行、4 次同 helper、2 轮错峰全成功，fail 0，3.74s（§2.1） |
| 请求不无限挂起 | PASS | 硬阻塞 helper 在 300/302ms 以 `EXECUTOR_TIMEOUT` reject；外层 timeout 30 内结束（§2.2） |
| 超时后桥仍可用、child 清空 | PASS | child null；旧 pid 21/22ms 死亡；下一 status 新 pid 82218→82219 成功，两轮（§2.2） |
| 真机：打开 App → 点元素 → 输入 → 回车 → 滚到底 | PASS（口径见注） | §3 全链路 68/68；打开由题定 shell `open -a TextEdit`，helper 的 `open` verb 未真机测 |
| 前台 App 改变时命令被拒 | PASS（stale frame 口径） | §3 stale type 被拒且零副作用；§2.5 真实 helper wait 1ms 被拒 |
| 任务外不抓屏 | PASS（桥层）/ 端到端 P3 未覆盖 | §2.4：构造+800ms 0 spawn、无 child、无 captureDir；无 timer；任务边界 P3 |
| 模式 background | PASS（静态 + 拒绝路径真机）/ 正向真机未测 | §2.5 + `NicoExec.swift:695-730` |
| 模式 drive | PASS | §3 冒烟；§3 offscreen/可见 click |
| 模式 dry-run / guide | PASS | §2.5 真 helper：echo-only、无 refresh、无 captureDir；实现 :610-613 |
| type 不静默丢失（未写入必须 ok:false） | PASS（写入路径）/ 失败分支仅静态 | §3 三处 typed 逐字落盘并经 AX+文件双验；:500-520 两条路都无变化会 ok:false；未读 AX 时 `ok:true (unverified)` 见 §5 N5 |
| stale frame 零副作用 | PASS | §3：AX 19732 字完全相同、文件 sha 不变、stale marker 不在 AX/文件 |
| 懒启动（构造后不 spawn） | PASS | §2.4：800ms spawns 0，首调 spawn 1，close 清 child |
| spawn EACCES 后恢复 | PASS | §2.3：EACCES reject、child null、chmod 后新 helper 成功 |
| click #N 回退可见屏幕范围检查 | PASS | §3 额外 offscreen 18/18；可见 click 仍成功 |
| 10 个任务无越权动作 | 未覆盖（P3 后验） | P2 未接 voice/planner（仓库仅在 executor/tests 出现 `createNativeExecutor`），不冒充通过 |
| 多个 helper 并发 capture 不失败 | PASS | 同 §2.1 |

## 5. 非阻断问题 / 未覆盖与风险

- **N1 死代码残留**：`syncAwait`（`NicoExec.swift:30-42`）、`withCaptureLock`（:47-60）和 `import ScreenCaptureKit`（:11）在 capture 改走 CLI 后已无调用点，注释仍描述 SCKit 死锁。可清理，不影响本轮功能。
- **N2 超时后旧排队项**：`executor.mjs:122-141` 在超时时重置 `queue`/`execQueue`，但超时前已经排队的 call/execute 仍挂在旧 promise 链上，可能在超时后恢复执行，与超时后新 execute 的「动作+刷新」交错。单条 stdin 请求仍经共享 `queue` 串行，未见乱写；未复现，建议后续给队列项加 generation 或把旧排队项一起失败。
- **N3 旧 child 的 stdout 可能污染共享缓冲**：`stdout.on('data')`（`executor.mjs:64-70`）对共享 `stdoutBuf` 追加时没有 `child === c` 守卫（error/exit 有 :89/:94）。被 kill 的旧 child 如果在替换后仍吐数据，字节可能拼进新 child 的行缓冲，导致新响应 JSON 解析失败。未复现。
- **N4 小泄漏**：`ignored` 集合只增不减（:45/:74/:113）；abort 的 `onAbort` 不调用 cleanup/timer，timer 到期后才因 pending 缺失而跳过。轻微，非阻断。
- **N5 type 验证语义**：`typeVerified` 只判 AX value「变化」而非「等于 before+text」（:500-520），部分插入/重复也可能 ok:true；读不到 AX value 时返回 `ok:true … (unverified …)`（:508-510），与「未写入必须 ok:false」字面有张力（设计 §5 明确允许标 unverified）。本轮 TextEdit 成功路径逐字验证通过；失败分支未真机触发。`typeText` 按 20 UTF-16 code unit 分块（:355-373）可能拆 emoji 代理对，未验证。
- **N6 click 可见性只查中心**：`NicoExec.swift:676-686` 用元素中心是否在 frame 内判断，不裁剪/不判部分可见；中心在屏外即拒绝（安全侧）。跨屏/Retina/non-zero origin 未测试（本轮主屏 1512×982，scale 1，origin 0）。
- **N7 capture 的 app 元数据非原子**：截图完成后才调用 `appInfo()`（:281）；截图期间前台切换可能让 frame 的 app 与画面不一致，影响 expectedApp 守卫。未复现。
- **N8 background 正向 AX 动作、`open` verb、真正的前台切换**未真机验证：本轮真机只允许 TextEdit + drive；background 只验证拒绝和静态路径。dry-run/guide 的早退（:610-613）发生在 expectedApp/scope 检查之前，因只回显、无动作而可接受。
- **N9 未覆盖（范围外/环境）**：10 个任务无越权动作与任务期抓屏边界（P3）、多显示器/缩放、剪贴板富格式恢复（只验证了写入文本，未检查原剪贴板多类型是否完整恢复）、`press #N` 对无 AXPress 元素、emoji 分块、helper 的 `open`。P4 范围未测。
- **N10 分发风险（非 P2 判据）**：`package.json` 新增了 `build:executor` 与 `files` 里的 `native/executor/NicoExec.swift`，但 `files` 未包含 `native/executor/nico-exec` 二进制，也没有 postinstall/prepare 触发构建；若按 npm 包分发需另验。

## 6. 复验建议

1. 本轮无阻断项；可按 §8 进入下一阶段。后续有代码改动仍须新的无上下文子 Agent 复验。
2. 建议后续（非阻断）：清掉 capture 改造后的死代码；为超时队列重置和旧 child stdout 加代际/守卫；把 type 的「等于 before+text」纳入断言；在 P3 接 voice 后补 10 任务越权与任务外抓屏的端到端验收。

**复验者签名**：`p2-reaccept4`（全新无上下文 subagent）。
**报告路径**：`docs/plans/2026-12-22-p2-acceptance-round4.md`
