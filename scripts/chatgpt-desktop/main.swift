// One request per invocation. Launch Services gives this small app its own
// Accessibility grant. It never listens on a network port or opens ChatGPT data.
import AppKit
import ApplicationServices
import CryptoKit
import Security

typealias Row = [String: Any]
func finish(_ result: Row) -> Never {
    if let data = try? JSONSerialization.data(withJSONObject: result) {
        FileHandle.standardOutput.write(data)
    }
    exit(0)
}
func fail(_ code: String) -> Never { finish(["error": code]) }
func chatApp() -> NSRunningApplication? {
    // Only the signed OpenAI desktop application. Never use the frontmost app.
    let ids = ["com.openai.codex", "com.openai.chat"]
    var requirement: SecRequirement?
    guard SecRequirementCreateWithString("anchor apple generic and certificate leaf[subject.OU] = \"2DC432GLL2\"" as CFString, [], &requirement) == errSecSuccess else { return nil }
    return NSWorkspace.shared.runningApplications.first { app in
        guard ids.contains(app.bundleIdentifier ?? ""), app.localizedName == "ChatGPT" else { return false }
        var guest: SecCode?
        let attributes = [kSecGuestAttributePid as String: NSNumber(value: app.processIdentifier)]
        return SecCodeCopyGuestWithAttributes(nil, attributes as CFDictionary, [], &guest) == errSecSuccess &&
            guest != nil && SecCodeCheckValidity(guest!, [], requirement) == errSecSuccess
    }
}
func get(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var out: CFTypeRef?
    AXUIElementCopyAttributeValue(el, name as CFString, &out)
    return out
}
func attributes(_ el: AXUIElement) -> Row {
    let names = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXHelp",
                 "AXIdentifier", "AXDOMIdentifier", "AXDOMClassList", "AXURL", "AXDocument",
                 "AXRoleDescription", "AXPlaceholderValue", "AXSelected", "AXCurrent", "AXEnabled", "AXChildren"]
    var raw: CFArray?
    let status = AXUIElementCopyMultipleAttributeValues(el, names as CFArray, [], &raw)
    var values = raw as? [Any] ?? []
    if status != .success || values.count != names.count || !(values.first is String) {
        values = names.map { get(el, $0) ?? NSNull() }
    }
    var row = Row()
    for (name, v) in zip(names, values) {
        if name == "AXChildren" { row[name] = v as? [AXUIElement] }
        else if let str = v as? String, !str.isEmpty {
            if name != "AXURL" || !str.hasPrefix("data:") { row[name] = str }
        }
        else if let n = v as? NSNumber { row[name] = n }
        else if let url = v as? URL, url.scheme != "data" { row[name] = url.absoluteString }
        else if let list = v as? [String] { row[name] = list.joined(separator: " ") }
    }
    if row["AXChildren"] == nil {
        var count = 0
        if AXUIElementGetAttributeValueCount(el, "AXChildren" as CFString, &count) == .success && count > 0 {
            var children: CFArray?
            AXUIElementCopyAttributeValues(el, "AXChildren" as CFString, 0, min(count, 14001), &children)
            row["AXChildren"] = children as? [AXUIElement]
        }
    }
    return row
}
func element(_ item: CFTypeRef?) -> AXUIElement? {
    guard let item, CFGetTypeID(item) == AXUIElementGetTypeID() else { return nil }
    return (item as! AXUIElement)
}
// Chromium returns a lone newline for a pristine contenteditable ProseMirror field.
// An existing draft containing whitespace or an attachment must survive.
func emptyEditor(_ el: AXUIElement, _ row: Row) -> Bool {
    let value = get(el, "AXValue") as? String ?? ""
    return value.isEmpty || (value == "\n" && (row["AXDOMClassList"] as? String ?? "").contains("ProseMirror"))
}
func key(_ code: CGKeyCode, _ pid: pid_t, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { fail("control") }
        event.flags = flags
        event.postToPid(pid)
    }
}
let input = FileHandle.standardInput.readDataToEndOfFile()
let request = (try? JSONSerialization.jsonObject(with: input)) as? Row
let op = request?["op"] as? String ?? (input.isEmpty ? "access" : "")
if op == "access" {
    let yes = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    finish(["trusted": yes])
}
let app = chatApp()
if op == "health" {
    finish(["trusted": AXIsProcessTrusted(), "running": app != nil])
}
guard AXIsProcessTrusted() else { fail("permission") }
guard let app else { fail("offline") }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 1.5)
// Electron only publishes its web accessibility tree when assistive technology is present.
let manual = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
let enhanced = AXUIElementSetAttributeValue(root, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
let focused = element(get(root, "AXFocusedUIElement"))
guard let rawWindow = get(root, "AXMainWindow") ?? get(root, "AXFocusedWindow"),
      CFGetTypeID(rawWindow) == AXUIElementGetTypeID() else { fail("window") }
let window = rawWindow as! AXUIElement
var rows = [Row](), elements = [AXUIElement]()
let deadline = ProcessInfo.processInfo.systemUptime + 10
func walk(_ el: AXUIElement, _ parent: Int, _ depth: Int) {
    guard depth < 110, rows.count < 14000, ProcessInfo.processInfo.systemUptime < deadline else { fail("large") }
    var row = attributes(el)
    let children = row.removeValue(forKey: "AXChildren") as? [AXUIElement] ?? []
    guard row["AXRole"] is String else { return }
    if (row["AXSubrole"] as? String) == "AXSecureTextField" { return }
    row["parent"] = parent
    let index = rows.count
    rows.append(row)
    elements.append(el)
    for child in children { walk(child, index, depth+1) }
}
walk(window, -1, 0)
// Some Chromium versions keep the renderer's WebArea in a separate
// accessibility subtree. Resolve it through the focused element / hit test,
// but only if both its process and enclosing window match.
var traces = [[String]]()
func includeWebArea(_ first: AXUIElement?) {
    var el = first, web: AXUIElement?, path = [String]()
    for _ in 0..<90 {
        guard let here = el else { break }
        var pid: pid_t = 0
        guard AXUIElementGetPid(here, &pid) == .success && pid == app.processIdentifier else { break }
        let role = get(here, "AXRole") as? String ?? "?"
        path.append(role)
        if role == "AXWebArea" { web = here }
        if role == "AXWindow" || role == "AXApplication" { break }
        el = element(get(here, "AXParent"))
    }
    traces.append(path)
    if let web, let owner = get(web, "AXWindow"), CFEqual(owner, window),
       !elements.contains(where: { CFEqual($0, web) }) { walk(web, 0, 1) }
}
if !rows.contains(where: { $0["AXRole"] as? String == "AXWebArea" }) {
    usleep(300000)
    includeWebArea(focused ?? element(get(root, "AXFocusedUIElement")))
    if let pos = get(window, "AXPosition"), let size = get(window, "AXSize"),
       CFGetTypeID(pos) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() {
        var p = CGPoint.zero, s = CGSize.zero
        AXValueGetValue(pos as! AXValue, .cgPoint, &p)
        AXValueGetValue(size as! AXValue, .cgSize, &s)
        for ratio in [0.5, 0.85, 0.16] {
            var item: AXUIElement?
            AXUIElementCopyElementAtPosition(root, Float(p.x + s.width * ratio), Float(p.y + s.height * ratio), &item)
            includeWebArea(item)
        }
    }
}
if op == "diagnose" {
    var names: CFArray?
    AXUIElementCopyAttributeNames(root, &names)
    let windows = get(root, "AXWindows") as? [AXUIElement] ?? []
    finish(["manual": manual.rawValue, "enhanced": enhanced.rawValue, "names": names as? [String] ?? [],
            "windows": windows.count, "traces": traces, "rows": rows.count])
}
guard !rows.isEmpty, let data = try? JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys]), data.count < 8000000 else { fail("large") }
let stamp = Data(SHA256.hash(data: data)).base64EncodedString()
if op == "inspect" { finish(["rows": rows, "stamp": stamp, "pid": app.processIdentifier]) }
// Mutations require the same process, window and full tree the caller just inspected.
// All keyboard actions are addressed to the verified ChatGPT process. No global events.
guard request?["stamp"] as? String == stamp, request?["pid"] as? Int32 == app.processIdentifier,
      let i = request?["index"] as? Int, elements.indices.contains(i),
      let main = get(root, "AXMainWindow") ?? get(root, "AXFocusedWindow"), CFEqual(window, main) else { fail("changed") }
