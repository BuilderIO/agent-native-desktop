import AppKit
import UniformTypeIdentifiers

// Never activate the guest or read the pasteboard. Rune drops AXFocusedUIElement
// when the user returns to Desktop, but keeps the selected range on the input.
func selectedHexText(_ pid: pid_t, path: String) -> String {
    guard pid > 0, AXIsProcessTrusted(),
          let app = NSRunningApplication(processIdentifier: pid),
          app.bundleIdentifier == "anomaly.hex", !app.isTerminated,
          app.bundleURL?.resolvingSymlinksInPath().path == URL(fileURLWithPath: path).resolvingSymlinksInPath().path
    else { return "" }
    let host = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(host, 0.4)
    func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
        return value
    }
    let deadline = Date().addingTimeInterval(1.8)
    func owned(_ element: AXUIElement) -> Bool {
        var owner: pid_t = 0
        return AXUIElementGetPid(element, &owner) == .success && owner == pid
    }
    func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(parent, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        let child = value as! AXUIElement
        return owned(child) ? child : nil
    }
    // Discover controls by stable Rune identifiers only. Never sample arbitrary
    // values to guess the last selection, even inside the managed window.
    func backgroundInput(_ window: AXUIElement) -> AXUIElement? {
        var stack: [(AXUIElement, Bool)] = [(window, false)]
        var remaining = 384
        var match: AXUIElement?
        while let (node, inInput) = stack.popLast() {
            guard remaining > 0, owned(node), Date() < deadline else { return nil }
            remaining -= 1
            guard let role = attribute(node, kAXRoleAttribute) as? String else { return nil }
            if role == kAXTextFieldRole || role == kAXTextAreaRole {
                guard inInput, match == nil else { return nil }
                match = node
                continue
            }
            let id = role == kAXGroupRole ? attribute(node, kAXIdentifierAttribute) as? String : nil
            let allowed = inInput || id == "history-search" || id == "try-input"
            // Rune reports noValue on leaf buttons. A failed subtree read could
            // hide another input and make the match ambiguous.
            var value: CFTypeRef?
            let status = AXUIElementCopyAttributeValue(node, kAXChildrenAttribute as CFString, &value)
            if status == .noValue, role == kAXButtonRole { continue }
            guard status == .success, let children = value as? [AXUIElement],
                  children.count + stack.count <= remaining else { return nil }
            for child in children { stack.append((child, allowed)) }
        }
        return match
    }
    func current() -> AXUIElement? {
        guard let window = element(host, kAXFocusedWindowAttribute) else { return nil }
        let candidate: AXUIElement?
        if let focused = attribute(host, kAXFocusedUIElementAttribute) {
            guard CFGetTypeID(focused) == AXUIElementGetTypeID() else { return nil }
            candidate = (focused as! AXUIElement)
        } else {
            guard !app.isActive else { return nil }
            candidate = backgroundInput(window)
        }
        guard let control = candidate, owned(control),
              let role = attribute(control, kAXRoleAttribute) as? String,
              [kAXTextFieldRole, kAXTextAreaRole, kAXStaticTextRole].contains(role),
              (attribute(control, kAXSubroleAttribute) as? String) != kAXSecureTextFieldSubrole,
              (attribute(control, "AXProtectedContent") as? Bool) != true,
              let parent = element(control, kAXWindowAttribute), CFEqual(window, parent)
        else { return nil }
        return control
    }
    // Ask this already-authorized app to expose its lazy accessibility tree.
    if (attribute(host, "AXManualAccessibility") as? Bool) != true {
        _ = AXUIElementSetAttributeValue(host, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }
    guard let control = current(),
          let text = attribute(control, kAXSelectedTextAttribute) as? String,
          !text.isEmpty, text.utf16.count <= 2000,
          let confirmed = current(), CFEqual(control, confirmed),
          (attribute(confirmed, kAXSelectedTextAttribute) as? String) == text, !app.isTerminated
    else { return "" }
    return text
}

enum HexWorkflow: String {
    case recordings = "batch-transcription"
    case terms = "document-vocabulary"

