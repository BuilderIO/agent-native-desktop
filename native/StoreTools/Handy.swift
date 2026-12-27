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
            if action == "--handy-show" {
                guard args.count == 4, args[3] == key, guest.activate(options: []),
                      identity(guest, at: url) == key else { return "running" }
            }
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
            DispatchQueue.main.async {
                guard let key = identity(app, at: url),
                      NSRunningApplication.runningApplications(withBundleIdentifier: identifier).count == 1
                else { exit(2) }
                print(key)
                exit(0)
            }
        }
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 30))
        return "failed"
    }
}
