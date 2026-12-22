# P2 原生执行层独立验收报告

- 日期：2026-12-22
- 验收者：独立无上下文 subagent `p2-accept`（未参与实现，仅收到设计文档、实现计划、仓库路径与命令）
- 依据：`docs/plans/2026-12-22-nico-freefall-design.md` §5 / §7 P2 行 / §8；`docs/plans/2026-12-22-nico-freefall.md` P1、P2 段
- 本轮范围：`native/executor/NicoExec.swift`、`scripts/build-executor.mjs`、`scripts/fake-executor.mjs`、`lib/brain/executor.mjs` 及 `test/brain-executor*.test.mjs`。P3（voice 接线）与 P4 不在本轮范围。
- 改动声明：除本报告外没有修改实现、测试或既有文档。按题目明确要求运行了 `node scripts/build-executor.mjs --force`，它重新生成了未跟踪的构建产物 `native/executor/nico-exec`。

## 总体结论：FAIL

P2 的编译、协议、懒启动、元素表、capture、四种模式的基础路径大体可用，但有两项阻断问题：

1. **B1 — 真实 Swift helper 不执行“前台 App 改变即拒绝”校验**。Node 桥把 `expectedApp` 放在请求 `params` 顶层，Swift 却从 `cmd` 内读取，`dispatch()` 也没有转发。用真实 helper 实测：伪造的“过期 App”帧被接受并实际执行了 `focus #10`（`ok:true`）；默认行为等于没有该保护。`scope` 只有在调用方显式传入时才有效。
2. **B2 — 真机 `type` 出现“返回成功但文字没写进去”的静默丢输入**。在 TextEdit 临时文件上，`type` 多次返回 `ok:true, summary:"typed N chars"`，但完整 AX 值和 Cmd+S 后的文件都不含该文本。控制实验里，`focus #10` 后连续两次 `type`（第二次还等了 1.2s）AX 文本长度 9978→9978→9978，标记全文不存在且未保存；按一次 Return 后，同一 helper 的 `type` 又成功写入（9979→9999，+20）。直接违反 P2 的“输入”真机判据，且失败不可被调用方发现。

依设计 §8“任何 FAIL 都阻止「完成」声明”，当前工作区不能宣告 P2 完成；修复后需换新的无上下文子 Agent 复验。

## 逐项结果

| 验收项 | 结果 | 摘要 |
|---|---|---|
| P2 指定构建命令成功 | PASS | `node scripts/build-executor.mjs --force`，exit 0 |
| 全量回归 `node --test` | PASS | 211 tests，211 pass，0 fail（两次运行一致） |
| helper 的 stdin/stdout 逐行 JSON 协议 | PASS | id 回显、未知 method 报错、EOF/quit 退出 |
| helper 懒启动、任务外不 spawn | PASS（桥层） | 构造后 500ms spawn=0、child=null、无 captureDir |
| 任务外不抓屏（端到端） | 未覆盖 | P2 未接 voice，无生产调用方；桥层无定时/后台抓屏 |
| 元素表 AX | PASS | TextEdit 17 个元素，字段齐全；首次 AXManualAccessibility+350ms |
| capture 与降采样 | PASS | 3024×1964 Retina 屏上返回 1512×982 JPEG（1x） |
| 动作后 fresh frame + elements | PASS | 成功动作返回 `frame`+`elements`；失败不刷新 |
| 真机：打开 TextEdit 临时文件 | PASS（按题目规定用 `open -a`） | 前台 `com.apple.TextEdit`，窗口 `nico-p2-smoke.txt` |
| 真机：focus #N | PASS（动作本身） | summary `focused element #10`，AX 焦点为 AXTextArea |
| 真机：click #N | PASS | #3 AXScrollArea 无 AXPress → drive fallback `clicked element centre` |
| 真机：type（含中文） | **FAIL** | 多次 `ok:true` 但内容未写入；静默丢失（B2） |
| 真机：press Return | PASS | 至少一次真实插入换行（文件开头新增空行） |
| 真机：press Cmd+S / 读回 | PASS | 返回 `pressed Cmd+S`；Node 读回文件包含后来成功的标记 |
| 真机：scroll 到底 | PASS | 竖滚动条 0 → 0.0977 → … → 1；截图见 `NICO P2 ACCEPT SMOKE END` |
| 真机：press Cmd+W / 退出 TextEdit | PASS | 窗口列表为空，`pgrep -x TextEdit` 无进程 |
| 前台 App 改变时命令被拒 | **FAIL** | 默认 `expectedApp` 校验读错位置；显式 `scope` 才是有效保护（B1） |
| background 模式 | PASS（有偏差） | 坐标输入/键盘被拒、指针未变；但 `open` 在 background 仍执行（N1） |
| drive 模式 | PASS | focus/press/scroll/click fallback/type（部分失败）实测 |
| dry-run 模式 | PASS | 回显 summary，无 frame、指针未变、文件 hash 未变 |
| guide 模式 | PASS | 回显 summary，无 frame、指针未变、文件 hash 未变 |
| 未知 mode / 关闭后调用 | PASS | `unknown executor mode` / `executor is closed` |
| 10 个任务无越权动作 | 未覆盖 | 本阶段无 voice/planner 接线，且只能做单一有界 TextEdit 冒烟；不能记 PASS |
| 协议健壮性 | PASS（有风险） | 分片/垃圾行/错误/崩溃恢复/中止/close 均测；无超时（非阻断） |

