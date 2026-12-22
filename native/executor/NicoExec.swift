// NicoExec — native macOS execution helper for Nico's streaming brain.
// Protocol: one JSON request per line on stdin, one JSON response per line on
// stdout. Methods: status, capture, elements, execute, quit.
import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import Carbon.HIToolbox
import ImageIO
import UniformTypeIdentifiers
import ScreenCaptureKit

struct ExecError: Error, LocalizedError {
    let message: String
    init(_ m: String) { self.message = m }
    var errorDescription: String? { message }
}

let emitLock = NSLock()
func emit(_ obj: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: obj, options: []) {
        emitLock.lock()
        FileHandle.standardOutput.write(d)
        FileHandle.standardOutput.write(Data([10]))
        emitLock.unlock()
    }
}

func logErr(_ s: String) {
    FileHandle.standardError.write(Data((s + "\n").utf8))
}

func syncAwait<T>(_ label: String = "operation", timeoutSeconds: Double = 15, _ block: @escaping () async throws -> T) throws -> T {
    var result: Result<T, Error>?
    let sem = DispatchSemaphore(value: 0)
    Task {
        do { result = .success(try await block()) } catch { result = .failure(error) }
        sem.signal()
    }
    if sem.wait(timeout: .now() + timeoutSeconds) == .timedOut {
        throw ExecError("\(label) timed out after \(Int(timeoutSeconds))s (no response from the system service)")
    }
    guard let r = result else { throw ExecError("async task produced no result") }
    return try r.get()
}

// ScreenCaptureKit deadlocks when two processes capture at the same time
// (reproduced: two helpers capturing concurrently both hang indefinitely).
// Serialize captures across helper processes with an advisory file lock.
func withCaptureLock<T>(_ body: () throws -> T) throws -> T {
    let path = (NSTemporaryDirectory() as NSString).appendingPathComponent("nico-exec-capture.lock")
    let fd = open(path, O_CREAT | O_RDWR, 0o600)
    if fd < 0 { return try body() }
    defer { flock(fd, LOCK_UN); close(fd) }
    var tries = 0
    while flock(fd, LOCK_EX | LOCK_NB) != 0 {
        if errno != EWOULDBLOCK && errno != EAGAIN { break }
        tries += 1
        if tries > 400 { throw ExecError("capture busy: another capture did not finish within 20s") }
        usleep(50_000)
    }
    return try body()
}

// MARK: - Geometry helpers

func dbl(_ cmd: [String: Any], _ key: String, _ fallback: Double? = nil) -> Double {
    if let n = cmd[key] as? NSNumber { return n.doubleValue }
    if let s = cmd[key] as? String, let v = Double(s) { return v }
    return fallback ?? 0
}
func intval(_ cmd: [String: Any], _ key: String, _ fallback: Int = 0) -> Int {
    if let n = cmd[key] as? NSNumber { return n.intValue }
    if let s = cmd[key] as? String, let v = Int(s) { return v }
    return fallback
}
func strval(_ cmd: [String: Any], _ key: String) -> String {
    if let s = cmd[key] as? String { return s }
    if let n = cmd[key] as? NSNumber { return n.stringValue }
    return ""
}

// Convert screenshot pixels to global CGEvent points (top-left origin).
func pointFromPixels(_ cmd: [String: Any], _ xKey: String, _ yKey: String, _ frame: [String: Any]) -> CGPoint {
    let scale = (frame["scale"] as? NSNumber)?.doubleValue ?? 1.0
    let ox = (frame["originX"] as? NSNumber)?.doubleValue ?? 0.0
    let oy = (frame["originY"] as? NSNumber)?.doubleValue ?? 0.0
    let s = scale > 0 ? scale : 1.0
    return CGPoint(x: ox + dbl(cmd, xKey) / s, y: oy + dbl(cmd, yKey) / s)
}

// MARK: - Accessibility

var elementTable: [Int: AXUIElement] = [:]

func axAttr(_ el: AXUIElement, _ attr: CFString) -> AnyObject? {
    var v: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(el, attr, &v)
    return err == .success ? v : nil
}

func asAX(_ v: AnyObject?) -> AXUIElement? {
    guard let v = v, CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

func axPoint(_ v: AnyObject?) -> CGPoint? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    if AXValueGetValue((v as! AXValue), .cgPoint, &p) { return p }
    return nil
}

func axSize(_ v: AnyObject?) -> CGSize? {
    guard let v = v, CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    if AXValueGetValue((v as! AXValue), .cgSize, &s) { return s }
    return nil
}

// Always build the app element from the frontmost process: Chromium only honours
// AXManualAccessibility on an AXUIElementCreateApplication element, not on the
// one returned by the system-wide focused-application attribute.
func focusedAppElement() -> AXUIElement? {
    if let app = NSWorkspace.shared.frontmostApplication {
        return AXUIElementCreateApplication(app.processIdentifier)
    }
    let sys = AXUIElementCreateSystemWide()
    if let r = asAX(axAttr(sys, kAXFocusedApplicationAttribute as CFString)) { return r }
    return nil
}

func elementValueString(_ el: AXUIElement) -> String {
    guard let v = axAttr(el, kAXValueAttribute as CFString) else { return "" }
    if let s = v as? String { return String(s.prefix(120)) }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}

var lastAXManualPid: pid_t = 0

