import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

let nativeDeadline = Date().addingTimeInterval(10)
// Background-only capture of an explicitly selected, already prepared window.
// No launch, activation, AXPress, login, or permission-request path.
var previousCursor: CGPoint?
func restoreCursor() {
    if let point = previousCursor {
        CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point,
                mouseButton: .left)?.post(tap: .cghidEventTap)
        previousCursor = nil
    }
}
func fail(_ reason: String) -> Never {
    restoreCursor()
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    guard Date() < nativeDeadline else { fail("native capture deadline exceeded") }
    var result: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, name as CFString, &result)
    if status == .noValue || status == .attributeUnsupported { return nil }
    guard status == .success else { fail("AX read failed") }
    return result
}

func frame(_ element: AXUIElement) -> CGRect? {
    guard let position = attribute(element, kAXPositionAttribute),
          let size = attribute(element, kAXSizeAttribute),
          CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var dimensions = CGSize.zero
    guard AXValueGetValue(unsafeBitCast(position, to: AXValue.self), .cgPoint, &point),
          AXValueGetValue(unsafeBitCast(size, to: AXValue.self), .cgSize, &dimensions)
    else { fail("AX geometry unavailable") }
    return CGRect(origin: point, size: dimensions)
}

let args = CommandLine.arguments
if args.count == 2 && args[1] == "--cursor" {
    guard AXIsProcessTrusted(), let point = CGEvent(source: nil)?.location else { fail("cursor unavailable") }
    print("[\(point.x),\(point.y)]")
    exit(0)
}
if args.count == 4 && args[1] == "--restore" {
    guard AXIsProcessTrusted(), let x = Double(args[2]), let y = Double(args[3]), x.isFinite, y.isFinite,
          let event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                              mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)
    else { fail("cursor restoration unavailable") }
    event.post(tap: .cghidEventTap)
    exit(0)
}
guard args.count == 5 || args.count == 7,
      let pid = Int32(args[1]), let windowID = UInt32(args[2]), pid > 0, windowID > 0
else { fail("usage: snapshot PID WINDOW BUNDLE_ID OUTPUT_PNG [HOVER_X HOVER_Y]") }
guard AXIsProcessTrusted() else { fail("AX permission unavailable; no prompt requested") }
guard let app = NSRunningApplication(processIdentifier: pid), app.bundleIdentifier == args[3],
      let bundleURL = app.bundleURL, let bundle = Bundle(url: bundleURL),
      let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
      let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String
else { fail("target process/bundle/version mismatch") }

func windows() -> [[String: Any]] {
    guard let result = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { fail("window list unavailable") }
    return result
}
func bounds(_ info: [String: Any]) -> CGRect? {
    guard let values = info[kCGWindowBounds as String] as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: values)
}
guard let selected = windows().first(where: {
    ($0[kCGWindowNumber as String] as? UInt32) == windowID &&
    ($0[kCGWindowOwnerPID as String] as? Int32) == pid
}), let rect = bounds(selected), rect.width > 0, rect.height > 0
else { fail("selected window not on screen/owned by target") }

let application = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(application, 2)
guard let axWindows = attribute(application, kAXWindowsAttribute) as? [AXUIElement] else {
    fail("AX windows unavailable")
}
let matches = axWindows.filter {
    guard let value = frame($0) else { return false }
    return abs(value.minX - rect.minX) < 1 && abs(value.minY - rect.minY) < 1 &&
        abs(value.width - rect.width) < 1 && abs(value.height - rect.height) < 1
}
guard matches.count == 1 else { fail("AX window mapping missing/ambiguous") }