let target = elements[i], role = rows[i]["AXRole"] as? String ?? ""
var pid: pid_t = 0
guard AXUIElementGetPid(target, &pid) == .success, pid == app.processIdentifier,
      rows[i]["AXEnabled"] as? Bool != false else { fail("changed") }
func hasFocus() -> Bool {
    guard let focus = get(root, "AXFocusedUIElement"), let main = get(root, "AXMainWindow") else { return false }
    return CFEqual(focus, target) && CFEqual(main, window)
}
func activate() {
    if !app.isActive {
        app.activate(options: [])
        for _ in 0..<20 {
            if app.isActive { break }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
        }
    }
    guard app.isActive else { fail("focus") }
}
// The Mac app accepts AXSelectedText but silently discards the edit. Paste
// into the focused editor. The caller checks the posted draft before Send.
// Never read the previous clipboard or clear a newer clipboard entry.
func paste(_ text: String) -> Bool {
    let board = NSPasteboard.general
    guard emptyEditor(target, rows[i]), hasFocus() else { return false }
    board.clearContents()
    guard board.setString(text, forType: .string) else { return false }
    let revision = board.changeCount
    defer { if board.changeCount == revision { board.clearContents() } }
    guard app.isActive && hasFocus() && emptyEditor(target, rows[i]) else { return false }
    key(9, pid, .maskCommand)
    for _ in 0..<25 {
        usleep(60000)
        if !emptyEditor(target, rows[i]) { return true }
    }
    return false
}
if op == "press", ["AXButton","AXLink","AXMenuButton","AXPopUpButton","AXMenuItem","AXRadioButton","AXCheckBox"].contains(role) {
    guard AXUIElementPerformAction(target, kAXPressAction as CFString) == .success else { fail("press") }
} else if (op == "type" || op == "clearDraft"), role == "AXTextArea" || role == "AXTextField",
          let text = request?["text"] as? String, !text.isEmpty, text.utf8.count <= 64000 {
    activate()
    if !hasFocus() {
        AXUIElementSetAttributeValue(target, "AXFocused" as CFString, kCFBooleanTrue)
        usleep(130000)
    }
    guard hasFocus() else { fail("focus") }
    if op == "type" {
        guard paste(text) else { fail("draft") }
    } else {
        // Local-only cleanup for an exact, unsent draft. No generic key API.
        guard let value = get(target, "AXValue") as? String, value == text || value == text+"\n" else { fail("draft") }
        key(0, pid, .maskCommand)
        usleep(160000)
        guard hasFocus(), let selection = get(target, "AXSelectedText") as? String,
              selection == text || selection == text+"\n" else { fail("draft") }
        key(51, pid)
    }
} else if op == "dismiss", role == "AXMenuItem" {
    activate()
    key(53, pid)
} else if (op == "less" || op == "more"), role == "AXMenuItem",
          rows[i]["AXTitle"] as? String == "Power" {
    activate()
    AXUIElementSetAttributeValue(target, "AXFocused" as CFString, kCFBooleanTrue)
    usleep(100000)
    guard hasFocus() else { fail("control") }
    key(op == "less" ? 123 : 124, pid)
} else if op == "older", role == "AXHeading", (rows[i]["AXDOMClassList"] as? String ?? "").contains("sr-only") {
    guard AXUIElementPerformAction(target, "AXScrollToVisible" as CFString) == .success else { fail("control") }
} else { fail("control") }
finish(["ok": true])