func collectElements(limit: Int) -> [[String: Any]] {
    elementTable.removeAll()
    guard let app = focusedAppElement() else { return [] }
    // Chromium/Electron apps expose their web content only after AXManualAccessibility
    // is switched on for the app element (verified: a 7-node tree became 708 nodes).
    // The tree fills in asynchronously, so give it a moment when first enabled.
    var pid: pid_t = 0
    AXUIElementGetPid(app, &pid)
    if pid != lastAXManualPid {
        lastAXManualPid = pid
        AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        let r = AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
        if r == .success { usleep(350_000) }
    }
    var queue: [(AXUIElement, Int)] = [(app, 0)]
    var head = 0
    var rows: [[String: Any]] = []
    let maxDepth = 48
    var seen = 0
    while head < queue.count && rows.count < limit {
        let (el, depth) = queue[head]
        head += 1
        seen += 1
        if seen > limit * 20 { break }
        let role = (axAttr(el, kAXRoleAttribute as CFString) as? String) ?? ""
        // Skip the menu bar and its menus: they bury the window content.
        if role == "AXMenuBar" || role == "AXMenuBarItem" || role == "AXMenu" || role == "AXMenuItem" { continue }
        let sub = (axAttr(el, kAXSubroleAttribute as CFString) as? String) ?? ""
        let title = (axAttr(el, kAXTitleAttribute as CFString) as? String) ?? ""
        let desc = (axAttr(el, kAXDescriptionAttribute as CFString) as? String) ?? ""
        let enabled = (axAttr(el, kAXEnabledAttribute as CFString) as? NSNumber)?.boolValue ?? true
        let pos = axPoint(axAttr(el, kAXPositionAttribute as CFString))
        let size = axSize(axAttr(el, kAXSizeAttribute as CFString))
        var actions: [String] = []
        var namesRef: CFArray?
        if AXUIElementCopyActionNames(el, &namesRef) == .success, let arr = namesRef as? [String] {
            actions = arr
        }
        // Skip pure containers without any useful label, but still descend.
        let hasLabel = !title.isEmpty || !desc.isEmpty
        let value = elementValueString(el)
        let isControl = actions.count > 0 || hasLabel || !value.isEmpty
        if isControl && !role.isEmpty {
            let id = rows.count + 1
            elementTable[id] = el
            var row: [String: Any] = [
                "id": id, "role": role, "enabled": enabled, "actions": actions,
            ]
            if !sub.isEmpty { row["subrole"] = sub }
            if !title.isEmpty { row["title"] = String(title.prefix(120)) }
            if !desc.isEmpty { row["description"] = String(desc.prefix(120)) }
            if !value.isEmpty { row["value"] = value }
            if let p = pos, let s = size {
                row["frame"] = ["x": p.x, "y": p.y, "w": s.width, "h": s.height]
            }
            rows.append(row)
        }
        if depth < maxDepth, let children = axAttr(el, kAXChildrenAttribute as CFString) as? [AXUIElement] {
            for c in children { queue.append((c, depth + 1)) }
        }
    }
    return rows
}

func appInfo() -> [String: Any] {
    var info: [String: Any] = [:]
    guard let app = focusedAppElement() else { return info }
    var pid: pid_t = 0
    AXUIElementGetPid(app, &pid)
    info["pid"] = Int(pid)
    if let running = NSRunningApplication(processIdentifier: pid) {
        if let n = running.localizedName { info["name"] = n }
        if let b = running.bundleIdentifier { info["bundleId"] = b }
    }
    if let title = axAttr(app, kAXTitleAttribute as CFString) as? String, !title.isEmpty { info["title"] = title }
    if let win = asAX(axAttr(app, kAXFocusedWindowAttribute as CFString)),
       let t = axAttr(win, kAXTitleAttribute as CFString) as? String, !t.isEmpty {
        info["window"] = t
    }
    return info
}

// MARK: - Screen capture

// Run a command synchronously with a timeout, returning its stdout/stderr.
func runProcess(_ launchPath: String, _ args: [String], timeoutSeconds: Double = 10) throws -> (Int32, String) {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: launchPath)
    proc.arguments = args
    let outPipe = Pipe(); let errPipe = Pipe()
    proc.standardOutput = outPipe
    proc.standardError = errPipe
    proc.standardInput = FileHandle.nullDevice
    try proc.run()
    let deadline = Date().addingTimeInterval(timeoutSeconds)
    while proc.isRunning && Date() < deadline { usleep(20_000) }
    if proc.isRunning {
        proc.terminate()
        usleep(200_000)
        if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
        throw ExecError("screencapture timed out after \(Int(timeoutSeconds))s")
    }
    let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    return (proc.terminationStatus, err)
}

func loadImage(_ path: String) -> CGImage? {
    guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(src, 0, nil)
}

// Capture the main display via /usr/sbin/screencapture (fast ~0.1s and safe
// under concurrent invocations; the ScreenCaptureKit SCScreenshotManager used
// earlier deadlocked when two helper processes captured at the same time),
// then downscale to logical display pixels and encode JPEG.
func captureMainDisplay(path: String, quality: Double) throws -> [String: Any] {
    if path.isEmpty { throw ExecError("capture: path is required") }
    let mainID = CGMainDisplayID()
    let bounds = CGDisplayBounds(mainID)
    let tmp = (NSTemporaryDirectory() as NSString).appendingPathComponent("nico-cap-\(getpid())-raw.png")
    defer { try? FileManager.default.removeItem(atPath: tmp) }
    let (status, errText) = try runProcess("/usr/sbin/screencapture", ["-x", "-m", "-t", "png", tmp], timeoutSeconds: 8)
    if status != 0 {
        let t = errText.trimmingCharacters(in: .whitespacesAndNewlines)
        throw ExecError("screencapture failed (status \(status)): \(t.isEmpty ? "permission denied or no display?" : t)")
    }
    guard let full = loadImage(tmp) else { throw ExecError("capture: cannot read screencapture output") }
    let targetW = max(1, Int(bounds.width.rounded()))
    let targetH = max(1, Int(bounds.height.rounded()))
    // Downsample: draw the full-resolution capture into a logical-pixel bitmap.
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(data: nil, width: targetW, height: targetH, bitsPerComponent: 8, bytesPerRow: 0,
                              space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
        throw ExecError("capture: cannot create bitmap context")
    }
    ctx.interpolationQuality = .high
    ctx.draw(full, in: CGRect(x: 0, y: 0, width: targetW, height: targetH))
    guard let small = ctx.makeImage() else { throw ExecError("capture: cannot downscale image") }
    try saveJPEG(small, path: path, quality: quality)
    // Frame pixels are logical points (1x), so one pixel equals one point.
    let scale = Double(bounds.width) / Double(max(1, small.width))
    return ["path": path, "width": small.width, "height": small.height, "scale": scale,
            "originX": bounds.origin.x, "originY": bounds.origin.y, "app": appInfo()]
}

