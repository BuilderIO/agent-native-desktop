import AppKit
import Carbon
import Foundation

let parent = getppid()
let args = CommandLine.arguments
guard parent > 1, args.count >= 3, let processID = pid_t(args[1]), processID > 1,
      let running = NSRunningApplication(processIdentifier: processID),
      running.bundleIdentifier == "com.mitchellh.ghostty",
      running.bundleURL?.standardizedFileURL.path == args[2],
      AXIsProcessTrusted() else { exit(1) }

let target = running
let pid = processID
let application = AXUIElementCreateApplication(pid)
let transientPasteboardType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")

var activeModes: Set<String> = {
    if args.count >= 4 {
        return Set(args[3].split(separator: ",").map { String($0) }.filter { !$0.isEmpty })
    }
    return ["natural-language-terminal", "fix-this-error"]
}()

@Sendable func emitJson(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else { return }
    var out = data
    out.append(0x0A)
    FileHandle.standardOutput.write(out)
}

@Sendable func axAttribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(node, key as CFString, &value)
    return status == .success ? value : nil
}

@Sendable func axElement(_ node: AXUIElement, _ key: String) -> AXUIElement? {
    guard let value = axAttribute(node, key), CFGetTypeID(value) == AXUIElementGetTypeID() else {
        return nil
    }
    return (value as! AXUIElement)
}

func focusedWindowInfo() -> (bounds: [String: Double]?, title: String) {
    guard let window = axElement(application, kAXFocusedWindowAttribute) ??
            axElement(application, kAXMainWindowAttribute) else {
        return (nil, "")
    }
    let title = (axAttribute(window, kAXTitleAttribute) as? String) ?? ""
    var posPoint = CGPoint.zero
    var sizeVal = CGSize.zero
    var hasPos = false
    var hasSize = false
    if let rawPos = axAttribute(window, kAXPositionAttribute),
       CFGetTypeID(rawPos) == AXValueGetTypeID() {
        hasPos = AXValueGetValue(rawPos as! AXValue, .cgPoint, &posPoint)
    }
    if let rawSize = axAttribute(window, kAXSizeAttribute),
       CFGetTypeID(rawSize) == AXValueGetTypeID() {
        hasSize = AXValueGetValue(rawSize as! AXValue, .cgSize, &sizeVal)
    }
    guard hasPos, hasSize, sizeVal.width > 0, sizeVal.height > 0 else {
        return (nil, title)
    }
    return ([
        "x": Double(posPoint.x),
        "y": Double(posPoint.y),
        "width": Double(sizeVal.width),
        "height": Double(sizeVal.height),
    ], title)
}

struct PasteboardSnapshot {
    let items: [[NSPasteboard.PasteboardType: Data]]
}

func snapshotPasteboard(_ pb: NSPasteboard) -> PasteboardSnapshot {
    let items = (pb.pasteboardItems ?? []).map { item -> [NSPasteboard.PasteboardType: Data] in
        var dict: [NSPasteboard.PasteboardType: Data] = [:]
        for type in item.types {
            if let data = item.data(forType: type) {
                dict[type] = data
            }
        }
        return dict
    }
    return PasteboardSnapshot(items: items)
}

func restorePasteboard(_ pb: NSPasteboard, _ snapshot: PasteboardSnapshot) {
    pb.clearContents()
    guard !snapshot.items.isEmpty else { return }
    let restored: [NSPasteboardItem] = snapshot.items.map { dict in
        let item = NSPasteboardItem()
        for (type, data) in dict {
            item.setData(data, forType: type)
        }
        return item
    }
    pb.writeObjects(restored)
}

func postCommandKey(keyCode: CGKeyCode, to targetPid: pid_t) {
    guard let source = CGEventSource(stateID: .combinedSessionState),
          let down = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: source, virtualKey: keyCode, keyDown: false) else {
        return
    }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.postToPid(targetPid)
    up.postToPid(targetPid)
}

func captureGhosttySelectedText() -> String? {
    // Prefer direct Accessibility selected text when exposed.
    if let focused = axElement(application, kAXFocusedUIElementAttribute),
       let text = axAttribute(focused, kAXSelectedTextAttribute) as? String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return String(trimmed.prefix(4000))
        }
    }

    // Ghostty renders via Metal, so fall back to a pasteboard-preserving Cmd+C
    // scoped strictly to the isolated Ghostty PID when the user presses Shift+Cmd+I.
    let pb = NSPasteboard.general
    let saved = snapshotPasteboard(pb)
    let beforeCount = pb.changeCount
    postCommandKey(keyCode: CGKeyCode(kVK_ANSI_C), to: pid)

    var captured: String? = nil
    for _ in 0..<10 {
        usleep(10_000)
        if pb.changeCount != beforeCount {
            if let str = pb.string(forType: .string) {
                let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    captured = String(trimmed.prefix(4000))
                }
            }
            break
        }
    }
    restorePasteboard(pb, saved)
    return captured
}