## 1. 构建与回归

```
$ node scripts/build-executor.mjs --force
[dsh-nico] built /Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico/native/executor/nico-exec
EXIT=0
```

```
$ node --test        # 第二次运行重定向到 /tmp/nico-p2-accept.xrFjpK/node-test.log
ℹ tests 211
ℹ pass 211
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ duration_ms 6855.174208
EXIT:0
```

P2 相关测试（`test/brain-executor.test.mjs` 10 项、`test/brain-executor-integration.test.mjs` 1 项）均通过。但“前台 App 改变时命令被拒”的测试只走 **fake** helper：`test/brain-executor.test.mjs:165-190` 断言的是 `params.expectedApp`（`test/brain-executor.test.mjs:175`），`scripts/fake-executor.mjs:33` 检查的也是 `params.expectedApp`。真实 Swift 用的是 `cmd["expectedApp"]`（见 B1），因此**这两项测试通过不能证明真实 helper 有该保护**。真实二进制只在 `test/brain-executor.test.mjs:153-163` 被 `status()` 冒烟，未覆盖 execute 的 App 校验。

## 2. 协议与生命周期（独立 /tmp 探针）

方法：`/tmp/nico-p2-accept.xrFjpK/adv-helper.mjs` + `targeted.mjs`，通过 `spawn` 注入计数、`ps` 检查子进程、adversarial fake helper 模拟异常响应。

```
$ printf ... | ./native/executor/nico-exec
{"ok":true,"result":{"postEvents":true,"screenRecording":true,"accessibility":true,"pid":64896},"id":1}
{"ok":false,"error":"invalid JSON request"}
{"error":"unknown method: bogus","ok":false,"id":2}
{"ok":true,"id":3,"result":{"bye":true}}
```

真实 helper 的 accessibility / screenRecording / postEvents 三个权限均为 true。协议响应带 id、未知 method 带 id 报错、EOF 与 quit 退出正常；裸的非法 JSON 返回 `ok:false` 但无 id（Node 桥不会发非法 JSON，不构成阻断）。

Lazy-spawn 探针（只构造 executor，不调用任何方法，等 500ms）：

```
"idle": { "spawns": 0, "child": true /* child===null 的布尔结果 */, "captureDirExists": false, "children": ["<ps 自身>"] }
```

- 构造 `createNativeExecutor` 不 spawn、不建 captureDir；`ensureChild()` 只在 `call()` 内被调用（`lib/brain/executor.mjs:51-60, 93-100`）。
- 未启动就 `close()` 不 spawn；close 后再调用得到 `executor is closed`；`closed` 检查在 `ensureChild`（:53）与 `call`（:94）。
- 全仓库 `lib/bin` 中只有 `lib/brain/executor.mjs` 自身引用 `createNativeExecutor`，没有定时器/后台调用方（`grep -Rln "executor.mjs" lib bin` 只返回 executor.mjs）。因此“任务外不抓屏”在 P2 桥层成立；voice 接入后的端到端证明属 P3。