func saveJPEG(_ img: CGImage, path: String, quality: Double) throws {
    let url = URL(fileURLWithPath: path)
    let dir = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
        throw ExecError("cannot create image destination at \(path)")
    }
    let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: max(0.1, min(1.0, quality))]
    CGImageDestinationAddImage(dest, img, props as CFDictionary)
    if !CGImageDestinationFinalize(dest) { throw ExecError("cannot write image to \(path)") }
}

// MARK: - Input (CGEvent)

func flagsFromNames(_ names: [String]) -> CGEventFlags {
    var f: CGEventFlags = []
    for n in names {
        switch n.lowercased() {
        case "cmd", "command", "meta": f.insert(.maskCommand)
        case "shift": f.insert(.maskShift)
        case "alt", "option", "opt": f.insert(.maskAlternate)
        case "ctrl", "control": f.insert(.maskControl)
        default: break
        }
    }
    return f
}

let keyCodeMap: [String: CGKeyCode] = [
    "A": 0x00, "S": 0x01, "D": 0x02, "F": 0x03, "H": 0x04, "G": 0x05, "Z": 0x06, "X": 0x07,
    "C": 0x08, "V": 0x09, "B": 0x0B, "Q": 0x0C, "W": 0x0D, "E": 0x0E, "R": 0x0F, "Y": 0x10,
    "T": 0x11, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "6": 0x16, "5": 0x17, "=": 0x18,
    "9": 0x19, "7": 0x1A, "-": 0x1B, "8": 0x1C, "0": 0x1D, "]": 0x1E, "O": 0x1F, "U": 0x20,
    "[": 0x21, "I": 0x22, "P": 0x23, "Return": 0x24, "L": 0x25, "J": 0x26, "'": 0x27, "K": 0x28,
    ";": 0x29, "\\": 0x2A, ",": 0x2B, "/": 0x2C, "N": 0x2D, "M": 0x2E, ".": 0x2F, "Tab": 0x30,
    "Space": 0x31, "Delete": 0x33, "Escape": 0x35, "F1": 0x7A, "F2": 0x78, "F3": 0x63, "F4": 0x76,
    "F5": 0x60, "F6": 0x61, "F7": 0x62, "F8": 0x64, "F9": 0x65, "F10": 0x6D, "F11": 0x67, "F12": 0x6F,
    "PageUp": 0x74, "PageDown": 0x79, "Home": 0x73, "End": 0x77, "Left": 0x7B, "Right": 0x7C,
    "Down": 0x7D, "Up": 0x7E, "ForwardDelete": 0x75, "Help": 0x72,
]

func postKey(code: CGKeyCode, down: Bool, flags: CGEventFlags = []) throws {
    guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
        throw ExecError("cannot create key event")
    }
    ev.flags = flags
    nicoPost(ev)
}

func pressCombo(_ combo: String) throws -> String {
    let parts = combo.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }
    guard !parts.isEmpty else { throw ExecError("press: empty key combo") }
    var flags: CGEventFlags = []
    var keyName: String? = nil
    for p in parts {
        let low = p.lowercased()
        if ["cmd", "command", "meta", "shift", "alt", "option", "opt", "ctrl", "control"].contains(low) {
            flags.formUnion(flagsFromNames([p]))
        } else {
            if keyName != nil { throw ExecError("press: more than one non-modifier key in \(combo)") }
            keyName = p
        }
    }
    guard let k = keyName, let code = keyCodeMap[k] else {
        throw ExecError("press: unknown key \(keyName ?? "")")
    }
    try postKey(code: code, down: true, flags: flags)
    try postKey(code: code, down: false, flags: flags)
    return "pressed \(combo)"
}

func typeText(_ text: String) throws {
    let units = Array(text.utf16)
    var i = 0
    while i < units.count {
        let end = min(i + 20, units.count)
        let chunk = Array(units[i..<end])
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
            throw ExecError("cannot create typing event")
        }
        chunk.withUnsafeBufferPointer { buf in
            down.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress!)
            up.keyboardSetUnicodeString(stringLength: buf.count, unicodeString: buf.baseAddress!)
        }
        nicoPost(down)
        nicoPost(up)
        i = end
    }
}

func mouseButton(_ name: String) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
    switch name.lowercased() {
    case "right": return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
    case "middle": return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
    default: return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
    }
}

func moveCursor(_ p: CGPoint, dragButton: CGMouseButton = .left) {
    let type: CGEventType = dragButton == .left ? .leftMouseDragged : (dragButton == .right ? .rightMouseDragged : .otherMouseDragged)
    if let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: p, mouseButton: dragButton) {
        nicoPost(ev)
    }
}

