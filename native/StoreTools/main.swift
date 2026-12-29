import AppKit
import Security

private let anarlogBundleIdentifier = "com.builder.agentnative.anarlog"

// Check the code running at this PID as well as Desktop's on-disk install check.
private func isManagedAnarlog(_ pid: pid_t) -> Bool {
    let rule = "anchor apple generic and identifier \"\(anarlogBundleIdentifier)\" and certificate leaf[subject.OU] = \"W3PMF2T3MW\""
    let attributes = [kSecGuestAttributePid as String: NSNumber(value: pid)] as CFDictionary
    var guest: SecCode?
    var requirement: SecRequirement?
    guard let start = NativeGuestWindow.start(pid),
          SecCodeCopyGuestWithAttributes(nil, attributes, [], &guest) == errSecSuccess, let guest,
          SecRequirementCreateWithString(rule as CFString, [], &requirement) == errSecSuccess, let requirement,
          SecCodeCheckValidity(guest, [], requirement) == errSecSuccess else { return false }
    return NativeGuestWindow.start(pid) == start
}

// Only expose the tool while its own Store-launched app or tool window is frontmost.
@MainActor
final class StoreTool: NSObject, NSApplicationDelegate {
    let host: NSRunningApplication
    let title: String
    let symbol: String
    let openTool: () -> Void
    private var item: NSStatusItem?
    private var exitSources: [DispatchSourceProcess] = []

    init?(_ args: [String]) {
        guard args.count == 6, let pid = pid_t(args[1]), pid > 0,
              let host = NSRunningApplication(processIdentifier: pid),
              host.bundleURL?.resolvingSymlinksInPath().path == URL(fileURLWithPath: args[2]).resolvingSymlinksInPath().path,
              host.bundleIdentifier == args[3], !host.isTerminated else { return nil }
        self.host = host
        switch args[3] {
        case "com.gizmolabs.openwhispr":
            let profile = URL(fileURLWithPath: args[4], isDirectory: true)
            guard let mode = OpenWhisprPanel.Mode(rawValue: args[5]),
                  profile.lastPathComponent == "profile",
                  profile.resolvingSymlinksInPath().path == profile.standardizedFileURL.path,
                  profile.deletingLastPathComponent().appendingPathComponent("OpenWhispr.app").path == host.bundleURL?.path,
                  host.executableURL?.path == host.bundleURL?.appendingPathComponent("Contents/MacOS/OpenWhispr").path,
                  NSRunningApplication.runningApplications(withBundleIdentifier: args[3]).count == 1 else { return nil }
            title = mode.title
            symbol = mode.symbol
            openTool = OpenWhisprPanel(mode, host).show
        case anarlogBundleIdentifier:
            let profile = URL(fileURLWithPath: args[4], isDirectory: true)
            guard let mode = MeetingReview(rawValue: args[5]), isManagedAnarlog(pid),
                  profile.lastPathComponent == "profile",
                  MeetingReview.isCanonical(profile),
                  profile.deletingLastPathComponent().appendingPathComponent("Anarlog.app").path == host.bundleURL?.path,
                  host.executableURL?.path == host.bundleURL?.appendingPathComponent("Contents/MacOS/anarlog").path,
                  NSRunningApplication.runningApplications(withBundleIdentifier: args[3]).count == 1 else { return nil }
            title = mode.title
            symbol = mode.symbol
            openTool = MeetingReviewPanel(mode, profile: profile, host: host).show
        case "com.meetily.ai":
            guard ["correct-transcript", "label-speakers"].contains(args[5]) else { return nil }
            let panel = TranscriptPanel(host, profile: args[4], corrections: args[5] == "correct-transcript")
            title = panel.title
            symbol = panel.symbol
            openTool = panel.show
        case "com.jgraph.drawio.desktop":
            guard let mode = DiagramReview.Mode(rawValue: args[5]) else { return nil }
            title = mode.title
            symbol = mode == .loose ? "link" : "rectangle.on.rectangle"
            openTool = DiagramReview(mode).show
        case "com.wonderassembly.compositor":
            title = "Compare edits"
            symbol = "rectangle.lefthalf.filled"
            openTool = CompareEdits().show
        case "anomaly.hex":
            guard let mode = HexWorkflow(rawValue: args[5]), let executable = host.executableURL else { return nil }
            let profile = URL(fileURLWithPath: args[4], isDirectory: true)
            guard profile.deletingLastPathComponent().appendingPathComponent("Hex.app").resolvingSymlinksInPath().path
                == host.bundleURL?.resolvingSymlinksInPath().path else { return nil }
            title = mode.title
            symbol = mode.symbol
            let client = HexClient(pid: pid, executable: executable, profile: profile)
            openTool = HexPanel(mode, client: client).show
        case "com.usebruno.app":
            guard let check = BrunoCheck(rawValue: args[5]) else { return nil }
            title = check.title
            symbol = check.symbol
            openTool = BrunoPanel(check).show
        case "com.rustyfiles.mac":
            title = "Compare folders"
            symbol = "folder.badge.questionmark"
            openTool = CompareFolders().show
        case "io.lapce", "app.codeedit.CodeEdit":
            title = "Review changes"
            symbol = "checklist"
            let store = DefaultsReviewMarkStore(profile: args[4])
            openTool = ReviewChanges(editor: host, store: store).show
        default: return nil
        }
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let center = NSWorkspace.shared.notificationCenter
        center.addObserver(self, selector: #selector(update), name: NSWorkspace.didActivateApplicationNotification, object: nil)
        let owner = getppid()
        guard owner > 1, !host.isTerminated else { exit(1) }
        // Accessory apps and command-line exits may not post workspace notifications.
        for pid in [owner, host.processIdentifier] {
            let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
            source.setEventHandler { exit(0) }
            source.resume()
            exitSources.append(source)
        }
        guard getppid() == owner, !host.isTerminated else { exit(0) }
        update()
        FileHandle.standardOutput.write(Data("ready\n".utf8))
    }

    @objc private func update() {
        if host.isTerminated { exit(0) }
        if host.isActive || NSApp.isActive {
            guard item == nil else { return }
            let control = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            let button = control.button
            button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: title)
            button?.toolTip = title
            button?.target = self
            button?.action = #selector(show)
            item = control
        } else if let item {
            NSStatusBar.system.removeStatusItem(item)
            self.item = nil
        }
    }