    var title: String { self == .recordings ? "Batch transcription" : "Vocabulary from writing" }
    var symbol: String { self == .recordings ? "waveform.badge.plus" : "character.book.closed" }

    static func suggestions(_ text: String) -> [String] {
        var counts: [String: Int] = [:]
        let trim = CharacterSet.punctuationCharacters.union(.symbols)
        for token in text.prefix(200_000).split(whereSeparator: \.isWhitespace) {
            let word = String(token).trimmingCharacters(in: trim)
            guard (3...40).contains(word.count), word.first?.isLetter == true,
                  word.allSatisfy({ $0.isLetter || $0 == "-" }),
                  word.contains(where: \.isUppercase) else { continue }
            counts[word, default: 0] += 1
        }
        return counts.keys.filter {
            counts[$0, default: 0] > 1 || $0.dropFirst().contains(where: \.isUppercase)
        }.sorted {
            let a = counts[$0, default: 0], b = counts[$1, default: 0]
            return a != b ? a > b : $0.localizedStandardCompare($1) == .orderedAscending
        }.prefix(60).map { $0 }
    }
}

struct HexClient: Sendable {
    let pid: pid_t
    let executable: URL
    let profile: URL

    struct Entry: Decodable {
        let term: String
        let sounds_like: [String]?
    }

    struct Reply: Decodable {
        let status: String
        let code: String?
        let pid: pid_t?
        let app_version: String?
        let entries: [Entry]?
        let text: String?
        let changed: Bool?
    }

    enum Failure: String, Error {
        case closed = "Reopen Hex from the Store."
        case model = "Finish downloading a speech model in Hex."
        case silence = "No speech detected."
        case unreadable = "Couldn’t read this file."
        case unavailable = "Hex didn’t complete the request. Try again."
    }

    private func run(_ arguments: [String]) throws -> Reply {
        try Task.checkCancellation()
        let child = Process(), pipe = Pipe()
        child.executableURL = executable
        child.arguments = arguments + ["--json"]
        child.environment = [
            "HOME": profile.path, "CFFIXED_USER_HOME": profile.path,
            "HEX_APPLICATION_SUPPORT_DIR": profile.appendingPathComponent("support").path,
            "HEX_DISABLE_UPDATES": "1", "TMPDIR": profile.appendingPathComponent("tmp").path + "/",
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "en_US.UTF-8",
        ]
        child.standardInput = FileHandle.nullDevice
        child.standardError = FileHandle.nullDevice
        child.standardOutput = pipe
        try child.run()
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        child.waitUntilExit()
        guard let reply = try? JSONDecoder().decode(Reply.self, from: data) else { throw Failure.unavailable }
        if child.terminationStatus != 0 || reply.status == "error" {
            switch reply.code {
            case "not-running": throw Failure.closed
            case "model-unavailable": throw Failure.model
            case "no-speech": throw Failure.silence
            case "unsupported": throw Failure.unreadable
            default: throw Failure.unavailable
            }
        }
        return reply
    }

    func check() throws {
        let state = try run(["status"])
        guard state.pid == pid, state.app_version == "3.9.1" else { throw Failure.closed }
    }

    func transcribe(_ file: URL) throws -> String {
        guard let properties = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey]),
              properties.isRegularFile == true, properties.isSymbolicLink != true else { throw Failure.unreadable }
        try check()
        let result = try run(["transcribe", file.path])
        try check()
        guard let text = result.text, !text.isEmpty else { throw Failure.silence }
        return text
    }

    func vocabulary() throws -> [Entry] {
        try check()
        guard let entries = try run(["vocabulary", "list"]).entries else { throw Failure.unavailable }
        return entries
    }

    func change(_ term: String, remove: Bool) throws -> Bool {
        let match = try vocabulary().first { $0.term.caseInsensitiveCompare(term) == .orderedSame }
        if remove {
            guard let match, match.term == term, match.sounds_like?.isEmpty != false else { return false }
        } else if match != nil {
            return false
        }
        let reply = try run(["vocabulary", remove ? "remove" : "add", term])
        guard reply.changed == true else { return false }
        guard try vocabulary().contains(where: { $0.term == term }) != remove else { throw Failure.unavailable }
        return true
    }
}

