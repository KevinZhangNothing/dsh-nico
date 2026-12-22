# P2 原生执行层独立复验报告（第三轮）

- 日期：2026-12-22
- 验收者：全新无上下文 subagent `p2-reaccept3`（未参与实现；只依据设计文档、实现计划、仓库与可运行命令）
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §5 / §7 P2 行 / §8 / §10；`docs/plans/2026-12-22-nico-freefall.md` P2 段；旧报告 `2026-12-22-p2-acceptance.md`、`…-round2.md` 仅作待核实旧证据。
- 范围：`native/executor/NicoExec.swift`、`scripts/build-executor.mjs`、`scripts/fake-executor.mjs`、`lib/brain/executor.mjs` 及其测试。未接 voice（P3）与 DSH 逃生舱（P4）。
- 被测源码：`NicoExec.swift` 785 行，SHA-256 `f96236c831bb802e4c2c00ecb24bd69962268f1f8cfa0d09718d1b20ec2c8f94`；`lib/brain/executor.mjs` 222 行，`f181c05f…`；`native/executor/nico-exec` 196,920 bytes，`a1db2c12…`（重建前后相同）。
- 验收期间未修改实现、测试或既有文档；唯一写入仓库的是本报告。指定的 `--force` 重建重写了 helper 二进制（内容哈希与验收开始前一致）。
- 证据目录：`/tmp/nico-p2-reaccept3.skTYDG/`（`node-test.log`、`build.log`、`targeted-bridge.log`、`concurrent-capture*.log`、`concurrent-matrix.log`、`smoke-round3-attempt3.{out,log}`、`smoke-summary.json`、`hashes-{before,after}.txt`、`auxprobe.swift`/`auxprobe`、各次 `/tmp` 临时文本与 `smoke-frames/`）。

## 总体结论：FAIL

第二轮的两个阻断项中，EACCES 后的 child 清理/恢复已经修好；TextEdit 有界真机主链路 44/44 检查通过（包括上一轮未跑到的 `press Cmd+W`）。但是：

1. **两个 helper 进程的 capture 仍然会失败，不是挂起已修复**：一个 helper capture 成功之后，另一个 helper 进程的 capture 即使严格串行启动，也稳定在 12 秒后超时；多轮验证中都是只有 1/2 成功，并且会把后续 capture 一起拖成超时。超时机制只把原来的无限挂起变成有界失败（12s），并发 capture 能力仍 FAIL。
2. **真正被卡住的 helper 请求超时后，桥没有替换该 child**；在途请求在 `timeoutMs` 后 reject 了，但之后每一次调用仍发给同一个已阻塞的 helper，只能再次超时。本轮明确要求的「超时且之后仍可用」未满足（设计原文「请求不无限挂起」本身已满足）。

因此按 §8「任何 FAIL 都阻止完成声明」，本轮判 **FAIL**，需修复后换新的无上下文子 Agent 复验。

### 阻断项

#### B1（阻断）— 跨进程 capture 并发仍不可用

复验命令（均用 `timeout 25` 包裹两个独立 helper 的并发 capture）：

```
$ cd /tmp/nico-p2-reaccept3.skTYDG && timeout 25 node concurrent-capture2.mjs   # 两个独立 createNativeExecutor，先各自 status()
INFO status {"a":75865,"b":75866,"t":70}
RESULT {"who":"a","t":287,"w":1512,"h":982,"app":"com.apple.finder"}
RESULT {"rejected":"capture timed out after 12s (no response from the system service)","t":12280}
FAIL concurrent capture both complete (1/2)
```

「两个 helper 并发」的第一次运行（`concurrent-capture.log`，用 `Promise.all`，未分别记录两个结果）在约 12s 因其中一个 `capture timed out after 12s …` 而整体 reject（`CONCURRENT_FAIL`，EXIT=1，ELAPSED=12s）；能分别记结果的是 `concurrent-capture2.log` 与 `concurrent-matrix.log`：

