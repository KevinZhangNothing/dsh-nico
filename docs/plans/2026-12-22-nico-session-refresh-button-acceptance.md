# Nico 会话刷新按钮（v1.1.4 / 0467582）验收报告

- 日期：2026-12-22
- 对象：`0467582 feat(overlay): add symmetric Refresh Sessions button next to the character`，`package.json` 版本 1.1.4；验收时工作区干净。
- 方式：只读代码审阅、全量单测、Swift 编译、只读几何核对；未重载宿主、未点击真机 UI、未启动 daemon、未改用户数据。

## 总体结论：FAIL

阻断 1 项：**布局 clamp 使要求的头部中心对称（左右各 20pt 间距）在真实人物窗宽度下无法成立**。功能链（点击→事件→bump→轮询→refresh）和 282 项测试本身通过。

## 逐项证据

### 1. 按钮、点击与事件分流 —— PASS

- `native/bubble.swift:216-235` 创建并 `charBox.addSubview(refreshSessionsButton)`；title「刷新会话」，target/action 指向 `refreshSessionsClicked`。`native/bubble.swift:329-332` 的该 handler 只有一行 `FileHandle.standardOutput.write({"event":"refresh-sessions"}\n)`，不调用 `new-session` handler。新会话仍走原 `newSessionClicked()`（324-327）。
- `lib/index.js:430-434`：`refresh-sessions` 分支先于 `obj?.event !== 'new-session'` 判断（435），只 `refreshHub.bump()` 后 `return`，不会落到创建/轮换会话的代码。
- `test/session-refresh-wiring.test.mjs:8-22` 对 action、stdout 文案、`charBox.addSubview`、对称公式做了静态断言。

### 2. 布局对称性 —— FAIL（阻断）

- 代码的**目标公式**符合设计：`native/bubble.swift:301-315` 中宽 62/74、顶边同高；有 `headX/headY` 时 `nx = hx + 20`、`rx = hx − 20 − 74`，即两按钮内缘距头部中心各 20pt；无头坐标时刷新会话钉左上（x=8、y=`b.height − 30`），新会话钉右上（x=`b.width − 76`）。
- 但 `native/bubble.swift:316-319` 对两个按钮**分别**做 8pt 窗口边界 clamp。人物窗在 `fitCharacterToContent()` 后宽度被收窄为 model 的 `getBounds()` 宽：本机 pixi-live2d-display 0.4.0（`~/.dsh/nico/rt/overlay/cubism4.min.js`）的 Live2DModel `_calculateBounds` 用 4096×4096 画布框，`getSize()` 返回 CanvasWidth/CanvasHeight，因此 `model.js:115-131` 的 `contentWidth = 0.95 × innerHeight`（只读 CGWindowList 实测运行的 1.1.3 overlay 窗口 180×189pt，NSScreen 主屏 visibleFrame 高 1050 → `charH=0.18×1050=189`，`0.95×189=179.55`，吻合）。`CHAR_H_MAX=193.5` → 窗宽上限仅 183.8pt。
- 非 clamp 的对称位置需要 `rx ≥ 8` → `hx ≥ 102` → **窗宽至少 204pt**；183.8pt 上限内永远达不到。用真实窗宽 180、headX=90 代入：`rx = max(−4, 8) = 8`（刷新按钮占 8..82），`nx = min(110, 180−70) = 110`（新会话占 110..172）；**左侧内缘距头部中心 8pt，右侧 20pt**，左右不等于 20pt。第二块屏 visibleFrame 高 950 → 窗宽约 162.5、hx≈81.2，左侧间距约 −0.8pt（刷新按钮越过头部中心线约 0.8pt），右侧约 11.2pt。更窄时（如 vfH=850 → 窗宽≈145.3、hx≈72.7）两按钮还会重叠约 6.7pt（公式推导，未实机复现）。
- 现有布线测试只报销正则（`test/session-refresh-wiring.test.mjs:16-18`），没有对 `layoutButton()` 的 clamp 后实际 frame 做数值测试，因此没暴露此问题。

### 3. Host route 与 seq —— PASS