defer { restoreCursor() }
if args.count == 7 {
    guard let x = Double(args[5]), let y = Double(args[6]), x.isFinite, y.isFinite else {
        fail("invalid hover point")
    }
    let point = CGPoint(x: x, y: y)
    guard rect.contains(point) else { fail("hover outside selected window") }
    let top = windows().first { info in
        (info[kCGWindowAlpha as String] as? Double ?? 1) > 0 && (bounds(info)?.contains(point) ?? false)
    }
    guard (top?[kCGWindowNumber as String] as? UInt32) == windowID else {
        fail("hover point occluded; no window movement attempted")
    }
    previousCursor = CGEvent(source: nil)?.location
    guard previousCursor != nil,
          let event = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved,
                              mouseCursorPosition: point, mouseButton: .left)
    else { fail("hover event unavailable") }
    event.post(tap: .cghidEventTap)
    Thread.sleep(forTimeInterval: 0.3)
}

var controls = [[String: Any]]()
var count = 0
var visited = Set<CFHashCode>()
func walk(_ element: AXUIElement, _ depth: Int) {
    // Cycles and truncation are unmeasured, never a complete AX capture.
    count += 1
    guard count <= 5000, depth <= 64 else { fail("AX tree exceeds capture bound") }
    let identity = CFHash(element)
    guard !visited.contains(identity) else { fail("AX tree contains repeated node") }
    visited.insert(identity)
    guard let role = attribute(element, kAXRoleAttribute) as? String else { fail("AX role missing") }
    var actions: CFArray?
    let actionStatus = AXUIElementCopyActionNames(element, &actions)
    guard actionStatus == .success || actionStatus == .noValue || actionStatus == .notImplemented else {
        fail("AX actions unreadable")
    }
    let actionNames = actions as? [String] ?? []
    let interactive = !actionNames.isEmpty || ["AXButton", "AXLink", "AXCheckBox", "AXPopUpButton", "AXTextField", "AXMenuItem", "AXSlider"].contains(role)
    if interactive {
        let name = (attribute(element, kAXTitleAttribute) as? String) ??
            (attribute(element, kAXDescriptionAttribute) as? String) ?? ""
        controls.append(["role": role, "name": name, "actions": actionNames])
    }
    if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children { walk(child, depth + 1) }
    }
}
walk(matches[0], 0)
guard !controls.isEmpty else { fail("no accessible controls captured") }
let stamp = Date().timeIntervalSince1970
let process = Process()
process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
process.arguments = ["-x", "-o", "-l\(windowID)", args[4]]
process.standardOutput = FileHandle.nullDevice
process.standardError = FileHandle.nullDevice
do { try process.run() } catch { fail("screenshot launch failed") }
let childDeadline = Date().addingTimeInterval(5)
while process.isRunning && Date() < childDeadline { Thread.sleep(forTimeInterval: 0.02) }
if process.isRunning {
    // Only the exact child created above, never an app or peer process.
    process.terminate()
    let terminateDeadline = Date().addingTimeInterval(1)
    while process.isRunning && Date() < terminateDeadline { Thread.sleep(forTimeInterval: 0.02) }
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    process.waitUntilExit()
    fail("window screenshot timed out")
}
process.waitUntilExit()
guard process.terminationStatus == 0 else { fail("window screenshot failed") }
guard let after = windows().first(where: { ($0[kCGWindowNumber as String] as? UInt32) == windowID }),
      (after[kCGWindowOwnerPID as String] as? Int32) == pid, bounds(after) == rect,
      !app.isTerminated
else { fail("window/process changed during capture") }
let metadata: [String: Any] = [
    "pid": pid, "window": windowID, "bundleId": args[3], "version": version + " (" + build + ")",
    "bounds": ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height],
    "controls": controls, "axComplete": true, "capturedAt": stamp,
    "endedAt": Date().timeIntervalSince1970,
    "hover": args.count == 7
]
do {
    var boundMetadata = metadata
    if args.count == 7, let cursor = CGEvent(source: nil)?.location {
        boundMetadata["hoverPoint"] = [cursor.x, cursor.y]
    }
    let data = try JSONSerialization.data(withJSONObject: boundMetadata, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
} catch { fail("metadata encoding failed") }
