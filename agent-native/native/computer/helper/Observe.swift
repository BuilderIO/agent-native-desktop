// Copyright (c) Builder.io, Inc. MIT License; see the repository LICENSE.
// Read-only PID-scoped accessibility observation, based on the owned desktop helper.
import AppKit
import ApplicationServices
import Foundation

func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { exit(1) }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([10]))
}
func fail(_ reason: String) -> Never {
    emit(["status": "unavailable", "reason": reason])
    exit(0)
}
let args = CommandLine.arguments
guard args.count == 4, let pid = Int32(args[1]), pid > 1,
      !args[2].isEmpty, !args[3].trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      args[3].utf16.count <= 1000 else { fail("invalid-arguments") }
let bundle = args[2]
let marker = args[3]
func matchingApplications() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter {
        !$0.isTerminated && $0.bundleIdentifier?.caseInsensitiveCompare(bundle) == .orderedSame
    }
}
let apps = matchingApplications()
guard apps.count == 1, apps[0].processIdentifier == pid,
      let launchDate = apps[0].launchDate else { fail("target-not-unique") }
guard AXIsProcessTrusted() else { fail("accessibility-unavailable") }
let application = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(application, 0.1)
func attribute(_ element: AXUIElement, _ name: CFString) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name, &value) == .success else { return nil }
    return value
}
func elements(_ element: AXUIElement, _ name: CFString) -> [AXUIElement]? {
    attribute(element, name) as? [AXUIElement]
}
func string(_ element: AXUIElement, _ name: CFString) -> String? {
    attribute(element, name) as? String
}
guard let windows = elements(application, kAXWindowsAttribute as CFString), !windows.isEmpty else {
    fail("target-windows-unavailable")
}
var visited = 0
var truncated = false
var matches: [[String: String]] = []
func visit(_ element: AXUIElement, depth: Int) {
    guard visited < 5000 else { truncated = true; return }
    visited += 1
    AXUIElementSetMessagingTimeout(element, 0.1)
    let role = string(element, kAXRoleAttribute as CFString) ?? ""
    // Never inspect or return secure text values.
    if role != "AXSecureTextField" {
        let values = [string(element, kAXTitleAttribute as CFString),
                      string(element, kAXDescriptionAttribute as CFString),
                      string(element, kAXValueAttribute as CFString),
                      string(element, kAXIdentifierAttribute as CFString)]
        if values.contains(where: { $0 == marker }) { matches.append(["role": role, "text": marker]) }
    }
    if depth >= 32 { truncated = true; return }
    for child in elements(element, kAXChildrenAttribute as CFString) ?? [] {
        if visited >= 5000 { truncated = true; break }
        visit(child, depth: depth + 1)
    }
}
for window in windows { visit(window, depth: 0) }
let after = matchingApplications()
guard after.count == 1, after[0].processIdentifier == pid,
      after[0].launchDate == launchDate else { fail("target-changed") }
emit(["status": "ok", "pid": Int(pid), "bundleId": bundle,
      "matches": matches, "truncated": truncated, "visited": visited])