异常/取消（自定义 fake helper）：

```
frag (响应分两次 stdout 写)        -> { ok:true, summary:"frag" }
garbage (先写 not-json + 未知 id) -> { ok:true, summary:"garbage" }
error (helper 返回 ok:false)       -> rejects "boom-from-helper"
crash (进程 exit 7)                -> rejects "native executor exited (code 7)"
after crash status                  -> 成功；spawns 0→2（重新拉起了新 helper）
in-flight abort at 50ms           -> AbortError，50ms 后 reject；之后 status 正常
queued abort (前一个 slow 300ms)   -> 302ms 后才 reject；从未向 helper 写出该请求
close 后有 pending                 -> rejects "executor closed"
```

风险（非阻断）：`call()` 没有超时（`executor.mjs:93-118`）。如果 helper 永不回包（我们测过 hang 且只在有 AbortSignal 时能 50ms 返回），pending 会一直挂起；如果唯一回包是非法 JSON/无换行，桥会静默丢弃并永久等待。排队的 abort 不是立即可返（实测 302ms 等前一个调用结束），但不会再发请求；P1 的 `runTask` 有 `withAbort`，不违背 §4.6，只记录为桥层限制。

## 3. capture / AX / settle

- `capture`：`system_profiler` 显示内建屏 3024×1964、桌面 bounds 1512×982；真实 `exec.capture()` 返回 `width:1512,height:982,scale:1,originX:0,originY:0`，app 为 `com.apple.TextEdit`、window `nico-p2-smoke.txt`，写出 JPEG 文件可读（1512×982）。相当于 1x 降采样（`NicoExec.swift:203-224`，`config.width=display.width`）；quality 默认 0.6（`executor.mjs:29`）。PASS。
- AX 元素表：TextEdit 得到 17 个元素，含 id/role/enabled/actions/frame/title/value 等；`#10=AXTextArea`（value 截前 120 字符）、`#3=AXScrollArea`、`#12/#13=AXScrollBar` 等。首次对 TextEdit 设置 `AXEnhancedUserInterface`/`AXManualAccessibility` 并等待 350ms（`NicoExec.swift:127-132`）。PASS。
- 成功动作后 `out.frame`（新 capture）与 `out.elements`（新 Map）存在；失败动作（background 的 move/click/scroll/type/press）`hasFrame:false`。每次 execute 成功后 `capture`→`elements` 的顺序、失败不刷新见 `executor.mjs:154-174`。settle 默认 300ms（`executor.mjs:27`，Swift `dispatch` 兜底 300：`NicoExec.swift:642`），等待逻辑在 `NicoExec.swift:457-467`。PASS。

## 4. 有界真机冒烟（仅 TextEdit 临时文件）

文件：`/tmp/nico-p2-accept.xrFjpK/nico-p2-smoke.txt`（262 行；首行 `NICO P2 ACCEPT SMOKE START`，末行 `NICO P2 ACCEPT SMOKE END`）。
打开方式按题目规定：`open -a TextEdit <tmpfile>`（**不是** executor 的 `open` 命令）。之后所有 drive 动作仅在该 TextEdit 窗口/该文件上。每一段 Node 脚本执行前都用 `lsappinfo`/capture 的 `app.bundleId === com.apple.TextEdit` 做前台检查。最后已退出 TextEdit（`pgrep -x TextEdit` 无输出）。

### 4.1 通过的动作

