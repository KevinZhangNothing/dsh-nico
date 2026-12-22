# Nico 会话列表刷新按钮（2026-12-22）

## 需求

在桌面卡通人物左侧增加与「新会话」对称的按钮，刷新当前 DeepSeek Harness App 的工作区会话列表。

## 方案

- `native/bubble.swift`：新增 `refreshSessionsButton`（文字「刷新会话」）。`layoutButton()` 里以 model.js 回传的头部中心 `headX` 为轴：新会话按钮左缘 = hx + 20（宽 62），刷新会话按钮右缘 = hx − 20（宽 74），两者顶边同高；无头部坐标时分别钉右上/左上角。点击 `refreshSessionsClicked()` 向 stdout 写一行 `{"event":"refresh-sessions"}`（与 new-session 同一通道）。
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