func clickAt(_ p: CGPoint, buttonName: String, count: Int) throws {
    let (btn, downType, upType, _) = mouseButton(buttonName)
    if let mv = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
        nicoPost(mv)
    }
    for n in 1...max(1, count) {
        guard let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: p, mouseButton: btn),
              let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: p, mouseButton: btn) else {
            throw ExecError("cannot create click event")
        }
        down.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        up.setIntegerValueField(.mouseEventClickState, value: Int64(n))
        nicoPost(down)
        usleep(25_000)
        nicoPost(up)
        usleep(25_000)
    }
}

func dragFrom(_ a: CGPoint, to b: CGPoint, buttonName: String) throws {
    let (btn, downType, upType, dragType) = mouseButton(buttonName)
    guard let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: a, mouseButton: btn) else {
        throw ExecError("cannot create drag event")
    }
    nicoPost(down)
    let steps = 12
    for i in 1...steps {
        let t = Double(i) / Double(steps)
        let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
        if let d = CGEvent(mouseEventSource: nil, mouseType: dragType, mouseCursorPosition: p, mouseButton: btn) {
            nicoPost(d)
        }
        usleep(12_000)
    }
    if let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: b, mouseButton: btn) {
        nicoPost(up)
    }
}

func scrollAt(_ p: CGPoint, dx: Double, dy: Double) throws {
    if let mv = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) {
        nicoPost(mv)
    }
    usleep(15_000)
    let steps = max(1, Int(ceil(max(abs(dx), abs(dy)) / 500.0)))
    for _ in 0..<steps {
        guard let ev = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
                               wheel1: Int32(dy / Double(steps)), wheel2: Int32(dx / Double(steps)), wheel3: 0) else {
            throw ExecError("cannot create scroll event")
        }
        nicoPost(ev)
        usleep(12_000)
    }
}

// MARK: - Verified typing

func fullValueText(_ el: AXUIElement) -> String? {
    guard let v = axAttr(el, kAXValueAttribute as CFString) else { return nil }
    if let s = v as? String { return s }
    if let a = v as? NSAttributedString { return a.string }
    return nil
}

func focusedValueText() -> String? {
    // The system-wide focused-UI-element attribute is often nil on macOS;
    // the application-level attribute on the frontmost app is the reliable one.
    if let app = focusedAppElement(),
       let f = asAX(axAttr(app, kAXFocusedUIElementAttribute as CFString)),
       let v = fullValueText(f) { return v }
    if let f = axAttr(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute as CFString),
       let el = asAX(f) { return fullValueText(el) }
    return nil
}

func savePasteboard() -> [NSPasteboardItem] {
    let pb = NSPasteboard.general
    guard let items = pb.pasteboardItems else { return [] }
    var copies: [NSPasteboardItem] = []
    for it in items {
        let c = NSPasteboardItem()
        for t in it.types {
            if let d = it.data(forType: t) { c.setData(d, forType: t) }
        }
        copies.append(c)
    }
    return copies
}

func pasteText(_ text: String) throws {
    let pb = NSPasteboard.general
    let copies = savePasteboard()
    let oldString = pb.string(forType: .string)
    pb.clearContents()
    pb.setString(text, forType: .string)
    defer {
        usleep(200_000)   // let the target app read the pasteboard first
        pb.clearContents()
        if !copies.isEmpty { pb.writeObjects(copies) }
        else if let s = oldString { pb.setString(s, forType: .string) }
    }
    _ = try pressCombo("Cmd+V")
    usleep(120_000)
}

// Type text and verify through the accessibility value that something changed.
// Unicode CGEvent typing can be swallowed by an active input method or an
// unfocused field (observed in TextEdit with a Chinese IME); in that case fall
// back to pasting through the clipboard. Returns ok:false when neither path
// inserted anything, so the caller never reports a silent no-op as success.
func typeVerified(_ text: String, _ verifyEl: AXUIElement?) throws -> (Bool, String) {
    let before = verifyEl.flatMap(fullValueText) ?? focusedValueText()
    try typeText(text)
    usleep(120_000)
    let after = verifyEl.flatMap(fullValueText) ?? focusedValueText()
    if let b = before, let a = after, a != b {
        return (true, "typed \(text.count) chars")
    }
    if before == nil {
        return (true, "typed \(text.count) chars (unverified: no AX value to compare)")
    }
    do { try pasteText(text) } catch {
        return (false, "typing did not take effect and clipboard paste failed: \(error.localizedDescription)")
    }
    usleep(200_000)
    let afterPaste = verifyEl.flatMap(fullValueText) ?? focusedValueText()
    if let b = before, let a = afterPaste, a != b {
        return (true, "typed \(text.count) chars via clipboard paste fallback")
    }
    return (false, "typing did not take effect: no text was inserted (clipboard restored)")
}

// MARK: - AX actions

func pressElement(_ el: AXUIElement) -> (Bool, String) {
    let err = AXUIElementPerformAction(el, kAXPressAction as CFString)
    if err != .success {
        return (false, "AXPress failed (AX error \(err.rawValue))")
    }
    return (true, "pressed element")
}

func focusElement(_ el: AXUIElement) -> Bool {
    let err = AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    return err == .success
}

