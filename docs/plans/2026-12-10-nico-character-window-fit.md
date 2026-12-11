# Nico 人物窗贴紧图像实现计划

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**目标：** 保持人物大小不变，将透明人物窗左右收窄到 Live2D 模型边界。

**架构：** `model.js` 在现有 `nicoHead` 消息中附带图像横向边界；Swift 保存该边界，在窗口显示后按图像左边和宽度调整 `charPanel`。气泡、双窗跟随、屏幕夹取统一读取实际窗口宽度，加载前才回退到 `CHAR_W`。

**技术栈：** JavaScript、PixiJS / Live2D、Swift / AppKit / WebKit、Node.js node:test。

---

### 任务 1：添加回归测试

**文件：** 创建 `test/character-window-fit.test.mjs`。

1. 用 VM 和最小 Pixi/Live2D stub 执行真实 `native/overlay/model.js`，断言 `nicoHead` 回传 `contentX` 与 `contentWidth`。
2. 断言 Swift 消费这些字段，并且气泡/拖动几何使用实际人物窗宽度。
3. 运行 `rtk node --test test/character-window-fit.test.mjs`，预期因字段和原生处理尚不存在而 FAIL。

### 任务 2：实现模型边界回传与窗口收窄

**文件：** 修改 `native/overlay/model.js`、`native/bubble.swift`。

1. 在现有 `getBounds()` 区块中给 `nicoHead` 增加 `contentX: b.x`、`contentWidth: b.width`。
2. Swift 保存边界；未显示时仅缓存，显示后按 `origin.x + contentX` 和 `contentWidth` 调整窗口，忽略无效值和亚像素重复更新。
3. 新增实际宽度读取：窗口已有有效尺寸时读 `charPanel.frame.width`，否则读已缓存的模型宽度，最后回退 `CHAR_W`。
4. 气泡定位、屏幕夹取、人物/气泡拖动跟随均改用该实际宽度。
5. 运行同一测试，预期 PASS。

### 任务 3：验证

1. 运行 `rtk node --test test/character-window-fit.test.mjs test/new-session-button.test.mjs test/bubble-render.test.mjs`，预期全部 PASS。
2. 运行 `rtk swiftc -O native/bubble.swift -o /tmp/nico-bubble-width-check`，预期退出码 0。
3. 部署 `model.js` 并启动编译后的 overlay，检查实际窗口宽度小于原 306pt，人物完整且按钮、气泡仍贴近人物。

按当前会话顺序执行；不提交、不推送。