```
M1 single #1..#3      ok 204ms / 70ms / 67ms          # 同一 helper 连拍 3 次成功
M2 a then b           a ok 183ms ; b 12033ms timeout     # 严格串行（a 已返回后才发 b）也失败
M3 both started together  a ok 212ms ; b 12200ms timeout
M3 after timeout a solo   12006ms timeout
M3 after timeout b solo   12008ms timeout
M4 stagger a@0 / b@1000   a ok 193ms ; b 12036ms timeout
```

矩阵脚本退出、所有 helper 结束后，13:00:14 的 `single-capture.mjs`（新 helper）又 201ms 成功（`single-capture-after-matrix.log`）：说明不是权限坏掉，而是跨 helper 进程的 capture 被系统性拖死片刻；同一 helper 连拍没有触发（M1）。

静态依据：`NicoExec.swift:47-60` 的 `withCaptureLock`（临时目录 `nico-exec-capture.lock`，flock 轮询上限约 20s）+ `:226-240` 的 `syncAwait("capture", 12)`；`lib/brain/executor.mjs:34,119-129` 的请求级 timeout。失败响应为 Swift 层错误：`capture timed out after 12s (no response from the system service)`，不是桥的 `EXECUTOR_TIMEOUT`；没有超过 25s，故「不无限挂起」这一点成立，但「并发 capture 能完成」FAIL。

静态/流程解释：`syncAwait` 超时后直接 throw，`withCaptureLock` 的 `defer` 在 Task 仍可能运行时就解锁；`executor.mjs:187-194` 还会在该失败后让一次已经物理执行成功的动作以 reject 收场（本轮未在真机触发到这一条，但逻辑存在）。fix 的「4/4 成功」自述无法复现。

#### B2（阻断，按本轮指定判据）— 真挂起的 helper 超时后桥不再可用

`targeted-bridge.mjs` 用 node 起一个真阻塞在 `Atomics.wait` 的 helper（收到首个 execute 后永不读 stdin）：

```
PASS timeout: truly blocked helper rejects first call at timeoutMs {"d1":401}
INFO blocked-helper after-timeout next status: {"d2":402,"ok":false,"err":"EXECUTOR_TIMEOUT","message":"native executor request timed out after 400ms (status)","childStillSet":true}
FAIL timeout: bridge still usable after blocked helper timeout {"d2":402,"err":"EXECUTOR_TIMEOUT"}
INFO blocked-helper close took ms=501
```

`lib/brain/executor.mjs:119-129` 的超时分支只 `pending.delete(id)`、`ignored.add(id)`、reject，既不清 `child`，也不 `kill`；`child` 只在 `error`（:85-90）或 `exit`（:91-95）清。下一次 `call()` 的 `ensureChild()`（:52-61）复用这个永不回包的 child，所以之后每一请求都只能在 timeoutMs 后失败。

对照：假 helper 只丢掉一个回包（`FAKE_EXEC_HANG=click`，后续可正常回包）时：`dt=402ms` 以 `code=EXECUTOR_TIMEOUT` reject，随后 `move` 请求成功（`targeted-bridge.log` 前两条 PASS）。因此「超时 reject」本身 PASS，「之后仍可用」只在 helper 仍可响应时成立，对真挂起 helper FAIL。

### 非阻断问题