// App-name lookup that understands what users actually say: "Lark" is the
// CFBundleName of /Applications/LarkSuite.app (display name LarkSuite), so a
// plain launchApplication("Lark")/open -a Lark lookup fails. Match bundle ids,
// running apps and installed .app bundles by file name, CFBundleName,
// CFBundleDisplayName and localized names.
func appMatches(_ url: URL, _ needle: String) -> Bool {
    let n = needle.lowercased()
    if url.deletingPathExtension().lastPathComponent.lowercased() == n { return true }
    guard let bundle = Bundle(url: url) else { return false }
    if let id = bundle.bundleIdentifier, id.lowercased() == n { return true }
    for key in ["CFBundleName", "CFBundleDisplayName"] {
        if let v = bundle.object(forInfoDictionaryKey: key) as? String, v.lowercased() == n { return true }
    }
    if let loc = bundle.localizedInfoDictionary {
        for key in ["CFBundleName", "CFBundleDisplayName"] {
            if let v = loc[key] as? String, v.lowercased() == n { return true }
        }
    }
    return false
}

func findAppURL(_ name: String) -> URL? {
    let needle = name.trimmingCharacters(in: .whitespacesAndNewlines)
    if needle.isEmpty { return nil }
    let lower = needle.lowercased()
    if let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: needle) { return u }
    // Product names that differ from the English bundle name.
    let aliases: [String: String] = [
        "飞书": "com.larksuite.larkApp", "feishu": "com.larksuite.larkApp",
        "lark": "com.larksuite.larkApp", "larksuite": "com.larksuite.larkApp",
    ]
    if let id = aliases[lower], let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) { return u }
    for app in NSWorkspace.shared.runningApplications {
        if let u = app.bundleURL {
            if appMatches(u, needle) || (app.localizedName ?? "").lowercased() == lower { return u }
        }
    }
    let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities", (NSHomeDirectory() as NSString).appendingPathComponent("Applications")]
    for dir in dirs {
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath: dir) else { continue }
        for entry in entries where entry.hasSuffix(".app") {
            let u = URL(fileURLWithPath: dir).appendingPathComponent(entry)
            if appMatches(u, needle) { return u }
        }
    }
    return nil
}

// Installed applications for context: the spoken request may mishear an app
// name, so the planner gets the real names and can pick the closest match.
var installedAppsCache: [[String: Any]]? = nil

func installedApps() -> [[String: Any]] {
    if let c = installedAppsCache { return c }
    var seen = Set<String>()
    var rows: [[String: Any]] = []
    let dirs = ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                (NSHomeDirectory() as NSString).appendingPathComponent("Applications")]
    for dir in dirs {
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath: dir) else { continue }
        for entry in entries.sorted() where entry.hasSuffix(".app") {
            let url = URL(fileURLWithPath: dir).appendingPathComponent(entry)
            let bundle = Bundle(url: url)
            let bid = bundle?.bundleIdentifier ?? ""
            if !bid.isEmpty && seen.contains(bid) { continue }
            if !bid.isEmpty { seen.insert(bid) }
            let stem = url.deletingPathExtension().lastPathComponent
            let bundleName = (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? stem
            let displayName = (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                ?? (bundle?.localizedInfoDictionary?["CFBundleDisplayName"] as? String) ?? bundleName
            let localized = (bundle?.localizedInfoDictionary?["CFBundleName"] as? String) ?? bundleName
            var names: [String] = []
            for n in [bundleName, displayName, localized, stem] where !n.isEmpty && !names.contains(n) { names.append(n) }
            rows.append(["name": bundleName, "displayName": displayName, "file": entry, "aliases": names,
                         "bundleId": bid, "path": url.path])
        }
    }
    installedAppsCache = rows
    return rows
}

func openTarget(_ text: String) -> String {
    let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if name.isEmpty { return "open: empty target" }
    let lower = name.lowercased()
    if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
        if let url = URL(string: name) { NSWorkspace.shared.open(url); return "opened \(name)" }
    }
    if name.hasPrefix("/") || name.hasPrefix("~") {
        let p = (name as NSString).expandingTildeInPath
        if FileManager.default.fileExists(atPath: p) {
            NSWorkspace.shared.open(URL(fileURLWithPath: p))
            return "opened \(p)"
        }
        return "could not open \(name): path not found"
    }
    if name.contains(".app") {
        let candidates = [name, "/Applications/\(name)", "/System/Applications/\(name)"]
        for c in candidates where FileManager.default.fileExists(atPath: c) {
            NSWorkspace.shared.open(URL(fileURLWithPath: c))
            return "opened \(name)"
        }
    }
    if let url = findAppURL(name) {
        NSWorkspace.shared.open(url)
        return "opened \(name)"
    }
    return "could not open \(name)"
}

// MARK: - Settling

func uiFingerprint() -> String {
    var parts: [String] = []
    if let app = NSWorkspace.shared.frontmostApplication {
        parts.append(app.bundleIdentifier ?? app.localizedName ?? String(app.processIdentifier))
    }
    let sys = AXUIElementCreateSystemWide()
    if let f = asAX(axAttr(sys, kAXFocusedUIElementAttribute as CFString)) {
        parts.append((axAttr(f, kAXRoleAttribute as CFString) as? String) ?? "")
        if let s = axAttr(f, kAXValueAttribute as CFString) as? String { parts.append(String(s.prefix(80))) }
        if let t = axAttr(f, kAXTitleAttribute as CFString) as? String { parts.append(t) }
    }
    if let app = focusedAppElement() {
        if let w = asAX(axAttr(app, kAXFocusedWindowAttribute as CFString)) {
            parts.append((axAttr(w, kAXTitleAttribute as CFString) as? String) ?? "")
        }
    }
    return parts.joined(separator: "|")
}

func waitForSettle(before: String, timeoutMs: Int) {
    let start = Date()
    usleep(useconds_t(60 * 1000))
    while Date().timeIntervalSince(start) * 1000 < Double(timeoutMs) {
        if uiFingerprint() != before {
            usleep(80 * 1000)
            return
        }
        usleep(40 * 1000)
    }
}