    @objc private func show() {
        guard !host.isTerminated else { exit(0) }
        openTool()
    }
}

// Start a Get app as itself, so macOS asks for the microphone or camera in its name rather than
// Agent-Native's. SETEXEC keeps this process id for the running-app checks.
// Desktop asks this first, so that it never hands a start to a helper that cannot do it.
if CommandLine.arguments.count == 2, CommandLine.arguments[1] == "--own-permissions-check" {
    print("own-permissions")
    exit(0)
}

if CommandLine.arguments.count > 2, CommandLine.arguments[1] == "--own-permissions" {
    typealias Disclaim = @convention(c) (UnsafeMutablePointer<posix_spawnattr_t?>, Int32) -> Int32
    let command = Array(CommandLine.arguments.dropFirst(2))
    // Only the sandbox, or an app Agent-Native downloaded.
    let path = URL(fileURLWithPath: command[0]).resolvingSymlinksInPath().path
    guard path == "/usr/bin/sandbox-exec" ||
        (path.contains("/native-apps/") && path.contains(".app/Contents/MacOS/")) else { exit(126) }
    var arguments = command.map { strdup($0) } + [nil]
    // With SETEXEC a successful spawn never returns.
    func start(disclaim: Bool) {
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
        // RTLD_DEFAULT
        if disclaim, let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_spawnattrs_setdisclaim") {
            _ = unsafeBitCast(symbol, to: Disclaim.self)(&attributes, 1)
        }
        posix_spawn(nil, command[0], nil, &attributes, &arguments, environ)
        posix_spawnattr_destroy(&attributes)
    }
    start(disclaim: true)
    start(disclaim: false) // macOS refused the private call
    exit(126)
}