- **N1 — drive 的 `click #N` 回退可以点到屏幕外还报 ok:true。** attempt2 滚到底后 AXTextArea #10 的 frame 为 `{x:152,y:-3416,w:656,h:3905}`，元素中心 y≈-1463.5 在 1512×982 截图之外；`click #10` 仍返回 `ok:true, "clicked element centre (drive fallback)"`（`smoke-round3-attempt2.log`）。`NicoExec.swift:629-644` 只按元素 frame 中心发 CGEvent，不检查/裁剪到可见区域。attempt3 改点可见的 #3 AXScrollArea（中心 480,300）后成功。
- **N2 — `typeVerified` 只判 AX value「变了」而非「等于预期文本」**（`NicoExec.swift:464-484`）：部分插入/重复也可能判 ok:true。本轮 TextEdit 三处 typed 文本逐字与文件相等，但该分支没有负向用例。
- **N3 — 读不到 AX value 时 `type` 返回 `ok:true … (unverified …)`**（`:472-474`）。设计 §5 允许标 `unverified`，但与「未写入必须 ok:false」的严格读法有张力；真机未触发读不到 AX value 的情况。
- **N4 — `typeText` 的 20 个 UTF-16 code unit 分块可能拆开 emoji 代理对**（`:319-337`）。本轮输入无 emoji，未验证。
- **N5 — `press #N` 仅 AXPress，不像 `click #N` 有 drive 坐标回退**（`:620-622` 对 `:629-644`）；未在真机验证无 AXPress 元素的 `press #N`。
- **N6 — `dry-run`/`guide` 在 expectedApp/scope 检查之前 early return**（`:574-577` 在 `:581-595` 前）：只回显、无动作，按设计「只回显」可接受。
- **N7 — 动作成功后的刷新失败会让上层收到 reject**（`executor.mjs:187-194`）：本轮并发 capture 场景中 capture 失败时若发生在 execute 之后就是这种语义；未观察到重复动作。
- **N8 — timeout/abort 分支不发 cleanup**：`pending` 的 cleanup（清 timer / 移除 abort listener）没调用（`executor.mjs:107-128`）；`ignored` 集合只增不减；小泄漏，非阻断。
- **N9 — 行为偏差（设计已写）**：Background 允许 `open`（`NicoExec.swift:707-711` 无 drive guard），与设计 §5 的「Background 允许 open」一致，不算违背。
- **N10 — 未验证项**：多显示器/非零 origin、Retina scale 下的 click 回退；剪贴板恢复（富文本/多类型）未验证（只读回被写入的文本）；`withCaptureLock` 的锁路径依赖 `NSTemporaryDirectory()`（同用户共享，但跨用户不共享）；不同 executor 之间除文件锁外无互斥。

## 1. 指定构建与全量测试

```
$ node scripts/build-executor.mjs --force
[dsh-nico] built /Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico/native/executor/nico-exec
EXIT=0    # 连续跑两次均成功；nico-exec 196,920 bytes, sha256 a1db2c12…（与验收前相同）

$ timeout 300 node --test > /tmp/nico-p2-reaccept3.skTYDG/node-test.log 2>&1
ℹ tests 214
ℹ suites 0
ℹ pass 214
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 7621.35125
EXIT=0
```

全量 214 项（比上轮 212 增加 timeout / EACCES 两项）通过。全量测试运行时在并发 capture 试验之前，未受后续 SCKit 卡滞影响。`test/brain-executor.test.mjs:212-230`（timeout）与 `:232-243`（EACCES）覆盖了桥层对应路径；`:192-210` 的 `real helper enforces expectedApp from params` 也过。测试绿不等于验收通过：并发 capture 不在这 214 项里。

源文件 `NicoExec.swift` / `executor.mjs` / `build-executor.mjs` / `fake-executor.mjs` / 两个 executor 测试的 SHA-256 在验收前后逐个相等（`hashes-before.txt` vs `hashes-after.txt`，`SOURCES_UNCHANGED`）。

## 2. 针对性检查（/tmp 脚本，假 helper 或真 helper）

脚本：`targeted-bridge.mjs`（超时、EACCES、懒启动）、`concurrent-capture.mjs` / `concurrent-capture2.mjs` / `concurrent-matrix.mjs`（并发 capture，均 `timeout 25`/`timeout 110` 包裹）及 `single-capture.mjs`。

### 2.1 请求超时

见 B2 引文。除真挂起用例外，我还测了「helpers 会继续回包，只丢一次」的情况：`timeoutMs=400` 的 execute 在 402ms 后以 `EXECUTOR_TIMEOUT` reject，随后 `move` ok。结论：**超时 reject PASS（超时边界可配、错误码/信息明确）；超时后继续用 FAKE 单次丢包场景 PASS；真挂起 helper 场景 FAIL。**

