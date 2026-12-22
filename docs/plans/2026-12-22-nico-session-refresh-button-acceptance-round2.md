# Nico 会话刷新按钮（v1.1.5 / b1fa77d）第二轮验收报告

- 日期：2026-12-22
- 对象：`b1fa77d fix(overlay): fit refresh and new-session buttons symmetrically in the narrow character window`，`package.json` version 1.1.5；写报告前工作区干净（`git status --short` 空）。
- 方式：独立只读代码审阅 + 全量单测 + Swift 编译 + 自写 /tmp Swift 几何探针。未参与实现，未重载/重启 DSH 宿主，未操作桌面窗口，未改用户数据。

## 总体结论：PASS WITH ISSUES（无阻断项）

上一轮唯一阻断（人物窗约 180pt 宽时左右内缘距头部中心 8pt vs 20pt）已真正消除：在真实窗口宽度 180 / 179.55 下两按钮内缘到原始 headX 的距离相等，按钮完整落在 `[8, width-8]` 内；头部贴边、极窄窗口角落兜底均按设计工作。功能链、路由、轮询与构建测试均通过。

**阻断项：无。** 非阻断问题见文末。

## 1. 上一轮阻断复核 —— PASS（已修复）

实现：`native/bubble.swift:138-158` 的 `nicoButtonLayout`；`layoutButton()` 在 `:338-343` 直接使用它的 `newX/refreshX/y`。条件 `width >= margin*2 + refreshW + newW + minGap*2`（=152）、`minGap = 0`；可行时先把头部中心夹到 `[82, width-70]`，再用同一个 `gap = max(minGap, min(cx - 8 - 74, (width - 8 - 62) - cx))` 算 `rx = cx - gap - 74`、`nx = cx + gap`；不可行或无头坐标时走 `rx=8`、`nx=width-8-62` 的角落兜底。最后两行 8pt 边界 clamp 在头部模式不会改变上述对称结果（独立扫掠证实）。

独立探针：从 `native/bubble.swift` 的 `<button-layout>` 块原样抽取上述 Swift，与 AppKit 一起真实编译运行（`swiftc -O -swift-version 5`，Apple Swift 6.4.4），不依赖仓库测试的断言。距离按**原始 headX** 计算（不是夹取后的 cx）；同时检查四个边界都 ≥8 且 ≤width-8、两按钮不重叠、y 在 [4,height-4] 内。关键结果：

| 输入 (width×height, headX,headY) | 刷新按钮 x 区间 | 新会话按钮 x 区间 | 左内缘距头 | 右内缘距头 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 180×189, (90,20) | 8..82 | 98..160 | 8 | 8 | PASS；均在 [8,172] 内 |
| 179.55×189, (89.775,20) | 8..82 | 97.55..159.55 | 7.775 | 7.775 | PASS；均在 [8,171.55] 内 |
| 179.55×189, (89.8,20)（现有测试值） | 8..82 | 97.6..159.6 | 7.8 | 7.8 | PASS |
| 183.8×193.5, (91.9,20) | 8..82 | 101.8..163.8 | 9.9 | 9.9 | PASS |
| 176×189, (88,20) | 8..82 | 94..156 | 6 | 6 | PASS |
| 204×189, (102,20) | 8..82 | 122..184 | 20 | 20 | PASS |
| 300×200, (60,10)（贴左） | 8..82 | 82..144 | 22 | 22 | PASS；两内缘同为 82 |
| 300×200, (0,10)（贴左边） | 8..82 | 82..144 | 82 | 82 | PASS |
| 300×200, (280,10)（贴右） | 156..230 | 230..292 | 50 | 50 | PASS；两内缘同为 230 |
| 180×189, (82,20) | 8..82 | 82..144 | 0 | 0 | PASS（gap=0） |
| 152×189, (76,20)（可行最窄） | 8..82 | 82..144 | 6 | 6 | PASS；不重叠 |
| 151.99×189, (76,20) | 8..82 | 81.99..143.99 | — | — | 角落兜底（按设计；差 0.01pt 即不再对称） |
| 120×189, (60,20) | 8..82 | 50..112 | — | — | 角落兜底（另见非阻断问题 3） |
| 180×189, 无 head | 8..82 | 110..172 | — | — | 角落兜底 PASS |
| 180×80, (90,70)（高度贴边） | 8..82 | 98..160 | 8 | 8 | PASS；y=4，满足 [4,52] |

头部贴边时头部中心被夹到可行区间（如 `cx=82`）且 gap 降为 0，两内缘重合于 82；按原始 headX 计算的绝对距离仍相等（例如 headX=60 时各 22pt），所以「贴边仍对称」成立。

独立扫掠：宽度 152..400（步长 0.25）、每个宽度下 headX 从 -20 到 width+20（步长 3），以及宽度 90..<152（步长 0.5）、headX 0..width（步长 4）；共 108,947 组，对头部模式检查原始 headX 等距 + 全部边界 + 不重叠，对窄窗检查精确角落兜底，结果 `SWEEP 108947 BAD 0`。另外 152/153/155.99 宽度的头部模式均对称合法（见非阻断问题 2）。

现有 `test/session-refresh-layout.test.mjs` 也确实抽取并真实编译该块，10 组用例覆盖 180、179.55、176、204、1000、300 贴边、120 兜底、无 head、高度贴边；该测试通过。

## 2. 全量测试与 Swift 编译 —— PASS

