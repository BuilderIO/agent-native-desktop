import AVFoundation
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation

private var tap: CFMachPort?
private var tapSource: CFRunLoopSource?
private var fnHeld = false
private var holdShortcut = HoldShortcutState()
private var controlHeld = false
private var pastes = PasteRegistry()

private func emit(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
}

private func reply(_ id: String, _ value: Any) { emit(["uuid": id, "result": value]) }
private func fail(_ id: String, _ message: String) { emit(["uuid": id, "error": message]) }

private func stopHotkeys() {
    if let source = tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
    if let port = tap { CFMachPortInvalidate(port) }
    tap = nil
    tapSource = nil
    fnHeld = false
    holdShortcut = HoldShortcutState(shortcut: holdShortcut.shortcut)
    controlHeld = false
}

private let eventCallback: CGEventTapCallBack = { _, type, event, _ in
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if holdShortcut.held {
            emit(["event": "hotkeyUp", "hotkey": holdShortcut.shortcut.rawValue])
            holdShortcut = HoldShortcutState(shortcut: holdShortcut.shortcut)
        }
        if let port = tap { CGEvent.tapEnable(tap: port, enable: true) }
        return Unmanaged.passUnretained(event)
    }
    let key = event.getIntegerValueField(.keyboardEventKeycode)
    if type == .flagsChanged || type == .keyDown || type == .keyUp {
        let kind: HoldKeyEvent.Kind = type == .flagsChanged ? .flags : type == .keyDown ? .down : .up
        let input = HoldKeyEvent(kind: kind, key: key,
            fn: event.flags.contains(.maskSecondaryFn), control: event.flags.contains(.maskControl),
            option: event.flags.contains(.maskAlternate), command: event.flags.contains(.maskCommand),
            repeatKey: event.getIntegerValueField(.keyboardEventAutorepeat) != 0)
        if let held = holdShortcut.consume(input) {
            emit(["event": held ? "hotkeyDown" : "hotkeyUp", "hotkey": holdShortcut.shortcut.rawValue])
        }
    }
    if type == .flagsChanged {
        if key == 63 {
            let held = event.flags.contains(.maskSecondaryFn)
            if held != fnHeld {
                fnHeld = held
            }
        } else if key == 59 || key == 62 {
            let held = event.flags.contains(.maskControl)
            if held && !controlHeld && fnHeld {
                emit(["event": "shortcut", "action": "lens", "phase": "down"])
            }
            controlHeld = held
        }
    } else if type == .keyDown && event.getIntegerValueField(.keyboardEventAutorepeat) == 0 {
        var action: String?
        if fnHeld && key == 49 { action = "hands-free" }
        else if key == 53 { action = "dismiss" }
        else if key == 48 { action = "modifier" }
        else if event.flags.contains(.maskCommand) && event.flags.contains(.maskControl) {
            if key == 9 { action = "paste-last" }
            else if key == 8 { action = "copy-last" }
        }
        if let action = action { emit(["event": "shortcut", "action": action, "phase": "down"]) }
    }
    return Unmanaged.passUnretained(event)
}

private func setHotkeys(_ id: String, _ value: Any?) {
    guard let hotkeys = value as? [String], hotkeys.isEmpty ||
        (hotkeys.count == 1 && HoldShortcut(rawValue: hotkeys[0]) != nil) else {
        fail(id, "Unsupported hold shortcut"); return
    }
    if hotkeys.isEmpty { stopHotkeys(); reply(id, true); return }
    let mask = (CGEventMask(1) << CGEventType.flagsChanged.rawValue) |
               (CGEventMask(1) << CGEventType.keyDown.rawValue) |
               (CGEventMask(1) << CGEventType.keyUp.rawValue)
    guard let port = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap,
                                       options: .listenOnly, eventsOfInterest: mask,
                                       callback: eventCallback, userInfo: nil),
          let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else {
        fail(id, "Unable to listen for hotkeys; check Input Monitoring permission"); return
    }
    // Keep the existing binding until its replacement is fully allocated.
    stopHotkeys()
    holdShortcut = HoldShortcutState(shortcut: HoldShortcut(rawValue: hotkeys[0])!)
    tap = port
    tapSource = source
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: port, enable: true)
    reply(id, true)
}

private func frontmostPid() -> Int32? {
    NSWorkspace.shared.frontmostApplication?.processIdentifier
}

private func launchMs(_ app: NSRunningApplication) -> Int64 {
    Int64((app.launchDate?.timeIntervalSince1970 ?? 0) * 1000)
}

private func targetProcess(_ pid: Int32) -> TargetProcess {
    guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return .gone }
    return .running(launchedAtMs: launchMs(app))
}

private func liveWorld() -> PasteWorld {
    PasteWorld(accessibilityTrusted: AXIsProcessTrusted(),
               secureInputEnabled: IsSecureEventInputEnabled(),
               frontmostPid: frontmostPid(),
               process: targetProcess)
}

private func captureTarget(_ id: String) {
    guard let app = NSWorkspace.shared.frontmostApplication, !app.isTerminated else {
        fail(id, PasteRefusal.invalidTarget.rawValue); return
    }
    reply(id, encodePasteTarget(PasteTarget(pid: app.processIdentifier,
                                            launchedAtMs: launchMs(app),
                                            bundleId: app.bundleIdentifier ?? "")))
}

private func settle(_ id: String, _ pasteId: String, _ refusal: PasteRefusal?) {
    pastes.finish(pasteId)
    if let refusal = refusal { fail(id, refusal.rawValue) } else { reply(id, true) }
}