### 2.2 spawn EACCES 后 child 清空、下次恢复 — PASS

```
PASS eacces: first status rejects with EACCES
PASS eacces: child cleared after spawn error
PASS eacces: next call after chmod spawns fresh helper and succeeds {"pid":75666}
```

对应实现 `lib/brain/executor.mjs:85-90`（`error` 事件把 child 清空）与 `:52-61`（下次 ensureChild 新建）；测试 `test/brain-executor.test.mjs:232-243`。

### 2.3 懒启动 / 任务外不抓屏（桥层）

真实 helper + spawn spy：

```
INFO lazy after 800ms: {"spawns":0,"child":false,"captureDirExists":false}
PASS lazy: no spawn/captureDir before first call
PASS lazy: first call spawns exactly one real helper {"pid":75667}
PASS lazy: close clears child
```

静态：构造不 spawn、无 timer；capture 只由显式 `capture()` 或 OK 动作后的刷新调用（`executor.mjs:154-158,187-194`）；`close()` 才写 quit/500ms kill（`:198-210`）。**桥层 PASS**；端到端「松键前不抓屏/任务结束不再抓」需 P3 接入后验，未覆盖。

## 3. 有界真机冒烟（仅 TextEdit 临时文件）

- 文件：`/tmp/nico-p2-reaccept3.skTYDG/nico-p2-reaccept-round3-mxy8migr.txt`（attempt3），初始 8680 字符（240 行含中文），sha256 `5fc87e76…`；初始 AX 全文与文件逐字相等。
- 流程：先 `open -a TextEdit <file>`（shell，不是 helper 的 open verb），`auxprobe front` 轮询到 `com.apple.TextEdit` 后才创建 helper 并开始；每一段动作之前都再调用一次真实 `exec.capture()` 并断言 `app.bundleId === 'com.apple.TextEdit'`；15 次 `before … action: capture.bundleId === TextEdit` 断言全部 PASS（0 FAIL）。用独立 Swift AX 只读探针 `auxprobe`（AXUIElement，非 AppleScript/osascript）读前台、窗口列表、AXTextArea 全文做核验。
- attempt3 结果 `smoke-summary.json`：**44 项检查，44 PASS，0 FAIL，aborted=false，stage=done**。最终 pkill -x TextEdit：`textEditStillRunning=false`；`auxprobe front` 回到 Finder。