- **focus #N**：`focus #10` → `{"ok":true,"summary":"focused element #10"}`；随后 `osascript` 读取 System Events 的 `AXFocusedUIElement` 为 `AXTextArea`。PASS。
- **press Return**：`press Return` → `{"ok":true,"summary":"pressed Return"}`。在第一次序列（type 被吞后）文件原来首行 `NICO P2 ACCEPT SMOKE START` 前多出一个空行，且控制实验中 T3 前 AX 长度 9978→9979，随后 type 增加 20 字符，证明 Return 产生了真实换行。PASS。
- **press Cmd+S / 读回**：`press Cmd+S` → `{"ok":true,"summary":"pressed Cmd+S"}`；Node `readFileSync` 立刻读回看到后来成功输入的 `NICO_P2_CLEAN_D2 中文`、`NICO_P2_AFTER_CLICK_E1` 等（文件 10344→10502 bytes）。PASS。
- **scroll 到底**：`scroll 480 300 0 -300` 后竖向 AXScrollBar 值 0 → 0.0977198697（负 dy 为向下，已实测）；循环 `dy=-500` 六次后值=1。最后截图（`/tmp/nico-p2-accept.xrFjpK/frames/frame-7.jpg`）可见 234–260 行与 `NICO P2 ACCEPT SMOKE END`。PASS。
- **click #N**：取 `AXScrollArea #3`（actions 为 AXScrollLeftByPage…AXScrollDownByPage，**不含 AXPress**），`click #3` → `{"ok":true,"summary":"clicked element centre (drive fallback)"}`，frame 刷新、滚动条仍为 1。证明 AXPress 不支持时 drive 会回退到元素中心坐标点击（`NicoExec.swift:523-544`）。PASS。
- **press Cmd+W**：`press Cmd+W` → `{"ok":true,"summary":"pressed Cmd+W"}`；`osascript` 的 TextEdit 窗口列表为空，随后 `tell application "TextEdit" to quit` 后进程消失。PASS。

> 注：**“打开 App”这一步由题目指定的 shell `open -a TextEdit <file>` 完成**，没有通过 executor 的 `open` 动作（其 `openTarget` 只做了静态阅读，另在 background 模式以 `open TextEdit` 验证其被放行，见 N1）。设计 §5 的 drive “打开 App”没有独立执行完整的“executor 打开 App → 后续动作”链。

### 4.2 FAIL：type 静默丢输入（B2）

两个独立复现（都是 TextEdit 前台、drive 模式、真实编译的 helper）：

**复现 A（首次 type 带中文）**：`focus #10` 成功后
```
type "NICO_P2_TYPED_A1 中文输入" => {"ok":true,"summary":"typed 21 chars","hasFrame":true}
press Return => {"ok":true,"summary":"pressed Return","hasFrame":true}
type "NICO_P2_AFTER_RETURN_A1" => {"ok":true,"summary":"typed 23 chars","hasFrame":true}
press Cmd+S => {"ok":true,"summary":"pressed Cmd+S","hasFrame":true}
读回首行: "NICO_P2_AFTER_RETURN_A1NICO P2 ACCEPT SMOKE START"
```
第一段 21 字符完全不在文件里（`grep TYPED` = 0）；只有 Return 后的第二段出现。`summary` 却声称 typed 21 chars。

**复现 B（重新打开文件后的最小序列）**：`open -a TextEdit` 重新打开 → `focus #10` → `type "NICO_P2_CLEAN_D1"` →
```
FOCUS {"ok":true,"summary":"focused element #10"}
TYPE {"ok":true,"summary":"typed 16 chars"}
AFTER_TYPE_VALUE_HEAD "\nNICO_P2_AFTER_RETURN_A1aaNICO_P2_ASCII_C1..."   containsD1 false   ← AX 的 value 在 elements 结果里被截到 120 字符，不能单独作证
```
随后用独立 Swift AX 脚本对**完整** AXValue 做搜索（此时又输入了 D2/E/F 等）：
```
valueLength: 9978
NICO_P2_CLEAN_D1 -            ← 全文无 D1
NICO_P2_CLEAN_D2 index 1
NICO_P2_AFTER_CLICK_E1 index 560
...
```
再 `Cmd+S` 后 Node 读文件：`NICO_P2_CLEAN_D1 false`，`NICO_P2_CLEAN_D2 true`（且 D2 含中文 success）。即 D1 确实被吞，不是截断/没滚动到。