- 仓库根目录 `node --test`：`tests 283 / suites 0 / pass 283 / fail 0 / cancelled 0 / skipped 0 / todo 0`，进程退出码 0（输出另存 `/tmp/nico-accept-round2-node-test.log`）。其中 4 个 `test/session-refresh-*.test.mjs` 合计 12 项全过。
- `swiftc -O native/bubble.swift -o /tmp/bubble-check2`：退出码 0；产物为 `Mach-O 64-bit executable arm64`（182,160 bytes）。`swiftc --version`：Apple Swift 6.4.4。
- 无源码回退迹象：`package.json` version 1.1.5；`git status --short` 写报告前为空。

## 3. 其余要求未回退 —— PASS

1. **刷新按钮在头部左侧**：`native/bubble.swift:258-275` 创建标题「刷新会话」的 `refreshSessionsButton` 并 `charBox.addSubview`；`layoutButton()` `:343` 用 `f.refreshX`（头部模式始终在 cx 左边），新会话用 `f.newX`（cx 右边）。
2. **刷新事件仅 bump seq，不进入 new-session**：`native/bubble.swift:351-353` 的 `refreshSessionsClicked()` 只写一行 `{"event":"refresh-sessions"}`；`:346-349` 的 `newSessionClicked()` 仍写 `{"event":"new-session"}`。`lib/index.js:431-434` 的 refresh 分支只 `refreshHub.bump()` 后 `return`；`:435` 的 new-session 判断在其后，不会落入 `resetSession()/ensureSession()` 等 new-session 代码。
3. **exact 路由与 seq**：`lib/session-refresh.mjs:14,16-40`，路径 `/dsh-nico/session-refresh/seq`；`route()` 返回 `{kind:'exact', path, auth:'required', handler}`；`bump()` 单调 +1 且不重置；GET/HEAD 返回 200 JSON + `Cache-Control: no-store`，其他方法 405。`lib/index.js:223,227-231` 通过 `ctx.inject(['webServer'], ...)` 的 `webServer.register(refreshHub.route())` 注册。`test/session-refresh-hub.test.mjs`（5 项，含真实 HTTP 往返）通过。
4. **Client 每秒轮询、仅 seq 变化才 refresh**：`lib/client.js:469-491`，`tick` 初始立即调用；`document.visibilityState === 'hidden'` 时跳过；首次有效 seq 只设 `lastSeq` 基线（`:479`），seq 相同时 return（`:480`），变化时更新 `lastSeq` 并调用 `ctx.get('sessions')`（回退 `ctx.sessions`）的 `sessions.refresh()`（`:481-484`）；失败/非 ok/坏 JSON 静默，下一 tick 重试；`setInterval(tick, 1000)`（`:487`）；`ctx.effect` 注册 `stopPolling` 清定时器（`:489-490`）。这个块只 fetch seq、读 sessions 并调用 refresh，不调用 create/reset/切换会话/prompt/runCommand/发消息。`test/session-refresh-client.test.mjs`（3 项）与 wiring 测试通过。
5. **不需要重启宿主或操作桌面窗口即可完成本轮验证**：本轮只做只读检查、单测、Swift 编译和 /tmp 探针，未触碰桌面。

## 本轮未覆盖项 / 残余风险

- **运行中宿主未重载，未做真机点按端到端验证**：仍没有「真实按钮点击 → host 收到 refresh-sessions → seq bump → 运行中的 client 轮询发现 → 侧边栏实际重新拉取」的实机证据，也未实测运行中 host 上该 exact 路由的 401/200；这需要安装并重载/重启宿主，本轮未做。
- 未重新测量实际运行窗口宽度；180 / 179.55 取自上一轮报告与设计文档，本轮只验证这些宽度下的真实 Swift 布局数值。未做桌面截图或肉眼观感验收。
- 客户端测试是 vm + stub（无真实 DOM/React/sessions 服务）；hub 测试是裸 `node:http` server（未经过 host webServer 的 auth 准入）。
- 既有的轮询健壮性风险仍在（非阻断）：fetch 无超时，若请求永久挂起则 `inFlight` 一直为 true；`lastSeq` 在调用 `sessions.refresh()` 前已更新，`refresh()` 抛错后要等下一次 seq 变化才重试。

## 非阻断问题（不改变「无阻断、PASS WITH ISSUES」结论）

1. **Swift 注释与实现不一致（文档问题）**：`native/bubble.swift:126` 注释写「最小 2pt」，但 `:142` 的 `minGap: CGFloat = 0`、设计文档也明确最小 gap 0。仅注释过时。
2. **布局测试的门槛常数与实现差 4pt（测试覆盖缺口）**：`test/session-refresh-layout.test.mjs:32` 的对称分支条件是 `w >= 8*2 + refreshW + newW + 2*2`（156），实现 `native/bubble.swift:146` 的门槛是 `margin*2 + refreshW + newW + minGap*2`（152）。宽度落在 [152,156) 且有 head 坐标时实现走对称头部模式（我已扫掠并确认合法），但现有测试没有这类用例，若照测试的逻辑补用例会被误判为「应走角落兜底」而报 BAD。建议把测试条件改成与 `minGap` 一致。
3. **极窄窗口角落兜底会重叠（设计接受的退化）**：宽度 <152 时按设计退回两角，但两按钮总宽 74+62 加两侧 8pt 已经放不下，因此会重叠（151.99 重叠约 0.01pt，120 重叠 32pt）。宽度 ≥152 时不重叠；真实 180pt 场景不受影响。若要支持更窄窗口需另定缩放/隐藏方案。
4. **polling 健壮性**（无超时、refresh 失败不重试）属上一轮已知非阻断风险，本轮代码未改。

## 阻断项

无。上一轮唯一阻断（180pt 真实窗宽下左右内缘距头部中心 8pt vs 20pt）已由共享 gap 的 `nicoButtonLayout` 修复并经独立 Swift 探针与扫掠确认。