// MARK: - Execute

func executeCommand(_ cmd: [String: Any], mode: String, frame: [String: Any], settleMs: Int, scope: String, expectedApp: String) throws -> [String: Any] {
    let verb = strval(cmd, "verb")
    let dry = mode == "dry-run"
    let guide = mode == "guide"
    if dry || guide {
        let prefix = dry ? "dry-run" : "guide"
        return ["ok": true, "summary": "\(prefix): \(verb) " + strval(cmd, "raw")]
    }
    // Only apps within the allowed scope (when the caller targets a specific
    // app) may receive input. The caller passes the frontmost bundle id of the
    // frame the command was planned from in params.expectedApp.
    if !scope.isEmpty {
        let front = NSWorkspace.shared.frontmostApplication
        let frontIds = [front?.bundleIdentifier ?? "", front?.localizedName ?? ""]
        let allowed = Set(scope.split(separator: ",").map { String($0) })
        if frontIds.allSatisfy({ !allowed.contains($0) }) {
            return ["ok": false, "summary": "frontmost app changed (expected \(scope), got \(frontIds.joined(separator: "/"))); command skipped"]
        }
    }
    if !expectedApp.isEmpty {
        let front = NSWorkspace.shared.frontmostApplication
        let now = [front?.bundleIdentifier ?? "", front?.localizedName ?? ""]
        if !now.contains(expectedApp) {
            return ["ok": false, "summary": "frontmost app changed since the frame was taken (expected \(expectedApp), got \(now.joined(separator: "/"))); command skipped"]
        }
    }
    let before = uiFingerprint()

    if let elId = cmd["el"] as? NSNumber, verb == "click" || verb == "press" || verb == "type" || verb == "focus" {
        guard let el = elementTable[elId.intValue] else {
            return ["ok": false, "summary": "unknown element #\(elId.intValue); refresh the element table"]
        }
        var summary: String = ""
        var ok = true
        if verb == "type" {
            let text = strval(cmd, "text")
            if mode == "drive" {
                _ = focusElement(el)
                usleep(80_000)
                let r = try typeVerified(text, el)
                ok = r.0
                summary = ok ? "typed into element #\(elId.intValue): \(r.1)" : r.1
            } else {
                let err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFString)
                if err == .success { summary = "set text of element #\(elId.intValue) (background)" }
                else { return ["ok": false, "summary": "cannot set text (AX error \(err.rawValue)); switch to drive mode"] }
            }
        } else if verb == "focus" {
            if !focusElement(el) { return ["ok": false, "summary": "could not focus element #\(elId.intValue)"] }
            summary = "focused element #\(elId.intValue)"
        } else if verb == "press" {
            (ok, summary) = pressElement(el)
        } else {
            // click #N: AXPress when the element supports it; in drive mode fall
            // back to a coordinate click at the centre of the element's frame
            // (text areas often do not implement AXPress).
            let pressOk: Bool
            (pressOk, summary) = pressElement(el)
            ok = pressOk
            let row = cmd["element"] as? [String: Any]
            if !pressOk && mode == "drive", let f = row?["frame"] as? [String: Any] {
                let x = (f["x"] as? NSNumber)?.doubleValue ?? 0
                let y = (f["y"] as? NSNumber)?.doubleValue ?? 0
                let w = (f["w"] as? NSNumber)?.doubleValue ?? 0
                let h = (f["h"] as? NSNumber)?.doubleValue ?? 0
                let sc = (frame["scale"] as? NSNumber)?.doubleValue ?? 1
                let ox = (frame["originX"] as? NSNumber)?.doubleValue ?? 0
                let oy = (frame["originY"] as? NSNumber)?.doubleValue ?? 0
                let fw = (frame["width"] as? NSNumber)?.doubleValue ?? 0
                let fh = (frame["height"] as? NSNumber)?.doubleValue ?? 0
                let cx = ((x - ox) * sc) + (w * sc) / 2
                let cy = ((y - oy) * sc) + (h * sc) / 2
                if w > 0 && h > 0 && cx >= 0 && cy >= 0 && (fw <= 0 || cx < fw) && (fh <= 0 || cy < fh) {
                    // Coordinates in the frame's pixel space: logical = origin + px * scale.
                    let pt = CGPoint(x: ox + cx, y: oy + cy)
                    try clickAt(pt, buttonName: "left", count: 1)
                    ok = true
                    summary = "clicked element centre (drive fallback)"
                } else if !pressOk {
                    summary = "AXPress failed and the element centre is off-screen (no click attempted)"
                }
            }
        }
        if ok { waitForSettle(before: before, timeoutMs: settleMs) }
        return ["ok": ok, "summary": summary]
    }

    switch verb {
    case "click":
        if mode != "drive" { return ["ok": false, "summary": "coordinate click needs drive mode (background only does accessibility actions)"] }
        let p = pointFromPixels(cmd, "x", "y", frame)
        try clickAt(p, buttonName: strval(cmd, "button").isEmpty ? "left" : strval(cmd, "button"), count: max(1, intval(cmd, "count", 1)))
        waitForSettle(before: before, timeoutMs: settleMs)
        return ["ok": true, "summary": "clicked (\(intval(cmd, "x")),\(intval(cmd, "y")))"]
    case "move":
        if mode != "drive" { return ["ok": false, "summary": "move needs drive mode"] }
        let p = pointFromPixels(cmd, "x", "y", frame)
        if let mv = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left) { nicoPost(mv) }
        return ["ok": true, "summary": "moved to (\(intval(cmd, "x")),\(intval(cmd, "y")))"]
    case "drag":
        if mode != "drive" { return ["ok": false, "summary": "drag needs drive mode"] }
        let a = pointFromPixels(cmd, "x1", "y1", frame)
        var bcmd = cmd; bcmd["x"] = cmd["x2"]; bcmd["y"] = cmd["y2"]
        let b = pointFromPixels(bcmd, "x", "y", frame)
        try dragFrom(a, to: b, buttonName: strval(cmd, "button").isEmpty ? "left" : strval(cmd, "button"))
        waitForSettle(before: before, timeoutMs: settleMs)
        return ["ok": true, "summary": "dragged (\(intval(cmd, "x1")),\(intval(cmd, "y1"))) -> (\(intval(cmd, "x2")),\(intval(cmd, "y2")))"]
    case "scroll":
        if mode != "drive" { return ["ok": false, "summary": "scroll needs drive mode"] }
        let p = pointFromPixels(cmd, "x", "y", frame)
        try scrollAt(p, dx: dbl(cmd, "dx"), dy: dbl(cmd, "dy"))
        waitForSettle(before: before, timeoutMs: settleMs)
        return ["ok": true, "summary": "scrolled dx=\(dbl(cmd, "dx")) dy=\(dbl(cmd, "dy"))"]
    case "type":
        if mode != "drive" { return ["ok": false, "summary": "typing needs drive mode (background only sets element text via type #N)"] }
        let typed = try typeVerified(strval(cmd, "text"), nil)
        if typed.0 { waitForSettle(before: before, timeoutMs: settleMs) }
        return ["ok": typed.0, "summary": typed.1]
    case "press":
        if mode != "drive" { return ["ok": false, "summary": "key press needs drive mode (use press #N in background)"] }
        let s = try pressCombo(strval(cmd, "key"))
        waitForSettle(before: before, timeoutMs: settleMs)
        return ["ok": true, "summary": s]
    case "hold", "release":
        if mode != "drive" { return ["ok": false, "summary": "\(verb) needs drive mode"] }
        let what = strval(cmd, "what")
        if what == "mouse" {
            let (btn, downType, upType, _) = mouseButton(strval(cmd, "button").isEmpty ? "left" : strval(cmd, "button"))
            let loc = CGEvent(source: nil)?.location ?? .zero
            let type = verb == "hold" ? downType : upType
            if let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: loc, mouseButton: btn) { nicoPost(ev) }
            return ["ok": true, "summary": "\(verb) mouse"]
        } else {
            let combo = strval(cmd, "key")
            let parts = combo.split(separator: "+").map { String($0) }
            guard let last = parts.last, let code = keyCodeMap[last] else { return ["ok": false, "summary": "unknown key \(combo)"] }
            let flags = flagsFromNames(Array(parts.dropLast()))
            try postKey(code: code, down: verb == "hold", flags: flags)
            return ["ok": true, "summary": "\(verb) \(combo)"]
        }
    case "wait":
        let ms = min(max(0, intval(cmd, "ms", 0)), 600000)
        usleep(useconds_t(ms * 1000))
        return ["ok": true, "summary": "waited \(ms) ms"]
    case "open":
        let s = openTarget(strval(cmd, "text"))
        let ok = s.hasPrefix("opened")
        if ok { waitForSettle(before: before, timeoutMs: settleMs) }
        return ["ok": ok, "summary": s]
    case "inspect":
        return ["ok": true, "summary": "refreshed screenshot view"]
    case "copy":
        return ["ok": false, "summary": "copy is not supported by this helper version"]
    default:
        return ["ok": false, "summary": "unsupported command verb: \(verb)"]
    }
}

