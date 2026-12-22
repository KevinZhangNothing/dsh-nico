# P3 语音与模型接入独立验收报告

- 日期：2026-12-22
- 验收者：全新无上下文 subagent p3-accept（未参与实现；只依据设计文档、实现计划、仓库与可运行命令）
- 依据：docs/plans/2026-12-22-nico-freefall-design.md §1–§3、§4、§6、§7 P3 行、§8、§10；docs/plans/2026-12-22-nico-freefall.md P3 段
- 本轮范围：lib/brain/runner.mjs、lib/brain/model.mjs、lib/voice.mjs（brainRun 注入/回退/cancelTurn abort）、lib/index.js 与 bin/nico.js 的构造接线、lib/dsh.mjs 的 renderPatch image input、相关测试。P4 不在范围。
- 验收期间未修改实现、测试或既有文档；唯一写入仓库的是本报告。验收开始时工作区已有 M bin/nico.js, lib/dsh.mjs, lib/index.js, lib/voice.mjs, package.json 与未跟踪的 P1/P2/P3 文件。
- 证据脚本：/tmp/p3-accept-checks.mjs（11 项）、/tmp/p3-accept-voice-e2e.mjs（2 项）、/tmp/p3-accept-edges.mjs、/tmp/p3-accept-config.mjs、/tmp/p3-accept-real-planner.mjs、/tmp/p3-accept-smoke.mjs；真实冒烟状态 /tmp/p3-accept-state.txt、日志 /tmp/p3-accept-brain-run.jsonl。

## 总体结论：PASS WITH ISSUES

**无阻断项。** P3 的四条判据（「往下滚」零模型请求；松键后首行在规划流结束前派发；旧 DSH 路径可回退；模型不可用时回退 DSH）全部独立复现通过；全量 node --test 234/234 通过；真实配置下的一次纯文本模型请求成功；有界 TextEdit 真机冒烟通过（真实 createBrainRunner + 真实 planner 模型 + 原生 executor；每次动作前确认前台 com.apple.TextEdit）。

非阻断问题 3 条见 §3（N1–N3）：前两条是回退边界的细节（失败动作后模型出错仍回退；no-progress 不回退），第三条是 runner 关闭时未接 close() 的资源释放问题。

## 1. 判据逐项

| # | 检查项 | 结果 | 关键证据 |
|---|---|---|---|
| 1 | 「按回车」「往下滚」「再滚一点」零模型请求（fake planner 与 HTTP 计数） | **PASS** | /tmp/p3-accept-checks.mjs：plannerCalls=0、HTTP requests=0，executor 仅 press(Return)/scroll/scroll，capture=2；voice→runner→HTTP 脚本中「往下滚」HTTP requests=0、legacy=0 |
| 2 | 非即时任务流式规划，首行命令早于流结束派发（经 runner 接线） | **PASS** | fake planner 在 yield 首行后阻塞等 execute，execute 后才 yield done；真实 HTTP SSE 服务器在响应仍打开时看到 execute（dispatchedBeforeServerEnd=true），请求数=1 |
| 3 | brain 未处理 / 模型失败（无已执行动作）回退旧 DSH _runCommand | **PASS** | 无 planner：handled:false，capture=0、execute=0；HTTP 500 与 SSE error 在动作前失败：handled:false、error 含原因、execute=0；voice 下 _runCommand 被调用 1 次 |
| 4 | 模型不可用时回退 DSH | **PASS** | 同 #3；另有 brainRun 抛异常 → _runCommand 1 次、spoken=["legacy"] |
| 5 | NICO_BRAIN=0 关闭 brain | **PASS** | voice 测试：brain calls 0、legacy 1；已随全量测试与独立脚本验证 |
| 6 | cancelTurn() abort 在途 brain 任务 | **PASS** | voice→runner 的在途 planner 收到 abort；_onUp 在 1.5s 内 resolve、execute=0、无 reply/TTS；_brainAc 清空 |
| 7 | 语音只在松键后的最终转写之后调用 brainRun（静态） | **PASS** | lib/voice.mjs 中 _brainRun 只出现在构造保存（:76）与 _onUp 的最终转写/取消判定/等待松键之后（:297–311）；录音期间只有 STT 的 early/preview（:142–181），early.mjs/preview.mjs 无 brain 引用 |
| 8 | buildPlannerMessages 含元素表与前台 App 信息 | **PASS** | 独立调用含 Task: T、Front app: TextEdit (com.apple.TextEdit)、#7 AXButton "Save"；runner 的 fake planner 收到 ctx.app.bundleId=com.apple.TextEdit、ctx.elements.size=1；lib/brain/prompt.mjs:53-76、loop.mjs:104,255 |
| 9 | lib/dsh.mjs renderPatch 模型条目补 input: [text, image] | **PASS（静态）** | lib/dsh.mjs:157-159：models 条目的 - id / name / input: [text, image] 在同一 provider 块内；未通过真实 headless 启动复验（见 §4） |
| 10 | 真实模型配置解析 + 一次纯文本/只读 planner 请求 | **PASS** | route={provider:"nothing-llm",model:"qwen3.8-27b"}，endpoint=http://llm.nothing.local/v1，apiKeyEnv=DSH_LARK_NOTHING_LLM_API_KEY，credentialPresent=true；无 executor 直接遍历 planner 一次：TEXT="done \"ok\""、384ms |
| 11 | 有界 TextEdit 真机冒烟 | **PASS** | 见 §2.4：真实 planner 输出 click #10 → type → press cmd+s → done；文件读回 17 字节 P3_CHECK_217d245b；随后「按回车」planner delta=0；每次动作前前台=com.apple.TextEdit；结束 pkill -x TextEdit |
| 12 | 全量 node --test | **PASS** | tests 234 / pass 234 / fail 0（§2.1） |