if CommandLine.arguments.count == 4, CommandLine.arguments[1] == "--hex-selection",
   let pid = pid_t(CommandLine.arguments[2]) {
    let text = selectedHexText(pid, path: CommandLine.arguments[3])
    FileHandle.standardOutput.write(Data(text.utf8))
    exit(0)
}

// An update can unlink a running executable. KERN_PROCARGS2 starts with argc
// and the kernel's saved executable path. Never decode argv or the environment.
private func unlinkedExecutable(_ pid: pid_t) -> String? {
    var mib = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = sysconf(_SC_ARG_MAX)
    let start = MemoryLayout<CInt>.size
    guard size > start else { exit(2) }
    var bytes = [UInt8](repeating: 0, count: size)
    let result = bytes.withUnsafeMutableBytes { buffer in
        sysctl(&mib, 3, buffer.baseAddress, &size, nil, 0)
    }
    guard result == 0 else {
        let failure = errno
        if failure == ESRCH { return nil }
        if failure == EINVAL {
            // KERN_PROCARGS2 can return EINVAL if the process just exited.
            // Skip it only when a fresh kernel lookup confirms it is gone.
            var retry = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
            if proc_pidpath(pid, &retry, UInt32(retry.count)) <= 0, errno == ESRCH { return nil }
        }
        exit(2)
    }
    guard size > start, size <= bytes.count,
          let end = bytes[start..<size].firstIndex(of: 0),
          let path = String(bytes: bytes[start..<end], encoding: .utf8),
          !path.isEmpty, !path.hasSuffix("/") else { exit(2) }

    // The kernel saves the original exec spelling. Only the parent survives
    // an unlink, and a relative path belongs to the launcher's original cwd.
    let name = (path as NSString).lastPathComponent
    if path.hasPrefix("/"), let parent = Darwin.realpath((path as NSString).deletingLastPathComponent, nil) {
        defer { free(parent) }
        return String(cString: parent) + "/" + name
    }
    // Fail closed for the pinned app and both of its bundled helpers.
    if path.lowercased().contains("anarlog.app/") ||
        ["anarlog", "anarlog-cli", "char-chrome-native-host"].contains(name.lowercased()) {
        exit(2)
    }
    return nil
}