// Accessory tools have no main Edit menu to dispatch the standard text shortcuts.
final class HexTextView: NSTextView {
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command else {
            return super.performKeyEquivalent(with: event)
        }
        switch event.charactersIgnoringModifiers {
        case "v" where isEditable: pasteAsPlainText(nil)
        case "x" where isEditable: cut(nil)
        case "a": selectAll(nil)
        case "c": copy(nil)
        default: return super.performKeyEquivalent(with: event)
        }
        return true
    }
}

@MainActor
final class HexPanel: NSObject, NSWindowDelegate {
    let client: HexClient
    let mode: HexWorkflow
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 550, height: 380),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    let text = HexTextView()
    let message = NSTextField(wrappingLabelWithString: "")
    private let choose = NSButton(), apply = NSButton(), undo = NSButton(), reset = NSButton()
    private(set) var job: Task<Void, Never>?
    private var additions = [String]()
    private var candidates = [String]()
    private var failures = [URL]()

    init(_ mode: HexWorkflow, client: HexClient) {
        self.mode = mode
        self.client = client
        super.init()
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.title = mode.title
        window.minSize = NSSize(width: 440, height: 290)
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        text.isEditable = mode == .terms
        text.isRichText = false
        text.isAutomaticSpellingCorrectionEnabled = false
        text.isAutomaticTextReplacementEnabled = false
        text.textContainerInset = NSSize(width: 12, height: 12)
        text.font = .systemFont(ofSize: 14)
        text.autoresizingMask = [.width]
        text.isVerticallyResizable = true
        text.textContainer?.widthTracksTextView = true
        scroll.documentView = text
        for button in [choose, apply, undo] { button.target = self; button.bezelStyle = .rounded }
        choose.title = mode == .recordings ? "Choose recordings…" : "Find terms"
        choose.action = #selector(start)
        choose.keyEquivalent = "o"
        apply.title = mode == .recordings ? "Save text…" : "Add terms"
        apply.action = #selector(finish)
        apply.keyEquivalent = mode == .recordings ? "s" : "\r"
        apply.keyEquivalentModifierMask = [.command]
        undo.title = mode == .recordings ? "Retry failed" : "Undo additions"
        undo.action = #selector(recover)
        reset.target = self
        reset.bezelStyle = .rounded
        reset.action = #selector(clear)
        reset.keyEquivalent = "k"
        let row = NSStackView(views: [choose, undo, NSView(), reset, apply])
        let stack = NSStackView(views: [message, scroll, row])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        let root = window.contentView!
        root.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 18),
            stack.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -18),
            stack.topAnchor.constraint(equalTo: root.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -16),
            message.widthAnchor.constraint(equalTo: stack.widthAnchor),
            scroll.widthAnchor.constraint(equalTo: stack.widthAnchor),
            row.widthAnchor.constraint(equalTo: stack.widthAnchor)
        ])
        clear()
        window.center()
    }

    func show() {
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        if mode == .terms { window.makeFirstResponder(text) }
    }

    @objc func clear() {
        guard job == nil else {
            job?.cancel()
            reset.isEnabled = false
            message.stringValue = "Stopping after the current item…"
            return
        }
        text.string = ""
        candidates = []
        failures = []
        message.stringValue = mode == .recordings
            ? "Choose audio or video files to transcribe on this Mac."
            : "Paste your writing to find repeated names, acronyms and mixed-case words."
        refresh()
    }

    private func refresh() {
        let idle = job == nil
        reset.title = idle ? "Clear" : "Stop"
        reset.isEnabled = true
        choose.isEnabled = idle
        text.isEditable = idle && mode == .terms
        undo.isEnabled = idle && (mode == .terms ? !additions.isEmpty : !failures.isEmpty)
        apply.isEnabled = idle && (mode == .terms ? !candidates.isEmpty : !text.string.isEmpty)
    }

    func windowWillClose(_ notification: Notification) {
        job?.cancel()
        if job == nil { clear() }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard job == nil else { return }
        job = Task {
            defer { job = nil; refresh() }
            do { try await operation() }
            catch is CancellationError { message.stringValue = "Stopped. Completed results are kept." }
            catch { message.stringValue = (error as? HexClient.Failure)?.rawValue ?? "Couldn’t finish. Try again." }
        }
        refresh()
    }

    @objc func start() {
        if mode == .terms {
            guard text.string.count <= 200_000 else {
                message.stringValue = "Paste up to 200,000 characters at a time."
                return
            }
            let words = HexWorkflow.suggestions(text.string)
            guard !words.isEmpty else { message.stringValue = "No repeated names or acronyms found."; return }
            perform { [self] in
                let known = try await Task.detached { [client] in try client.vocabulary() }.value
                try Task.checkCancellation()
                let saved = Set(known.map { $0.term.lowercased() })
                candidates = words.filter { !saved.contains($0.lowercased()) }
                guard !candidates.isEmpty else { message.stringValue = "Hex already knows these terms."; return }
                text.string = candidates.joined(separator: "\n")
                message.stringValue = "Remove any terms you don’t want before adding the rest to Hex."
            }
        } else {
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [.audio, .movie]
            panel.allowsMultipleSelection = true
            panel.beginSheetModal(for: window) { [weak self] result in
                if result == .OK { self?.transcribe(panel.urls) }
            }
        }
    }

    func transcribe(_ urls: [URL]) {
        guard !urls.isEmpty, urls.count <= 50 else { message.stringValue = "Choose 1 to 50 recordings."; return }
        perform { [self] in
            for (index, file) in urls.enumerated() {
                try Task.checkCancellation()
                message.stringValue = "Transcribing \(index + 1) of \(urls.count) · \(file.lastPathComponent)"
                do {
                    let value = try await Task.detached { [client] in try client.transcribe(file) }.value
                    failures.removeAll { $0 == file }
                    text.string += (text.string.isEmpty ? "" : "\n\n") + file.lastPathComponent + "\n" + value
                } catch {
                    if !failures.contains(file) { failures.append(file) }
                    if urls.count == 1 { throw error }
                }
            }
            message.stringValue = failures.isEmpty ? "Transcription complete." : "\(failures.count) failed. Retry after checking the files and model."
        }
    }

    @objc func finish() {
        if mode == .terms {
            let reviewed = Set(text.string.components(separatedBy: .newlines))
            let selected = candidates.filter { reviewed.contains($0) }
            guard !selected.isEmpty else { message.stringValue = "Keep at least one suggested term."; return }
            update(selected, remove: false)
        } else {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "Transcripts.txt"
            panel.allowedContentTypes = [.plainText]
            panel.beginSheetModal(for: window) { [weak self] result in
                guard result == .OK, let url = panel.url, let self else { return }
                do {
                    try self.export(to: url)
                    self.message.stringValue = "Saved \(url.lastPathComponent)."
                } catch { self.message.stringValue = "Choose a new name in a writable folder." }
            }
        }
    }

    func export(to url: URL) throws {
        try Data(text.string.utf8).write(to: url, options: .withoutOverwriting)
    }

    @objc func recover() {
        if mode == .recordings { transcribe(failures) }
        else { update(additions, remove: true) }
    }

    private func update(_ terms: [String], remove: Bool) {
        perform { [self] in
            var count = 0
            for term in terms {
                try Task.checkCancellation()
                let changed = try await Task.detached { [client] in try client.change(term, remove: remove) }.value
                if changed { count += 1 }
                if remove { additions.removeAll { $0 == term } }
                else if changed { additions.append(term) }
            }
            let noun = count == 1 ? "term" : "terms"
            message.stringValue = remove ? "Removed \(count) unchanged \(noun)." : "Added \(count) \(noun) to Hex."
            candidates = []
        }
    }
}