| 步骤 | 结果与证据 |
|---|---|
| 过期 frame（把 frame.app.bundleId 伪造成 `com.example.not-frontmost`）的 drive `type` | **PASS**：`ok:false, summary:"frontmost app changed since the frame was taken (expected com.example.not-frontmost, got com.apple.TextEdit/文本编辑); command skipped"`；无 `frame`/`elements` 刷新；AX 全文仍 8680 字、不含 `R3STALE_MUST_NOT_APPEAR_…`；文件 hash 仍 `5fc87e76…`（`smoke-round3-attempt3.log:12` 起）。稍后保存的文件也没有 stale marker。 |
| focus #N | **PASS**：`focus #10` → `ok:true, "focused element #10"`（17 个元素，AXTextArea #10）。 |
| focus 后立即 type（含中文） | **PASS**：`typed 28 chars via clipboard paste fallback`；前一次 capture 断言距 type 80ms（focus→完成后 998ms，含剪贴板回退耗时）；AX 全文长度从 8680→8708（+28）；marker `R3FOCUS_mxy8migr_立即输入中文_一点验证` 入 AX。 |
| 多段 type（3 行、2 个 `\n`，65 字符） | **PASS**：`typed 65 chars via clipboard paste fallback`；AX 8708→8773（+65），三段 marker `R3MULTI_A/B/C_…` 均逐字包含。 |
| press Return | **PASS**：`ok:true, "pressed Return"`；AX 8773→8774、换行数 244→245（恰 +1）。 |
| press Cmd+S + 读回 | **PASS**：`ok:true, "pressed Cmd+S"`；文件 8774 字符、hash `bfff7b7f…`，与执行 Return 后的 AX 全文**逐字相等**；三处标记（FOCUS、MULTI_A/B/C）都在；无 stale marker；初始内容保留（删去 marker 后逐字等于初始 8680 字文件）。 |
| scroll → 到底 | **PASS**：在 (480,300) 连续 `scroll … 0 -600`，7 次 ok；垂直 AXScrollBar 值 `0 → 0.2010723860589812 → 0.3873466752743706 → 0.5609224057338735 → 0.7222389407162203 → 0.8736167734420501 → 0.9914796932689577 → 1`。 |
| click #N | **PASS**（attempt3）：可见的 AXScrollArea #3（frame {152,105,656,390}，中心 480,300，无 AXPress、有 AXScroll*ByPage）→ `click #3` → `ok:true, "clicked element centre (drive fallback)"`。注：此条日志的 `detail.id` 是验收脚本误取旧 textarea id 的笔误（日志显示 10）；实际 `parseLine('click #'+clickRow.id)` 的 clickRow.id=3，见 `smoke-round3.mjs:184-190` 与同文件「click target … id:3」；实现未参与。 |
| press Cmd+W 关闭窗口 | **PASS**：`ok:true, "pressed Cmd+W"`；`auxprobe windows com.apple.TextEdit` → `count:0, windows:[]`（进程仍在）；随后 pkill -x TextEdit，front 回到 Finder。 |
| 每段动作前的 bundleId 断言 | **PASS**：attempt3 的 15 条断言全 PASS（start/focus/type1/multi/Return/Cmd+S/7 次 scroll/click/Cmd+W）。未出现前台不是 TextEdit 的情况，未发生「若前台不是 TextEdit 停下」的中止。 |

### 3.1 冒烟中对失败/不合用尝试的披露（并非实现结论的替代）

1. **attempt1**：把 scroll 坐标取成 AXTextArea 的整块 frame 中心（y=1737 > 截图高 982），`parseLine` 在发动作之前以 `scroll point outside screenshot` rejected（`smoke-round3-attempt1.out` 的 ABORTED）。未发出 scroll 动作；随后 cleanup 中 pkill TextEdit。
2. **attempt2**：完整 44 项都 PASS，但 click 我选的是滚到底后的 AXTextArea #10，其 frame 中心在屏幕外（y≈-1464）。`click #10` 仍返回 ok:true（记作 N1）。因为这不是一次「可见元素的点击」，我将其视为不足以证明 `click #N`，改用可见 AXScrollArea #3 重跑；attempt2 的 `smoke-summary-attempt2.json` 保留。该次越界坐标点击只发给已断言为 TextEdit 的前台窗口（无其他 App），未造成文件变化。
3. **attempt3**：即上表 44/44 的正式结果。三个 attempt 都只有 TextEdit 临时文件；没有对其他 App 发按键/输入，没有 osascript，没有改系统设置/用户文件。全部 temp 文件留在 `/tmp/nico-p2-reaccept3.skTYDG/` 取证。

## 4. 按验收判据逐项