MainActor.assumeIsolated {
    let args = CommandLine.arguments
    if args.count >= 3 && args[1].hasPrefix("--handy-") {
        print(HandySession.run(args))
        exit(0)
    }
    if args.count == 3 && args[1] == "--anarlog-in-use" {
        // The private bundle belongs to this user. Return only whether it is busy,
        // never other processes' paths. Reject incomplete snapshots.
        let bundle = URL(fileURLWithPath: args[2], isDirectory: true)
        guard bundle.lastPathComponent == "Anarlog.app" else { exit(2) }
        guard let actual = Darwin.realpath(bundle.path, nil) else {
            if errno == ENOENT { print("0"); exit(0) }
            exit(2)
        }
        let prefix = String(cString: actual) + "/"
        free(actual)
        let kind = UInt32(PROC_UID_ONLY)
        let stride = MemoryLayout<pid_t>.stride
        let bytes = proc_listpids(kind, getuid(), nil, 0)
        guard bytes > 0 else { exit(2) }
        var pids = [pid_t](repeating: 0, count: Int(bytes) / stride + 64)
        let capacity = Int32(pids.count * stride)
        let used = proc_listpids(kind, getuid(), &pids, capacity)
        guard used > 0, used < capacity, Int(used) % stride == 0 else { exit(2) }
        var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        for pid in pids.prefix(Int(used) / stride) {
            let executable: String
            if proc_pidpath(pid, &path, UInt32(path.count)) > 0 {
                executable = String(cString: path)
            } else {
                if errno == ESRCH { continue }
                guard errno == ENOENT else { exit(2) }
                guard let saved = unlinkedExecutable(pid) else { continue }
                executable = saved
            }
            if executable.hasPrefix(prefix) {
                print("1")
                exit(0)
            }
        }
        print("0")
        exit(0)
    }
    if args.count == 5 && (args[1] == "--anarlog-start" || args[1] == "--anarlog-status") {
        guard let pid = pid_t(args[2]), pid > 0,
              let birth = NativeGuestWindow.start(pid) else { exit(2) }
        let bundle = URL(fileURLWithPath: args[3], isDirectory: true)
        let binary = bundle.appendingPathComponent("Contents/MacOS/anarlog")
        let profile = bundle.deletingLastPathComponent().appendingPathComponent("profile")
        guard args[4] == profile.path,
              MeetingReview.isCanonical(profile),
              MeetingReview.isCanonical(bundle) else { exit(2) }
        // Wait for registration only on initial launch, never on a status read.
        let attempts = args[1] == "--anarlog-start" ? 120 : 1
        for attempt in 0..<attempts {
            guard NativeGuestWindow.start(pid) == birth else { exit(2) }
            if let host = NSRunningApplication(processIdentifier: pid), !host.isTerminated,
               let id = host.bundleIdentifier {
                guard id == anarlogBundleIdentifier, isManagedAnarlog(pid),
                      host.bundleURL?.path == bundle.path, host.executableURL?.path == binary.path,
                      NSRunningApplication.runningApplications(withBundleIdentifier: id).count == 1
                else { exit(2) }
                let ps = Process()
                let pipe = Pipe()
                ps.executableURL = URL(fileURLWithPath: "/bin/ps")
                ps.arguments = ["-ww", "-p", String(pid), "-o", "command="]
                ps.standardOutput = pipe
                do { try ps.run() } catch { exit(2) }
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                ps.waitUntilExit()
                guard ps.terminationStatus == 0,
                      String(data: data, encoding: .utf8) == binary.path + " --profile " + profile.path + "\n",
                      !host.isTerminated, NativeGuestWindow.start(pid) == birth else { exit(2) }
                print(birth)
                exit(0)
            }
            if attempt + 1 < attempts {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
            }
        }
        guard NativeGuestWindow.start(pid) == birth else { exit(2) }
        print("pending " + birth)
        exit(0)
    }
    if args.count == 4 && ["--meetily-start", "--hex-start", "--hex-status"].contains(args[1]) {
        let identifier = args[1] == "--meetily-start" ? "com.meetily.ai" : "anomaly.hex"
        guard let pid = pid_t(args[2]), pid > 0 else { exit(2) }
        let attempts = args[1] == "--hex-status" ? 1 : 30
        for attempt in 0..<attempts {
            if let host = NSRunningApplication(processIdentifier:pid), !host.isTerminated,
               host.bundleIdentifier == identifier,
               host.bundleURL?.resolvingSymlinksInPath().path == URL(fileURLWithPath:args[3]).resolvingSymlinksInPath().path,
               let started = NativeGuestWindow.start(pid) {
                print(started)
                exit(0)
            }
            if attempt + 1 < attempts { RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1)) }
        }
        exit(2)
    }
    if args.count > 1 && args[1] == "--meetily-control" {
        do { try MeetilyControl.run(args) } catch { exit(2) }
        exit(0)
    }
    let app = NSApplication.shared
    // The host process can be alive before Launch Services registers its bundle.
    var candidate = StoreTool(CommandLine.arguments)
    for _ in 0..<30 {
        if candidate != nil { break }
        Thread.sleep(forTimeInterval: 0.1)
        candidate = StoreTool(CommandLine.arguments)
    }
    guard let tool = candidate else { exit(1) }
    app.setActivationPolicy(.accessory)
    app.delegate = tool
    withExtendedLifetime(tool) { app.run() }
}