## 2. 证据

### 2.1 全量测试

~~~
$ cd /Users/kevin/Desktop/Nothing/dsh-plugins/dsh-nico && node --test
ℹ tests 234
ℹ suites 0
ℹ pass 234
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 7583.015417
~~~

（包含 P3 四个测试文件：test/brain-model.test.mjs、test/brain-runner.test.mjs、test/brain-voice-route.test.mjs、test/brain-runner-http.test.mjs。）

### 2.2 独立 /tmp 行为检查（node /tmp/p3-accept-checks.mjs）

~~~
PASS instant key/scroll/repeat: planner zero, HTTP zero, executor action only
PASS runner streams: first line executes before planner generator resumes
PASS runner streams over real HTTP SSE: dispatch happens before server ends response
PASS no planner -> handled:false, no capture/execute (DSH fallback)
PASS HTTP 500 model failure before any action -> handled:false (DSH fallback)
PASS SSE error event before any action -> handled:false
PASS voice falls back to legacy _runCommand when brain returns handled:false or throws
PASS NICO_BRAIN=0 disables the injected brain entirely
PASS voice.cancelTurn aborts an in-flight runner+planner task and resolves promptly
PASS buildPlannerMessages includes task, front app (name+bundleId) and element table
PASS host planner maps text-delta and includes app/elements in text
FAILED=
TOTAL=11 PASS=11
~~~

其中流式用例的时序设计：planner 在 yield "press Return\n" 后 await firstExecuted（2s 超时），只有 executor 已执行才 resolve；执行时记录 doneYielded===false。若 runner 要等流结束才派发，会产生 2s 超时 FAIL；实际通过。SSE 用例：本地 HTTP 服务器写完首行事件后保持响应打开，等 firstExecuted 才写 done 并结束；dispatchedBeforeServerEnd=true，请求数=1。

独立 voice→runner→HTTP 端到端（node /tmp/p3-accept-voice-e2e.mjs）：

~~~
PASS voice→runner instant 往下滚: HTTP requests=0, execute=scroll, legacy=0, spoken=["好了。"]
PASS voice→runner planner 帮我搜索一下: HTTP requests=1, legacy=0, spoken=["planner-http-ok"]
~~~

### 2.3 真实配置与真实模型（只读）

~~~
$ node /tmp/p3-accept-config.mjs
route= {"provider":"nothing-llm","model":"qwen3.8-27b"}
endpoint= {"baseUrl":"http://llm.nothing.local/v1","apiKeyEnv":"DSH_LARK_NOTHING_LLM_API_KEY"}
credentialPresent= true credentialLen= 25 envName= DSH_LARK_NOTHING_LLM_API_KEY
planner= function
settingsKeys= [ 'greeting', 'reasoning', 'stt', 'tts' ]
reasoningModel= qwen3.8-27b provider= nothing-llm

$ node /tmp/p3-accept-real-planner.mjs   # 无 executor，直接遍历 planner 一次；frame=null（纯文本）
"done"
" \"ok\""
TEXT="done \"ok\""
ELAPSED_MS=384
~~~

这证明 readRouteSettings / readEndpointFromProfiles / readCredential / createPlannerForRoute 在当前真实配置下解析成功，createOpenAiPlanner 能发一次真实 /chat/completions 请求并产出文本；本次没有执行任何工具动作。

### 2.4 有界 TextEdit 真机冒烟