// MARK: - Dispatch

// MARK: - Human input watch (Esc twice = stop; any other human input = pause)

let nicoEventMarker: Int64 = 0x4e49434f
func nicoPost(_ ev: CGEvent) {
    ev.setIntegerValueField(.eventSourceUserData, value: nicoEventMarker)
    ev.post(tap: .cghidEventTap)
}

var watchState = NSLock()
var watchTap: CFMachPort? = nil
var watchRunLoop: CFRunLoop? = nil
var lastEscDown: CFAbsoluteTime = 0
var watchEscWindow: Double = 0.6
var watchMoveThreshold: Double = 40.0
var watchMoveAccum: Double = 0.0
var watchLastPoint: CGPoint? = nil

func watchCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    // Ignore events our own helper posts (marked).
    if event.getIntegerValueField(.eventSourceUserData) == nicoEventMarker { return Unmanaged.passUnretained(event) }
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
        if let tap = watchTap { CGEvent.tapEnable(tap: tap, enable: true) }
    case .keyDown:
        // Holding a key down sends repeated keyDown events; those are not new
        // human key presses (holding Esc must not count as a double press).
        if event.getIntegerValueField(.keyboardEventAutorepeat) != 0 { return Unmanaged.passUnretained(event) }
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        if code == 53 {
            let now = CFAbsoluteTimeGetCurrent()
            watchState.lock()
            let dbl = now - lastEscDown <= watchEscWindow
            lastEscDown = dbl ? 0 : now
            watchState.unlock()
            if dbl { emit(["event": "stop"]) }
            return Unmanaged.passUnretained(event)
        }
        emit(["event": "input", "kind": "key"])
    case .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel:
        emit(["event": "input", "kind": "mouse"])
    case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
        let p = event.location
        watchState.lock()
        if let last = watchLastPoint { watchMoveAccum += hypot(p.x - last.x, p.y - last.y) }
        watchLastPoint = p
        let crossed = watchMoveAccum >= watchMoveThreshold
        if crossed { watchMoveAccum = 0 }
        watchState.unlock()
        if crossed { emit(["event": "input", "kind": "mouse"]) }
    default: break
    }
    return Unmanaged.passUnretained(event)
}