private func activate(_ pid: Int32) {
    guard let app = NSRunningApplication(processIdentifier: pid) else { return }
    if let url = app.bundleURL {
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: configuration) { _, _ in }
    } else {
        app.activate(options: [.activateAllWindows])
    }
}

private func restoreFocus(_ target: PasteTarget, _ pasteId: String, _ done: @escaping (PasteRefusal?) -> Void) {
    activate(target.pid)
    let deadline = DispatchTime.now() + .milliseconds(1500)
    func poll() {
        if pastes.isCancelled(pasteId) { done(.cancelled); return }
        if !targetStillRunning(target, targetProcess(target.pid)) { done(.targetQuit); return }
        if frontmostPid() == target.pid { done(nil); return }
        if DispatchTime.now() >= deadline { done(.blocked); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(25)) { poll() }
    }
    poll()
}

private func insert(_ id: String, _ pasteId: String, _ text: String, target: String?,
                    restoreClipboard wantsRestore: Bool, delayMs: Double) {
    if pastes.isCancelled(pasteId) { settle(id, pasteId, .cancelled); return }
    let board = NSPasteboard.general
    var saved: [[NSPasteboard.PasteboardType: Data]] = []
    if wantsRestore {
        for item in board.pasteboardItems ?? [] {
            var values: [NSPasteboard.PasteboardType: Data] = [:]
            for type in item.types {
                guard let data = item.data(forType: type) else { fail(id, "Unable to preserve clipboard"); pastes.finish(pasteId); return }
                values[type] = data
            }
            saved.append(values)
        }
    }
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: 9, keyDown: false) else {
        settle(id, pasteId, .blocked); return
    }
    func restore() -> Bool {
        board.clearContents()
        let items = saved.map { values -> NSPasteboardItem in
            let item = NSPasteboardItem()
            for (type, data) in values { item.setData(data, forType: type) }
            return item
        }
        return items.isEmpty || board.writeObjects(items)
    }
    board.clearContents()
    guard board.setString(text, forType: .string) else {
        let restored = !wantsRestore || restore()
        pastes.finish(pasteId)
        fail(id, restored ? "Unable to write clipboard" : "Unable to write or restore clipboard")
        return
    }
    let changeCount = board.changeCount
    func release(_ refusal: PasteRefusal?) {
        let restored = !shouldRestoreClipboard(requested: wantsRestore, writtenChangeCount: changeCount,
                                               currentChangeCount: board.changeCount) || restore()
        pastes.finish(pasteId)
        if !restored { fail(id, "Unable to restore clipboard"); return }
        if let refusal = refusal { fail(id, refusal.rawValue) } else { reply(id, true) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(Int(delayMs))) {
        if pastes.isCancelled(pasteId) { release(.cancelled); return }
        if let refusal = checkBeforeKeystroke(target: target, world: liveWorld()) { release(refusal); return }
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { release(nil) }
    }
}

private func paste(_ id: String, _ request: [String: Any]) {
    guard let text = request["text"] as? String else { fail(id, "Missing text"); return }
    let pasteId = (request["pasteId"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? id
    var target: String?
    if let raw = request["target"] {
        guard let value = raw as? String else { fail(id, PasteRefusal.invalidTarget.rawValue); return }
        target = value
    }
    let restore = request["restoreClipboard"] as? Bool ?? true
    let delayMs = min(max((request["delayMs"] as? Double) ?? 0, 0), 2000)
    if let busy = pastes.begin(pasteId) { fail(id, busy.rawValue); return }
    switch planPaste(target: target, world: liveWorld()) {
    case .refuse(let refusal):
        settle(id, pasteId, refusal)
    case .proceed(let returnFocus):
        guard returnFocus, let raw = target, let parsed = parsePasteTarget(raw) else {
            insert(id, pasteId, text, target: target, restoreClipboard: restore, delayMs: delayMs)
            return
        }
        restoreFocus(parsed, pasteId) { refusal in
            if let refusal = refusal { settle(id, pasteId, refusal); return }
            insert(id, pasteId, text, target: target, restoreClipboard: restore, delayMs: delayMs)
        }
    }
}

private func handle(_ line: String) {
    guard let data = line.data(using: .utf8),
          let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = request["uuid"] as? String, let command = request["command"] as? String else { return }
    switch command {
    case "isReady": reply(id, true)
    case "listMicrophones":
        let types: [AVCaptureDevice.DeviceType]
        if #available(macOS 14.0, *) { types = [.microphone, .external] } else { types = [.builtInMicrophone, .externalUnknown] }
        let discovery = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .audio, position: .unspecified)
        reply(id, discovery.devices.map { ["id": $0.uniqueID, "name": $0.localizedName] })
    case "getInputMonitoringStatus": reply(id, CGPreflightListenEventAccess())
    case "requestInputMonitoring": reply(id, CGRequestListenEventAccess())
    case "getScreenCaptureStatus": reply(id, CGPreflightScreenCaptureAccess())
    case "requestScreenCapture": reply(id, CGRequestScreenCaptureAccess())
    case "getAccessibilityStatus": reply(id, AXIsProcessTrusted())
    case "requestAccessibility":
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        reply(id, AXIsProcessTrustedWithOptions(options))
    case "setHotkeys": setHotkeys(id, request["hotkeys"])
    case "captureTarget": captureTarget(id)
    case "paste": paste(id, request)
    case "cancelPaste":
        guard let pasteId = request["pasteId"] as? String, !pasteId.isEmpty else { fail(id, "Missing paste id"); return }
        reply(id, pastes.cancel(pasteId))
    default: fail(id, "Unknown command")
    }
}

DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine() { DispatchQueue.main.async { handle(line) } }
    DispatchQueue.main.async { stopHotkeys(); exit(0) }
}
RunLoop.main.run()