- 临时空文件：/tmp/p3_check_1797916968_217d245b.txt，token P3_CHECK_217d245b（openssl rand -hex 4）；open -a TextEdit <file>；lsappinfo front → com.apple.TextEdit；文件之前 0 字节。未使用 osascript。
- 脚本 /tmp/p3-accept-smoke.mjs：createBrainRunner({ planner: 真实 createPlannerForRoute({}) + 调用计数, executorInstance: 原生 executor 的 guard 包装 })；guard 在每次 execute 前用 lsappinfo front 断言 com.apple.TextEdit，并在 execute 前后检查动作范围（只允许 focus/type/文本内 press/元素 click/wait/meta；不允许 open、屏外操作或 cmd+q 等）和结果 frame.app；违例会 abort。未发生违例。
- 实际结果（原文摘要）：

~~~
PLANNER_RESULT={"handled":true,"ok":true,"reply":"输入 P3_CHECK_217d245b 并保存","reason":"done","via":"planner","commands":[{"verb":"click","raw":"click #10","status":"ok"},{"verb":"type","raw":"type \"P3_CHECK_217d245b\"","status":"ok"},{"verb":"press","raw":"press cmd+s","status":"ok"},{"verb":"done","raw":"done \"输入 P3_CHECK_217d245b 并保存\"","status":"done"}],"turns":1}
PLANNER_CALLS_AFTER_TASK=1
ACTIONS=[
 {"n":1,"verb":"click","raw":"click #10","el":10,"frontBefore":"com.apple.TextEdit","ok":true,"summary":"clicked element centre (drive fallback)","frameApp":"com.apple.TextEdit"},
 {"n":2,"verb":"type","raw":"type \"P3_CHECK_217d245b\"","text":"P3_CHECK_217d245b","frontBefore":"com.apple.TextEdit","ok":true,"summary":"typed 17 chars via clipboard paste fallback","frameApp":"com.apple.TextEdit"},
 {"n":3,"verb":"press","raw":"press cmd+s","key":"Cmd+S","frontBefore":"com.apple.TextEdit","ok":true,"summary":"pressed Cmd+S","frameApp":"com.apple.TextEdit"}
]
DISK_BEFORE=""
DISK_AFTER_TASK="P3_CHECK_217d245b"
DISK_HAS_TOKEN=true
INSTANT_RESULT={"handled":true,"ok":true,"reply":"好了。","reason":"instant","via":"instant","commands":[{"verb":"press","raw":"按回车","status":"ok"}]}
PLANNER_CALLS_BEFORE_INSTANT=1
PLANNER_CALLS_AFTER_INSTANT=1
INSTANT_PLANNER_DELTA=0
VIOLATION=null
FRONT_AT_END=com.apple.TextEdit
CLOSED=ok
~~~

- 运行后独立读回：SIZE=17、CONTENT=P3_CHECK_217d245b、TOKEN_ON_DISK=yes；pkill -x TextEdit 后 TEXTEDIT_STOPPED，前台回到 Finder。
- 首次全量测试结果：tests 234 pass 234 fail 0。临时文件、状态与日志均在 /tmp。

### 2.5 静态代码核对（行号）

- 触发保持「按住右⌘说话、松开提交」：lib/voice.mjs:91-92（热键 down/up 分别设置 _cmdHeld 与调用 _onUp）、:121-123（按住时 _autoSubmit 不提交）、:285-287（转写后若键仍按住等待松键）。
- brainRun 只在最终转写之后：lib/voice.mjs:240-255 取 early/full 转写 → :265 发 transcript → :271-284 先处理取消句 → :285-289 等松键 → :297-311 调用 _brainRun；lib/voice.mjs 中 _brainRun 只有构造保存（:76）和这一处调用。录音阶段 early/preview 仅做 STT（:142-181）；lib/early.mjs、lib/preview.mjs 无 brain 引用（grep 无命中）。
- instant 快路径：lib/brain/runner.mjs:47-74（matchInstant、仅 scroll/repeat 才 capture、gate.assess、execute）；:52-60 先匹配再决定是否取帧。
- 非即时流式：lib/brain/runner.mjs:82-111 取首帧/元素表后传入 runTask；lib/brain/loop.mjs:263-278 逐分片 feed，:245-248 行到即启动 gate 并 wake()，:119-198 dispatcher 立即 execute，:277 done 后不再读流，:287 等队列排空。
- 回退：lib/brain/runner.mjs:81 无 planner → handled:false；:113-117 reason===error 且无 status===ok 的命令 → handled:false；lib/voice.mjs:312-314 未 handled → _runCommand。
- abort：lib/voice.mjs:297-310 创建/清理 _brainAc 并传 signal；:351-355 cancelTurn abort 它；lib/brain/runner.mjs:112,122 aborted → handled aborted。
- 模型：lib/brain/model.mjs:13-20 读 settings.reasoning；:23-38 读 credentials.yaml 的 refs；:41-72 读 profiles provider baseURL/apiKeyEnv；:74-86 把 frame 文件转 data:image/jpeg;base64,... 并附在最后一条 user 消息；:89-100 默认 reasoning_effort='none'；:106-130 host planner ctx.llm.stream 映射 text-delta；:134-148 路由选择。lib/brain/openai-stream.mjs:84-142 用 stream:true、/chat/completions、SSE 增量 yield。
- Prompt：lib/brain/prompt.mjs:38-80；App 在 :53-60，元素表在 :61-76；lib/brain/loop.mjs:104,255 把 app: currentFrame?.app 与 elements 传给 plan；lib/brain/executor.mjs:167-178 capture 返回带 app 的 frame，elements 返回 {elements, app}。
- 接线：lib/index.js:357-372 建 planner（ctx.get?.('llm')）与 runner，注入 brainRun；bin/nico.js:49-64 daemon 同样（无 llm 时只尝试端点 planner，无则回退）；lib/dsh.mjs:157-159 生成模型条目的 input: [text, image]。