func startWatch(params: [String: Any]) throws -> [String: Any] {
    stopWatch()
    let escWindow = (params["escWindowMs"] as? NSNumber)?.doubleValue ?? 600
    let moveThreshold = (params["moveThresholdPx"] as? NSNumber)?.doubleValue ?? 40
    watchState.lock()
    watchEscWindow = escWindow / 1000.0
    watchMoveThreshold = moveThreshold
    watchMoveAccum = 0
    watchLastPoint = nil
    lastEscDown = 0
    watchState.unlock()
    let mask: CGEventMask = (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.mouseMoved.rawValue)
        | (1 << CGEventType.leftMouseDown.rawValue) | (1 << CGEventType.rightMouseDown.rawValue)
        | (1 << CGEventType.otherMouseDown.rawValue) | (1 << CGEventType.scrollWheel.rawValue)
        | (1 << CGEventType.leftMouseDragged.rawValue) | (1 << CGEventType.rightMouseDragged.rawValue)
        | (1 << CGEventType.otherMouseDragged.rawValue)
    let ready = DispatchSemaphore(value: 0)
    let resultBox = NSMutableDictionary()
    let t = Thread {
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: watchCallback, userInfo: nil) else {
            resultBox["error"] = "cannot create input watch tap (missing Input Monitoring or Accessibility permission)"
            ready.signal()
            return
        }
        guard let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
            resultBox["error"] = "cannot create run loop source"
            ready.signal()
            return
        }
        watchState.lock()
        watchTap = tap
        watchRunLoop = CFRunLoopGetCurrent()
        watchState.unlock()
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        resultBox["ok"] = true
        ready.signal()
        CFRunLoopRun()
    }
    t.start()
    ready.wait()
    if resultBox["ok"] as? Bool != true {
        throw ExecError((resultBox["error"] as? String) ?? "watch failed to start")
    }
    return ["watching": true, "escWindowMs": escWindow, "moveThresholdPx": moveThreshold]
}

func stopWatch() {
    watchState.lock()
    let tap = watchTap
    let rl = watchRunLoop
    watchTap = nil
    watchRunLoop = nil
    watchState.unlock()
    if let tap = tap { CGEvent.tapEnable(tap: tap, enable: false) }
    if let rl = rl { CFRunLoopStop(rl) }
}

func dispatch(_ method: String, _ params: [String: Any]) throws -> [String: Any] {
    switch method {
    case "watch":
        return try startWatch(params: params)
    case "unwatch":
        stopWatch()
        return ["watching": false]
    case "status":
        return ["accessibility": AXIsProcessTrusted(),
                "screenRecording": CGPreflightScreenCaptureAccess(),
                "listenEvents": CGPreflightListenEventAccess(),
                "postEvents": CGPreflightPostEventAccess(),
                "pid": Int(getpid())]
    case "capture":
        let path = params["path"] as? String ?? ""
        let quality = (params["quality"] as? NSNumber)?.doubleValue ?? 0.6
        return try captureMainDisplay(path: path, quality: quality)
    case "elements":
        let limit = max(1, min(600, (params["limit"] as? NSNumber)?.intValue ?? 200))
        let rows = collectElements(limit: limit)
        return ["app": appInfo(), "elements": rows]
    case "listApps":
        return ["apps": installedApps()]
    case "resolveApp":
        let nm = params["name"] as? String ?? ""
        if let u = findAppURL(nm) {
            let b = Bundle(url: u)
            return ["found": true, "path": u.path, "bundleId": b?.bundleIdentifier ?? "", "name": b?.object(forInfoDictionaryKey: "CFBundleName") as? String ?? ""]
        }
        return ["found": false]
    case "execute":
        let cmd = params["cmd"] as? [String: Any] ?? [:]
        let mode = params["mode"] as? String ?? "background"
        let frame = params["frame"] as? [String: Any] ?? [:]
        let settleMs = max(0, min(5000, (params["settleMs"] as? NSNumber)?.intValue ?? 300))
        let scope = params["scope"] as? String ?? ""
        let expectedApp = params["expectedApp"] as? String ?? (cmd["expectedApp"] as? String ?? "")
        return try executeCommand(cmd, mode: mode, frame: frame, settleMs: settleMs, scope: scope, expectedApp: expectedApp)
    default:
        throw ExecError("unknown method: \(method)")
    }
}

func handleLine(_ line: String) {
    guard let data = line.data(using: .utf8),
          let req = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
        emit(["ok": false, "error": "invalid JSON request"])
        return
    }
    let id = (req["id"] as? NSNumber)?.intValue ?? 0
    let method = req["method"] as? String ?? ""
    let params = req["params"] as? [String: Any] ?? [:]
    // Keep the element table valid across execute calls (elements -> execute).
    do {
        let result = try dispatch(method, params)
        emit(["id": id, "ok": true, "result": result])
    } catch {
        let msg = (error as? LocalizedError)?.errorDescription ?? String(describing: error)
        emit(["id": id, "ok": false, "error": msg])
    }
}

@main
struct NicoExecMain {
    static func main() {
        // Line-buffered request loop on stdin. EOF exits.
        while let line = readLine(strippingNewline: true) {
            let t = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.isEmpty { continue }
            if let data = t.data(using: .utf8),
               let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               obj["method"] as? String == "quit" {
                emit(["id": (obj["id"] as? NSNumber)?.intValue ?? 0, "ok": true, "result": ["bye": true]])
                break
            }
            handleLine(t)
        }
    }
}