**复现 C（控制实验，同一 helper 进程内）**：重新 `open -a TextEdit` 打开同一临时文件后运行 `/tmp/nico-p2-accept.xrFjpK/typetimeline.mjs`，每一步后都调用独立编译的 `axdump`（对**完整** AXValue，不是 elements 的 120 字符截断值）并比对文本长度：
```
START len=9978
FOCUS1 true focused element #10
T1 立即 type "MARK_T1_AFTER_FOCUS"   ok:true "typed 19 chars"  preLen 9978 postLen 9978 postHas false
   (等 1200ms)
T2     type "MARK_T2_AFTER_1S"       ok:true "typed 16 chars"  preLen 9978 postLen 9978 postHas false
   press Return
T3     type "MARK_T3_AFTER_RETURN"    ok:true "typed 20 chars"  preLen 9979 postLen 9999 postHas true (delta 20)
   focus #10 再次
T4     type "MARK_T4_AFTER_FOCUS_AGAIN" ok:true "typed 25 chars" preLen 9999 postLen 10024 postHas true (delta 25)
press Cmd+S -> pressed Cmd+S
```
保存后 Node 读文件：`MARK_T1_AFTER_FOCUS false`、`MARK_T2_AFTER_1S false`、`MARK_T3_AFTER_RETURN true`、`MARK_T4_AFTER_FOCUS_AGAIN true`（文件长度 10024）。即 T1/T2 确实被静默丢掉（不是 AX 截断、不是截屏误判）；一旦按过 Return，同一 helper、甚至再次 focus 后 type 也正常。这说明失败是**状态相关**的，不是偶发测量噪声，也不是“完全不能用 type”。

**其他观察**：在同一文件上后续多次 type（例如 `NICO_P2_ASCII_B1/B2/B3`）后，独立 Swift AX 读到的 `valueLength` 没有增长（9848→9848→9849→9849；+1 来自中间的 `press a`），而中间 `press Return` 之后的 `type "NICO_P2_ASCII_C1"` 又被写入。也就是 **同一动作有时成功、有时完全没写却都报 ok:true**；我们观察到的成功写入还包括 D2（中文）、E1、E2、F1–F3（保存后的字节/AX 全文可证；其中 E1/E2/F 系列曾因 elements 的 120 字符截断而一度看似失败，后用全文 AX 判定为已写入）。

**可能原因（未定位到根因，仅记录）**：当前系统输入源含 SCIM 中文输入法；`typeText` 以 `virtualKey: 0` 发 Unicode CGEvent（`NicoExec.swift:297-315`），可能被 IME/TextEdit 状态吞掉，而普通 keyCode 的 Return/a 能打破该状态。无论根因在 IME 还是 helper，helper 都在未验证写入的情况下返回 `ok:true`，对验收的“输入”判据是阻断。

代码侧解释：`type` 分支只做 `typeText` + `waitForSettle` 就无条件返回 `ok:true`（`NicoExec.swift:576-580`）；`waitForSettle` 不检查是否产生编辑（`NicoExec.swift:457-467`）；`typeText` 只 post CGEvent unicode 字符串（`NicoExec.swift:297-315`），失败不会被发现。**这是阻断级**：验收要求的“输入”不成立，模型/循环会得到成功假象并继续。

## 5. FAIL：前台 App 改变时命令被拒（B1）

设计 §5（design:89）要求“帧带 app，桥把 expectedApp 随命令发出，helper 比对当前前台 App 不一致则返回 ok:false ... skipped”；§7 P2 行（design:107）是硬验收。实现：

- 桥确实算了 `expectedApp`（frame 的 bundleId，否则 name）并放在 execute **params 顶层**：`lib/brain/executor.mjs:163-164`。
- Swift `dispatch` 只解出 `cmd/mode/frame/settleMs/scope`（`NicoExec.swift:638-644`），**没有读 `params["expectedApp"]`**。
- `executeCommand` 检查的是 `cmd["expectedApp"]`（`NicoExec.swift:490-496`）；而 grammar/loop/bridge 从不把 expectedApp 写进 cmd（全仓 grep：仅 executor.mjs:163-164 与 fake 的 params 检查）。

真实 helper 实测（TextEdit 前台，drive）：

```
# 用真实 frame + 普通 copy（此 helper 不支持 copy，helper 应在 App 检查后返回 unsupported summary）
MATCHING_FRAME:      {"ok":false,"summary":"copy is not supported by this helper version"}
# 把 frame.app 改成 com.example.not-frontmost（预期 should skip；实际没有）：
MISMATCHED_FRAME:    {"ok":false,"summary":"copy is not supported by this helper version"}
# 真正执行 focus（允许的 TextEdit 动作）但使用 stale frame：
STALE_FRAME_FOCUS:   {"ok":true,"summary":"focused element #10","hasFrame":true}
```