## 3. 非阻断问题

**N1（回退边界，潜在重复动作）**：lib/brain/runner.mjs:113 用 !result.commands?.some(c => c.status === 'ok') 判断「无已执行动作」。已派发但执行返回 ok:false 的命令 status 是 error，若随后模型流出错，仍会 handled:false → voice 回退 DSH 重跑整句。独立证据 /tmp/p3-accept-edges.mjs：先 press Return 执行返回 {ok:false}、再抛流错误 → FAILED_ACTION_THEN_ERROR={"handled":false,...}、FAILED_ACTION_EXEC_CALLS=1。设计 §6 措辞是「模型在任何动作前失败」才回退；这里已有动作派发。对 P3 验收判据不构成阻断（正常成功/纯失败路径已通过），但可能重复副作用，建议 P4 前把判定改成「是否派发过任何命令」。

**N2（回退边界，空回复不回退）**：planner 流结束却没有任何命令（或只有 say/note/task 元命令）时 runTask 返回 no-progress，lib/brain/runner.mjs:112-120 只在 reason==='error' 时回退；因此返回 handled:true, ok:false, reply:'没完成。' 而不会走 DSH。独立证据 /tmp/p3-accept-edges.mjs：EMPTY_PLANNER={"handled":true,"ok":false,"reply":"没完成。","reason":"no-progress",...}；META_ONLY 同理。这符合实现计划写的「无已成功动作」，但设计 §6 的「planner 未处理」若包含空输出，则应回退。非阻断，建议明确是否把 no-progress 视作未处理。

**N3（资源释放）**：createBrainRunner 暴露 close()（lib/brain/runner.mjs:132），但宿主 dispose（lib/index.js:483-489）与 bin/nico.js 都不调用，brainRun 闭包也没有保留 runner 引用；原生 helper 首次任务后 spawn，可能在插件停用/进程退出前一直存活。P3 判据未要求，非阻断。

## 4. 未覆盖 / 风险

- **host planner 未走真机**：当前真实配置会解析到端点并走 createOpenAiPlanner，所以 createHostPlanner（ctx.llm.stream）只做了 fake llm 的单测与独立脚本；未在本机实际 DSH llm 服务上验证 chunk 形状与 ctx.get('llm') 的运行期取值。
- **DSH 回退只用 stub 验到调用**：NicoVoice 注入 stub runCommand 计数证明 _runCommand 被调用；未启动真实 DSH 会话验证回退后的回答（旧路径本身未改）。
- **renderPatch 仅静态核对**：未实际启动 headless DSH 读取生成 patch 并确认模型按 image 输入加载；lib/dsh.mjs:147-160 也只在有 endpoint 时才生成 provider 模型条目（无 endpoint 时复用宿主定义，按设计如此）。
- **真机冒烟范围有限**：仅 qwen3.8-27b、TextEdit、单轮一条任务 + 一条 instant Return；未覆盖多轮、坐标优先的纯视觉任务（本次模型用 click #10 元素而非坐标）、其他 App、录音/STT 真机路径（STT/pyaudio 不在本次 smoke 范围内）。
- **未运行构建**：本轮未重建 Swift helper（P2 已验）；使用仓库现有 native/executor/nico-exec 192,984 bytes。
- 验收工具只读：readRouteSettings 与配置探针仅打印非敏感摘要（未打印 credential 值）。

## 5. 验收结论

**PASS WITH ISSUES（无阻断项）。** P3 判据全部满足：即时命令零模型、首行动作早于规划流结束、旧 DSH 回退可用、模型不可用可回退 DSH；全量 234/234；真实模型只读请求成功；有界 TextEdit 真机冒烟通过。遗留 N1–N3 与 §4 的未覆盖范围交后续处理。