func handleTrigger(mode: String) {
    guard !target.isTerminated, NSWorkspace.shared.frontmostApplication == target else { return }
    let info = focusedWindowInfo()
    let selectedError: String? = (mode == "fix-this-error") ? captureGhosttySelectedText() : nil
    var payload: [String: Any] = [
        "type": "trigger",
        "mode": mode,
        "title": info.title,
    ]
    if let bounds = info.bounds {
        payload["bounds"] = bounds
    }
    if let selectedError = selectedError {
        payload["selectedError"] = selectedError
    }
    emitJson(payload)
}

func handleInsert(command: String) {
    // Strip CR/LF so pasting into Ghostty can never auto-execute a command.
    let sanitized = command
        .replacingOccurrences(of: "\r\n", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "\r", with: " ")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !sanitized.isEmpty, !target.isTerminated, AXIsProcessTrusted() else {
        emitJson(["type": "inserted", "ok": false])
        return
    }

    target.activate(options: [])
    if let window = axElement(application, kAXFocusedWindowAttribute) ??
            axElement(application, kAXMainWindowAttribute) {
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
        let pb = NSPasteboard.general
        let saved = snapshotPasteboard(pb)
        pb.clearContents()
        let item = NSPasteboardItem()
        item.setString(sanitized, forType: .string)
        item.setData(Data(), forType: transientPasteboardType)
        pb.writeObjects([item])

        postCommandKey(keyCode: CGKeyCode(kVK_ANSI_V), to: pid)
        emitJson(["type": "inserted", "ok": true])

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) {
            restorePasteboard(pb, saved)
        }
    }
}

func handleFocusGhostty() {
    guard !target.isTerminated else { return }
    target.activate(options: [])
    if let window = axElement(application, kAXFocusedWindowAttribute) ??
            axElement(application, kAXMainWindowAttribute) {
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }
}

let modifiers: CGEventFlags = [.maskControl, .maskCommand, .maskShift, .maskAlternate]
// Target the isolated Ghostty process only. Never install a session-wide keyboard hook.
// Preserves Cmd+K (clear screen), Cmd+Option+I (inspector), and Cmd+B (Toggle tabs).
let tap: CFMachPort? = CGEvent.tapCreateForPid(
    pid: pid,
    place: .headInsertEventTap,
    options: .defaultTap,
    eventsOfInterest: 1 << CGEventType.keyDown.rawValue,
    callback: { _, type, event, _ in
        if type == .tapDisabledByTimeout {
            if let tap = tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        guard type == .keyDown,
              event.getIntegerValueField(.keyboardEventKeycode) == kVK_ANSI_I else {
            return Unmanaged.passUnretained(event)
        }
        let flags = event.flags.intersection(modifiers)
        let isRepeat = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
        if flags == .maskCommand && activeModes.contains("natural-language-terminal") {
            if !isRepeat {
                DispatchQueue.main.async { handleTrigger(mode: "natural-language-terminal") }
            }
            return nil
        }
        if flags == [.maskCommand, .maskShift] && activeModes.contains("fix-this-error") {
            if !isRepeat {
                DispatchQueue.main.async { handleTrigger(mode: "fix-this-error") }
            }
            return nil
        }
        return Unmanaged.passUnretained(event)
    },
    userInfo: nil
)
guard let keyTap = tap else { exit(3) }
CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, keyTap, 0), .commonModes)

// Listen for NDJSON control commands from Electron main on stdin.
DispatchQueue.global(qos: .userInteractive).async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let json = (try? JSONSerialization.jsonObject(with: data, options: [])) as? [String: Any],
              let type = json["type"] as? String else { continue }
        DispatchQueue.main.async {
            switch type {
            case "set-modes":
                if let list = json["modes"] as? [String] {
                    activeModes = Set(list)
                }
            case "insert":
                if let command = json["command"] as? String {
                    handleInsert(command: command)
                }
            case "focus-ghostty":
                handleFocusGhostty()
            default:
                break
            }
        }
    }
    DispatchQueue.main.async { exit(0) }
}

let exits = [pid, parent].map { id in
    let source = DispatchSource.makeProcessSource(identifier: id, eventMask: .exit, queue: .main)
    source.setEventHandler { exit(0) }
    source.resume()
    return source
}
guard !target.isTerminated, getppid() == parent else { exit(0) }
FileHandle.standardOutput.write(Data("ready\n".utf8))
RunLoop.main.run()