最后一次构成**实际改名/失配仍被接受并执行**：`focus #10` 的 summary 为 `focused element #10`、frame 已刷新、AXFocused 仍是 AXTextArea。若 App 的帧过期来自前景切换到别的 App，相同代码会向当前前台 App 发送点击/输入/按键（未在本次验收中尝试，因为安全边界只允许 TextEdit，MISMATCHED_FRAME 的 copy/focus 已足够证明检查不存在）。

**有条件的缓解**：显式 `scope` 能工作——`createNativeExecutor({scope:'com.example.not-frontmost'})` 对同一个 frame 返回：
```
{"ok":false,"summary":"frontmost app changed (expected com.example.not-frontmost, got com.apple.TextEdit/文本编辑); command skipped"}
```
对应 `NicoExec.swift:482-489`、Node options:`executor.mjs:33`。但 `scope` 默认 `''`（不启用），仅调用方主动传才生效，无法替代设计规定的默认 `expectedApp` 保护。**阻断。**

## 6. 模式

- **background（默认）**：把新 executor 默认 mode 断言为 background（`executor.mjs:25`）。真实 helper 下 `move/click/scroll/type(text)/press(key)` 全部 `ok:false` 并给出“needs drive mode”类 summary；前后指针位置 `480.0 300.0` 完全一致；失败无 frame。PASS。
- **dry-run**：`move/type` 返回 `ok:true, summary:"dry-run: move " / "dry-run: type "`，无 frame；指针不变；文件 hash 不变（`1dff99b358dded99` 前后一致）。PASS。
- **guide**：`type/move` 返回 `ok:true, summary:"guide: ..."`，无 frame；指针、文件 hash 均不变。PASS。
- **drive**：见真机段，focus/press/scroll/click fallback 成功，type 部分失败（B2）。其它坐标动作未在本轮有界范围内执行（只做静态审阅：`NicoExec.swift:550-618`）。
- 未知 mode 构造即抛 `unknown executor mode: bogus`（`executor.mjs:26`）。PASS。

**偏差（非阻断）**：
- **N1（模式越权）**：background 下真实 `open TextEdit` 返回 `{"ok":true,"summary":"opened TextEdit"}`（无 mode guard，`NicoExec.swift:607-611`），而 §5 说 Background “仅 AXPress / 元素 value / focus，不动指针”。虽然没动指针，但属于背景模式多做的动作（打开/激活 App）。`wait`/`inspect` 在 background 也可用，属非物理动作，影响较小。
- **N2**：dry-run/guide 在 `executeCommand` 的最前面 early-return（`NicoExec.swift:475-478`），因此不会做 `expectedApp`/`scope` 检查（检查在 482-496）。这些模式不产生副作用，风险低，但“每次派发前核对”的字面不满足。
- **N3**：drive 下 `press #N` 只做 AXPress，不向 `click #N` 那样在没有 AXPress 时回退中心坐标（`NicoExec.swift:520-525` 对比 523-544）；§5 的“AXPress 不支持时回退”文字未限定 verb。P4 的 point 在非 guide 模式无实现（直接落入 default unsupported）；dry-run/guide 只回显。
- **N4**：点击 #N 的 drive fallback 用 `(x - originX) + w/2`（`NicoExec.swift:539-540`），读出的 scale 未使用；在主屏 originX=0 时无误，但多显示器/非零主屏 origin 下可能偏。当前真机（origin 0）已验证成功。

## 7. 未覆盖 / 风险

