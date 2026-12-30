import AppKit

// Handy applies its login preference on every GUI start, even before onboarding.
// SMAppService is shared across copies. A private HOME alone cannot protect it.
@MainActor
enum HandySession {
    static let identifier = "com.pais.handy"

    static func hasOtherCopy(_ managed: URL, staged: URL?, registered: [URL], home: URL, applications: URL = URL(fileURLWithPath: "/Applications")) -> Bool {
        let canonical = managed.resolvingSymlinksInPath().path
        let staging = staged?.resolvingSymlinksInPath().path
        let trash = home.appendingPathComponent(".Trash").resolvingSymlinksInPath().path + "/"
        let local = [
            applications.appendingPathComponent("Handy.app"),
            home.appendingPathComponent("Applications/Handy.app"),
            home.appendingPathComponent("Library/LaunchAgents/Handy.plist"),
        ]
        // Launch Services can retain URLs after removal. Ignore only confirmed absence.
        return (registered + local).contains { file in
            let path = file.resolvingSymlinksInPath().path
            if path == canonical || path == staging || path.hasPrefix(trash) { return false }
            // Launch Services can remember a verified copy staged by a crashed Get.
            let parent = URL(fileURLWithPath: path).deletingLastPathComponent()
            if parent.deletingLastPathComponent().path == managed.deletingLastPathComponent().resolvingSymlinksInPath().path,
               parent.lastPathComponent.range(of: #"^\.install-[A-Za-z0-9]{6}$"#, options: .regularExpression) != nil,
               file.lastPathComponent == managed.lastPathComponent { return false }
            var info = stat()
            return lstat(file.path, &info) == 0 || errno != ENOENT
        }
    }

    static func identity(_ app: NSRunningApplication, at url: URL) -> String? {
        let pid = app.processIdentifier
        guard let stamp = NativeGuestWindow.start(pid), !app.isTerminated,
              app.bundleIdentifier == identifier,
              app.bundleURL?.resolvingSymlinksInPath().path == url.path,
              app.executableURL?.resolvingSymlinksInPath().path == url.appendingPathComponent("Contents/MacOS/handy").path,
              NativeGuestWindow.start(pid) == stamp else { return nil }
        return "\(pid):\(stamp)"
    }

    // Handy 0.10.3 enables Allow for one row at a time. If Accessibility was
    // granted first, the only Allow is for Microphone and the localized
    // Relaunch Handy button is visible. Otherwise Accessibility is last.
    static func needsAccessibility(_ buttons: [(String, Bool)]) -> Bool {
        guard !buttons.contains(where: { $0.0.contains("Handy") }) else { return false }
        let labels = ["Allow": "Continue", "Erlauben": "Weiter", "Permitir": "Continuar",
                      "Autoriser": "Continuer", "許可": "続ける", "허용": "계속", "Zezwól": "Dalej",
                      "Разрешить": "Продолжить", "Tillåt": "Fortsätt", "允许": "继续"]
        let allow = buttons.filter { labels[$0.0] != nil }
        guard allow.count == 1, allow[0].1, let next = labels[allow[0].0] else { return false }
        return buttons.contains { $0.0 == next && !$0.1 }
    }

    // Never prompt for access, activate Handy, or read text fields or notes.
    private static func permissionScreen(_ pid: pid_t) -> Bool {
        guard AXIsProcessTrusted() else { return false }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.15)
        let attr = NativeGuestWindow.attr
        guard let windows = attr(app, kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
              NativeGuestWindow.owner(windows[0], pid),
              AXUIElementSetMessagingTimeout(windows[0], 0.15) == .success,
              attr(windows[0], kAXMinimizedAttribute) as? Bool == false else { return false }
        var stack = windows
        var buttons: [(String, Bool)] = []
        let deadline = Date().addingTimeInterval(0.25)
        var remaining = 128
        while let node = stack.popLast() {
            guard remaining > 0, Date() < deadline, NativeGuestWindow.owner(node, pid),
                  AXUIElementSetMessagingTimeout(node, 0.15) == .success,
                  let role = attr(node, kAXRoleAttribute) as? String else { return false }
            remaining -= 1
            if role == kAXButtonRole {
                let title = attr(node, kAXTitleAttribute) as? String ?? ""
                let label = title.isEmpty ? attr(node, kAXDescriptionAttribute) as? String : title
                if let label, let enabled = attr(node, kAXEnabledAttribute) as? Bool {
                    buttons.append((label, enabled))
                }
            } else if role != kAXTextAreaRole && role != kAXTextFieldRole,
                      let children = attr(node, kAXChildrenAttribute) as? [AXUIElement] {
                stack.append(contentsOf: children)
            }
        }
        return needsAccessibility(buttons)
    }

    static func run(_ args: [String]) -> String {
        let action = args[1]
        let url = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath()
        let workspace = NSWorkspace.shared
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
        if action == "--handy-remove" {
            // Removing the Store copy is still possible with another copy installed.
            return apps.isEmpty && !workspace.runningApplications.contains {
                $0.bundleURL?.resolvingSymlinksInPath().path == url.path
            } ? "idle" : "running"
        }
        if apps.count > 1 { return "running" }
        if let guest = apps.first {
            guard let key = identity(guest, at: url), action != "--handy-open" else { return "running" }
            if action == "--handy-status", permissionScreen(guest.processIdentifier),
               identity(guest, at: url) == key { return key + ":accessibility" }
            if action != "--handy-check" { return key }
        }
        if action == "--handy-check" || action == "--handy-open" {
            let staged = action == "--handy-check" && args.count == 4 ? URL(fileURLWithPath: args[3]) : nil
            guard let home = getpwuid(getuid())?.pointee.pw_dir else { return "failed" }
            if hasOtherCopy(url, staged: staged, registered: workspace.urlsForApplications(withBundleIdentifier: identifier),
                            home: URL(fileURLWithPath: String(cString: home))) { return "personal" }
        }
        if action != "--handy-open" {
            guard let guest = apps.first else { return "idle" }
            return identity(guest, at: url) ?? "running"
        }

        // Bind the receipt to the actual Launch Services result. A later search by
        // bundle identifier could adopt an unrelated simultaneous login launch.
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        // Inherit the same login session defaults as a Finder launch. In
        // particular, never pass Desktop’s HOME, model cache or temporary path.
        guard args.count == 4, args[3] == "HANDY_DISABLE_UPDATER=1" else { return "failed" }
        configuration.environment = ["HANDY_DISABLE_UPDATER": "1"]
        workspace.openApplication(at: url, configuration: configuration) { app, error in
            guard error == nil, let app else { exit(2) }
            DispatchQueue.main.async { opened = app }
        }
        // The app list and this app's identity can lag behind the launch that returned it.
        var deadline = Date(timeIntervalSinceNow: 30)
        var settling = false
        while Date() < deadline {
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
            guard let app = opened else { continue }
            if !settling {
                settling = true
                deadline = Date(timeIntervalSinceNow: 5)
            }
            let copies = NSRunningApplication.runningApplications(withBundleIdentifier: identifier).count
            switch check(identity(app, at: url), copies: copies, terminated: app.isTerminated) {
            case .ready(let key): return key
            case .failed: return "failed"
            case .waiting: continue
            }
        }
        return "failed"
    }

    private static var opened: NSRunningApplication?

    enum Launch: Equatable { case ready(String), waiting, failed }

    static func check(_ key: String?, copies: Int, terminated: Bool) -> Launch {
        if terminated || copies > 1 { return .failed }
        guard let key, copies == 1 else { return .waiting }
        return .ready(key)
    }
}