- `lib/session-refresh.mjs:16-40`：`createSessionRefreshHub()` 用闭包 `seq=0`，`bump()` 单调 +1；`route()` 返回 `{kind:'exact', path:'/dsh-nico/session-refresh/seq', auth:'required', handler}`；handler 对 GET/HEAD 返回 200、`application/json`、`Cache-Control: no-store`，其它方法 405（Allow: GET, HEAD）。
- `lib/index.js:218-234`：`ctx.inject(['webServer'], child => child.effect(() => child.webServer.register(refreshHub.route()), …))`，与 dsh-context-saver 的 `/dsh-context-saver/config` 路由同模式。查安装包 app.asar 的 `dsh-host-webserver/src/index.ts:120-124,780-782` 确认 `WebRoute.kind:'exact'`、`auth:'required'` 是受支持的写法。
- `test/session-refresh-hub.test.mjs` 覆盖单调 seq、GET JSON/no-store、405、route 字段、真 HTTP 往返，全部通过。

### 4. Client 轮询 —— PASS

- `lib/client.js:464-493`：启动时 `void tick()` 立即轮询；第一次拿到有效数字 seq 只设 `lastSeq` 后返回（479-480），之后 seq 不变不 refresh，变化才调用 `sessions.refresh()`（480-484）。
- 失败容忍：`fetch` 抛错/非 ok/JSON 失败/seq 非数字都直接 return，`finally` 复位 `inFlight`，`lastSeq` 不变，下个 1s tick 再试（469-485）。`document.visibilityState === 'hidden'` 时跳过（471）。`setInterval(tick, 1000)`（487），`stopPolling` 置 `disposed` 并 `clearInterval`（489），由 `ctx.effect(..., 'dsh-nico:session-refresh-poll')` 注册（490）。
- 只刷新列表：不调用 `resetSession/createSession/ensureSession/prompt/runCommand` 等。`ctx.get('sessions')` 不依赖 inject 声明（Cordis `reflect.get` 源码确认可直接读取）；读取安装包 `dsh-api-session-controller/lib/client.js` 确认 `sessions.refresh()` → `manager.refreshList()` → `remote.session.list({})`，只合并 baseline，不创建/切换/发送消息。
- `test/session-refresh-client.test.mjs` 用 vm：首响应基线、仅 seq 变化刷新、失败/非 ok/坏 body 容忍、sessions 缺失容忍，全部通过。

### 5. 全量测试与编译 —— PASS

- `node --test`（仓库根目录）：`tests 282 / suites 0 / pass 282 / fail 0 / cancelled 0 / skipped 0 / todo 0`，退出码 0。
- `swiftc -O native/bubble.swift -o /tmp/bubble-check`：退出码 0，产物 Mach-O 64-bit arm64。

## 未覆盖 / 风险

- 未按下已知限制验证真机：运行中的 DSH 桌面宿主仍为 1.1.3 插件、无重载，**未做真机点击、seq 变化、侧边栏实际重新拉取**的端到端验证，也未验证 1.1.4 路由在 Active Host 上的 401/200 行为（仅代码/安装包 API 静态核对）。
- 客户端测试为 vm + stub（无真实 DOM/React/真实 sessions 服务）；hub 测试用 node:http 裸 server，未覆盖 webServer auth 准入。
- 非阻断风险：轮询 fetch 无超时，若请求永久挂起则 `inFlight` 永远为 true，轮询静默停摆；`lastSeq` 在调用 `sessions.refresh()` 前已更新，`refresh()` 若抛错不会自动重试，要等下一次 bump；`ctx.effect` 若不存在，cleanup 没有注册（当前宿主已有 ctx.effect，其他代码亦在用）。
- 文档 nit：README.en.md 新句多一个 `)`（非阻断）。

## 阻断项

1. `native/bubble.swift:316-319` 的独立边界 clamp 破坏了设计要求的头部中心对称：按当前真实确认的 180pt 人物窗，刷新按钮只能钉在 x=8..82，新会话按钮在 x=110..172，内缘距头部中心为 8pt vs 20pt；窗宽上限 183.8pt，不可能同时满足两侧 20pt。需要在实现上处理 clamp 与对称的冲突（或在验收标准上放宽），并补数值布局测试。