- **“10 个任务无越权动作”未验证**：P2 仅 helper+桥，`grep` 表明 `lib/bin` 没有调用 `createNativeExecutor` 的生产代码（voice/planner 接入属 P3）；无法从真实任务路径发起 10 个任务。题目把真机测试限制在单一 TextEdit 临时文件且列出的动作范围内，因此没有用测试替身冒充该判据。加上 B1 使默认的前台 App 保护失效，这项不能记 PASS。
- **“任务外不抓屏”只验证桥层**：构造/idle 不 spawn、无 captureDir、无 timer、无生产调用。voice 路径中“松键前不抓屏”的端到端行为要等 P3 才能验。
- **无超时**：`call()`/Swift 均无请求截止时间；helper 的 capture 或 AX 若阻塞，调用会挂起（除非 caller 有 AbortSignal 且只需 runTask 及时返回）。我们的 hang 场景在 abort 下 50ms 返回，但不 abort 就会一直 pending。
- **成功动作 + 刷新失败**：`executor.mjs:166-173` 在 execute 返回 ok 后才 capture/elements；若这两步之一抛错，`execute` 会 reject，但物理动作已经发生。上层得到“失败”，可能重试导致重复动作。未在本轮实测。
- **typeText 的 UTF-16 20 单元分块**可能在边界拆开代理对（emoji）导致坏字符（`NicoExec.swift:298-314`，静态风险）。
- **退出 handler**：`c.on('exit')` 无条件 `failAll`（`executor.mjs:85-89`），理论上旧 child 退出时若已 spawn 新 child，会误拒绝新 child 的 pending（时序罕见，未复现）。
- **spawn 错误恢复**：`c.on('error')` 只 `failAll` 不清 `child`（`executor.mjs:84`）；我们只验证了 `existsSync` 缺失的路径（明确 `native executor helper not found`）与正常可执行 helper，未验证 EACCES 后能否恢复。
- **test 覆盖缺口**：fake helper 与真实 helper 的 expectedApp 字段位置不同（见第 1 节）——这是 B1 漏检的直接原因；真实 helper 只有 status 测试，没有 execute/capture/elements 的真机自动测试。
- 通过项中，“打开 App”是 shell `open -a` 完成，不是 executor 的 `open` 完整链路；executor 的 `open` 只在 background 用 `TextEdit` 验证了被放行（N1）。

## 8. 复验建议

1. 修正 Swift：在 `dispatch("execute")` 中读取 `params["expectedApp"]` 并传入 `executeCommand`，不要依赖 `cmd`；同时让 fake helper 与真实 helper 字段一致，并加一个至少用真实 helper（或同构 wrapper）的 expectedApp 拒绝测试。
2. 修复 type 的静默丢失：确保 CGEvent unicode 输入可靠写入（或改用可验证的写入路径）并在 helper 层验证（至少确认文本确实变化；失败必须返回 `ok:false`），补 TextEdit 真机回归。可复现起点：`/tmp/nico-p2-accept.xrFjpK/typetimeline.mjs`（focus→type 丢弃、Return→type 成功）。
3. 可选：按 §5 收紧 background 的 `open`；让 dry-run/guide 前台检查一致；加请求超时；让 press #N 的 AXPress 失败也回退。
4. 修复后，按 §8 换新的无上下文子 Agent 复验，并补做“10 个任务无越权动作”的可行验证。

## 附：本轮临时证据位置

- `/tmp/nico-p2-accept.xrFjpK/targeted.mjs` + `adv-helper.mjs`（懒启动/崩溃/取消/分片）
- `/tmp/nico-p2-accept.xrFjpK/probe.mjs`、`probe.json`、`frames/`（capture/AX）
- `/tmp/nico-p2-accept.xrFjpK/appcheck.mjs`（expectedApp 失配）
- `/tmp/nico-p2-accept.xrFjpK/step1-focus.mjs`、`step2-type-save.mjs`、`cleantype.mjs`、`axsearch.swift`（真机与 AX 全文）
- `/tmp/nico-p2-accept.xrFjpK/typetimeline.mjs`、`axdump.swift` + 编译出的 `axdump`（受控 type 丢失实验、完整 AX 比对）
- `/tmp/nico-p2-accept.xrFjpK/scrolltoend.mjs`、`clicktest.mjs`、`modes.mjs`、`pointer.mjs`（滚动/点击/模式）
- `/tmp/nico-p2-accept.xrFjpK/node-test.log`（全量测试日志）
- 冒烟临时文件：`/tmp/nico-p2-accept.xrFjpK/nico-p2-smoke.txt`