| 判据（设计 §5/§7 + 本轮要求） | 结论 | 摘要 |
|---|---|---|
| 指定构建命令 | PASS | build twice exit 0，binary sha 同重建前 a1db2c12… |
| 全量 `node --test` | PASS | 214/214，0 fail/0 skipped，exit 0 |
| 真机 打开 App → 点元素 → 输入 → 回车 → 滚到底 | PASS（部分口径见注） | 打开由题面指定 shell `open -a TextEdit`；helper 的 `open` verb 未真机测；其余 focus/type/Return/scroll/click 见 §3 |
| 前台 App 改变时命令被拒 | PASS（stale frame 口径） | faked bundleId 的 drive type 被拒且零副作用；未真正切换前台 App 再试（按有界范围不做） |
| 10 个任务无越权动作 | 未覆盖（P3 后验） | P2 无 voice/planner 接线；未用替身冒充，不能给 PASS |
| 任务外不抓屏 | PASS（桥层）/端到端未覆盖 | 构造 800ms 不 spawn、不建 captureDir；首调才 spawn 一次；无 capture timer；任务边界需 P3 |
| 模式 background | 部分：静态 PASS，真机未验 | `NicoExec.swift:606-622,652-685` 的 guard；单测 `test/brain-executor.test.mjs:62-77`；未在 TextEdit 上做 background 真机（按本轮范围只做 drive） |
| 模式 drive | PASS | §3 的 7 步全部真机成功 |
| 模式 dry-run / guide | 部分：静态 + 单测 PASS，真机未验 | `:574-577` 早退只回显；`test/brain-executor.test.mjs:62-69` 验证无刷新；本轮没有真机 dry-run/guide |
| type 不静默丢失（未写入必须 ok:false） | PASS（写入路径）/ 失败分支仅静态 | TextEdit 立即 type 中文、多段、Return 三处都逐字落盘并经 AX+文件双验；`:464-484` 两条路都没变化会 `ok:false`；本轮真机未触发失败分支 |
| 请求不无限挂起 | PASS（有界） | 桥 timeoutMs 到达即 reject（402ms 实测）、Swift capture 12s 超时；`timeout 25` 下都及时返回 |
| 超时后仍可用 | FAIL（真挂起 helper） / 单次丢包为 PASS | 见 B2 |
| 两个 helper 进程并发 capture 不挂起 | **FAIL** | 见 B1：串行也失败；12s 超时只是有界失败，不是成功 |
| spawn EACCES 后 child 清空、下次恢复 | PASS | 见 §2.2 |

## 5. 未覆盖 / 风险

- **10 个任务无越权动作**：P2 未接 voice/planner，无法从真实任务路径发起；本轮不做假 PASS。
- **`open` verb 真机**：按题目用 shell `open -a` 打开临时文件；helper 的 `openTarget`（`NicoExec.swift:501-533`）未真机测（其 background 允许是设计明示）。
- **background / dry-run / guide 真机**：本轮真实动作只允许 TextEdit 前台 drive，未对这几模式发真机请求；仅有代码审查和单测。
- **type 失败分支**：未在真机制造「两条路均未写入」；静态确认有 `ok:false`。
- **多显示器/非零 origin、Retina scale**：本轮主屏 1512×982、scale 1、origin 0。
- **剪贴板恢复**：未验证恢复带多类型/富文本的原剪贴板；只验证写入文字对。
- **并发/跨进程**：除 B1 外，多 executor 之间没有互斥；`withCaptureLock` 在同一用户 tmp 目录共享；`syncAwait` 超时后 abandoned Task 仍可能运行并已提前解锁；`executor.mjs` 在动作成功后 capture 失败导致 reject 的语义需调用方防重复（N7）。
- **其它未测项**：`press #N` 非 AXPress 元素、emoji 分块、并发 abort 中 helper 动作，以及 P4 范围。

## 6. 复验建议

1. 重新定位/修复跨 helper 的 ScreenCaptureKit capture（单靠 flock 与 12s 超时不成立：串行也持续失败，且拖累后续 capture 几十秒）；修复后必须用两个独立 `createNativeExecutor`、`timeout 25` 包住再验，至少要 3 轮并发 capture 全部成功，且失败后仍能恢复。
2. 超时后替换/终止挂起 child（或重置 executor 状态），确保「超时 reject 后下一次请求能成功」；补测试覆盖真阻塞 helper（不是只 FAKE 的单次丢包）。
3. 修完由新的无上下文子 Agent 复验（§8）；本轮结果不得作为完成声明。

**复验者签名**：`p2-reaccept3`（全新无上下文 subagent）。
**报告路径**：`docs/plans/2026-12-22-p2-acceptance-round3.md`