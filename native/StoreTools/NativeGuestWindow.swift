import AppKit
import ApplicationServices
import Security

/// Call before and after a guest operation. Callers also bind the signed app,
/// install path, process stamp and document, and recheck each input target.
enum NativeGuestWindow {
    // Directly spawned apps may have no NSRunningApplication.launchDate.
    static func start(_ pid: pid_t) -> String? {
        guard pid > 0 else { return nil }
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size,
            info.pbi_pid == UInt32(pid), info.pbi_uid == getuid(), info.pbi_start_tvsec > 0
        else { return nil }
        return String(format: "%llu.%06llu", info.pbi_start_tvsec, info.pbi_start_tvusec)
    }

    private static func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
        return value
    }

    private static func owner(_ element: AXUIElement, _ pid: pid_t) -> Bool {
        var actual: pid_t = 0
        return AXUIElementGetPid(element, &actual) == .success && actual == pid
    }

    private static func frame(_ element: AXUIElement) -> CGRect? {
        guard let point = attr(element, "AXPosition"), CFGetTypeID(point) == AXValueGetTypeID(),
            let size = attr(element, "AXSize"), CFGetTypeID(size) == AXValueGetTypeID()
        else { return nil }
        var origin = CGPoint.zero
        var dimensions = CGSize.zero
        guard AXValueGetValue(point as! AXValue, .cgPoint, &origin),
            AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
            dimensions.width > 0, dimensions.height > 0
        else { return nil }
        return CGRect(origin: origin, size: dimensions)
    }

    private static func backing(_ pid: pid_t, layer: Int, rect: CGRect) -> Bool {
        let name: String, id: String
        switch layer {
        case 20: (name, id) = ("Dock", "com.apple.dock")
        case 21: (name, id) = ("NotificationCenter", "com.apple.notificationcenterui")
        default: return false
        }
        let path = "/System/Library/CoreServices/\(name).app/Contents/MacOS/\(name)"
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return false }
        var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &displays, &count) == .success,
            displays.prefix(Int(count)).contains(where: { CGDisplayBounds($0) == rect }),
            let stamp = start(pid), let app = NSRunningApplication(processIdentifier: pid),
            app.bundleIdentifier == id, app.executableURL?.resolvingSymlinksInPath().path == path
        else { return false }
        var guest: SecCode?
        var requirement: SecRequirement?
        let attributes = [kSecGuestAttributePid as String: NSNumber(value: pid)] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest,
            SecRequirementCreateWithString("anchor apple and identifier \"\(id)\"" as CFString,
                [], &requirement) == errSecSuccess, let requirement,
            SecCodeCheckValidity(guest, [], requirement) == errSecSuccess,
            !app.isTerminated, start(pid) == stamp
        else { return false }
        return true
    }

    static func verifiedWindowID(pid: pid_t, window: AXUIElement, target: AXUIElement?) -> CGWindowID? {
        guard AXIsProcessTrusted(), let stamp = start(pid), owner(window, pid),
            NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        let app = AXUIElementCreateApplication(pid)
        guard let active = attr(app, "AXFocusedWindow"), CFEqual(active, window),
            attr(window, "AXMinimized") as? Bool == false, let box = frame(window),
            box.width > 24, box.height > 24
        else { return nil }
        let ours = windows.indices.filter {
            windows[$0][kCGWindowOwnerPID as String] as? Int32 == pid &&
            windows[$0][kCGWindowLayer as String] as? Int == 0
        }
        guard ours.count == 1, let index = ours.first,
            let id = windows[index][kCGWindowNumber as String] as? CGWindowID,
            let bounds = windows[index][kCGWindowBounds as String] as? [String: Any],
            CGRect(dictionaryRepresentation: bounds as CFDictionary) == box
        else { return nil }
        for row in windows[..<index] {
            guard let raw = row[kCGWindowBounds as String] as? [String: Any],
                let rect = CGRect(dictionaryRepresentation: raw as CFDictionary)
            else { return nil }
            if !box.intersects(rect) { continue }
            guard let other = row[kCGWindowOwnerPID as String] as? Int32,
                let layer = row[kCGWindowLayer as String] as? Int,
                backing(other, layer: layer, rect: rect)
            else { return nil }
        }
        let system = AXUIElementCreateSystemWide()
        func hits(_ x: CGFloat, _ y: CGFloat, _ control: AXUIElement? = nil) -> Bool {
            var hit: AXUIElement?
            guard AXUIElementCopyElementAtPosition(system, Float(x), Float(y), &hit) == .success,
                var node = hit, owner(node, pid),
                CFEqual(node, window) || attr(node, "AXWindow").map({ CFEqual($0, window) }) == true
            else { return false }
            guard let control else { return true }
            for _ in 0..<12 {
                if CFEqual(node, control) { return true }
                guard !CFEqual(node, window), let parent = attr(node, "AXParent"),
                    CFGetTypeID(parent) == AXUIElementGetTypeID(), owner(parent as! AXUIElement, pid)
                else { return false }
                node = parent as! AXUIElement
            }
            return false
        }
        guard hits(box.midX, box.midY),
            hits(box.minX + 12, box.minY + 12), hits(box.maxX - 12, box.minY + 12),
            hits(box.minX + 12, box.maxY - 12), hits(box.maxX - 12, box.maxY - 12)
        else { return nil }
        if let target {
            guard owner(target, pid), let rect = frame(target), box.contains(rect),
                hits(rect.midX, rect.midY, target)
            else { return nil }
        }
        guard start(pid) == stamp, NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
            let final = attr(app, "AXFocusedWindow"), CFEqual(final, window), frame(window) == box
        else { return nil }
        return id
    }

    static func matches(pid: pid_t, window: AXUIElement, windowID: CGWindowID, target: AXUIElement?) -> Bool {
        verifiedWindowID(pid: pid, window: window, target: target) == windowID
    }
}
