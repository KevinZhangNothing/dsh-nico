# Nico 会话列表刷新按钮（2026-12-22）

## 需求

在桌面卡通人物左侧增加与「新会话」对称的按钮，刷新当前 DeepSeek Harness App 的工作区会话列表。

## 方案

- `native/bubble.swift`：新增 `refreshSessionsButton`（文字「刷新会话」）。`layoutButton()` 调用纯函数 `nicoButtonLayout(width:height:headX:headY:)`：新会话按钮宽 62、刷新会话按钮宽 74，**共同内缘间距 gap = max(0, min(cx − 8 − refreshW, (width − 8 − newW) − cx))**，左缘 rx = cx − gap − refreshW、右缘 nx = cx + gap，所以两个按钮的内缘到头部中心严格相等（头部贴边时 gap 可降到 0）；窗口窄到连 0 间距都放不下（width < 8*2+74+62）时退回左上/右上两角。首版写死 20pt 间距在真实人物窗宽（约 180pt）下被窗口边界截断而不对称，第二轮验收指出后改成共享 gap（v1.1.5）。点击 `refreshSessionsClicked()` 向 stdout 写一行 `{"event":"refresh-sessions"}`（与 new-session 同一通道）。
- `lib/session-refresh.mjs`：`createSessionRefreshHub()` 维护单调递增的 `seq` 和一条 exact web route `/dsh-nico/session-refresh/seq`（`auth: 'required'`，`Cache-Control: no-store`，返回 `{seq}`）。
- `lib/index.js`：宿主 apply 时 `ctx.inject(['webServer'], child => child.effect(() => child.webServer.register(refreshHub.route())))`（与 dsh-context-saver 的 config 路由同一模式）。`bubbleEventHandler` 收到 `refresh-sessions` 时 `refreshHub.bump()`。
- `lib/client.js`：web client 插件每秒（页面可见时）`fetch('/dsh-nico/session-refresh/seq')`；首次响应只记基线，之后 seq 变化就调用 `ctx.get('sessions').refresh()`。DSH 的 `ISessions.refresh()` 会走 `remote.session.list({})` 拉一份新的完整 baseline 并更新侧边栏列表（见 @deepseek-ai/dsh-api-session-controller 源码：sessions/service.ts#refresh、sessions/manager.ts#refreshList）。轮询失败静默并在下个 tick 重试；页面卸载时清除定时器。不切换、不新建会话，不发消息。

## 验证

- `swiftc -O native/bubble.swift` 编译通过。
- 新增 `test/session-refresh-{hub,client,wiring}.test.mjs`：seq 单调、真实 HTTP 返回 JSON/no-store、非 GET 405；client 首次记基线、seq 变化才 refresh（vm 加载 lib/client.js）；bubble.swift 左右对称布局与事件接线静态断言。
- 全量 `node --test` 281 项通过。
- 桌面宿主 webServer 已验证会提供插件自定义 exact 路由（`/dsh-context-saver/config` 在运行中的端口上返回 401 auth required）。新路由安装并重载后同理。

## 未在运行中宿主内点按验证

需要安装 v1.1.4 并重载/重启 DSH 宿主后，按钮点击 → seq 变化 → 侧边栏刷新才会发生；本轮未强制重启用户桌面应用。

## 验收记录

- 第一轮：全新无上下文 subagent `refresh-accept` 判 FAIL：`layoutButton()` 两个按钮各自限位，真实人物窗约 180pt 宽时左侧间距 8pt、右侧 20pt，设计声称的对称不成立。已把布局改成共享 gap 的纯函数 `nicoButtonLayout`，新增 `test/session-refresh-layout.test.mjs`（提取该 Swift 函数真实编译运行，对 180/179.55/176/204/1000/300（含头部贴边）/120 无头部/高度贴边 等 10 组输入验证：按钮越界 false、左右内缘等于头部中心且相等、角落兜底正确）。全量 `node --test` 283 项通过。
- 第二轮：全新无上下文 subagent `refresh-reaccept` 判 **PASS WITH ISSUES（无阻断项）**：独立抽取 Swift 布局函数真实编译并扫掠 108,947 组窗口宽/头部位置，BAD 0（180pt 宽下 rx=8、nx=98，内缘距头各 8pt）；全量 283/283 通过；swiftc 编译 bubble.swift 通过；刷新事件、exact 路由、client 轮询与 refresh() 均未回退。报告见 `docs/plans/2026-12-22-nico-session-refresh-button-acceptance-round2.md`。非阻断：一处 Swift 注释仍写「最小 2pt」（实现 minGap=0）；布局测试阈值多写 2pt，独立扫掠已证明实现正确；宽度<152pt 时角落兜底两按钮会重叠（接受的设计退化）；轮询无超时、refresh 失败不重试。
- 已知限制：安装并重载/重启 DSH 宿主后才能在运行中的桌面应用里点按验证；未由本轮重启宿主。