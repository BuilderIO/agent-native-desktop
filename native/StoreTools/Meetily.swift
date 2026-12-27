import AppKit
import ApplicationServices
import CryptoKit

// The helper never searches the desktop by title or falls back to the frontmost app.
enum MeetingError: Error {
    case unavailable, permission, changed, selection, invalidTitle
}

struct MeetingRequest: Decodable {
    let action: String
    let token: String?
    let title: String?
}

struct MeetingReply: Encodable {
    let token: String
    let title: String
    let count: Int
    let selection: String?
}

enum TranscriptEdit {
    // Exact, case-sensitive words only. Treat a replacement as text, never a regex template.
    static func matches(_ word: String, in text: String) -> [NSRange] {
        guard !word.isEmpty, word.utf16.count <= 100, !word.contains("\n"),
            word.contains(where: { $0.isLetter || $0.isNumber })
        else { return [] }
        let literal = NSRegularExpression.escapedPattern(for: word)
        guard
            let pattern = try? NSRegularExpression(
                pattern: #"(?<![\p{L}\p{M}\p{N}_])"# + literal + #"(?![\p{L}\p{M}\p{N}_])"#)
        else { return [] }
        return pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).map(\.range)
    }

    static func validName(_ value: String) -> Bool {
        !value.isEmpty && value.utf16.count <= 100 && value == value.trimmingCharacters(in: .whitespacesAndNewlines)
            && value.unicodeScalars.allSatisfy {
                !CharacterSet.controlCharacters.contains($0) && !CharacterSet.newlines.contains($0)
                    && $0.properties.generalCategory != .format
            }
    }

    static func canRename(from original: String, to replacement: String) -> Bool {
        // Undo sends the original title through the same rename command.
        original != replacement && validName(original) && validName(replacement)
    }

    static func label(_ range: NSRange, in text: String, speaker: String) -> String? {
        guard validName(speaker), range.length > 0, let r = Range(range, in: text),
            !text[r].contains(where: \.isNewline),
            !text[r].trimmingCharacters(in: .whitespaces).isEmpty
        else { return nil }
        let line = (text as NSString).lineRange(for: range)
        let prefix = (text as NSString).substring(
            with: NSRange(location: line.location, length: range.location - line.location))
        // Timestamps are immutable anchors, never part of a quoted turn.
        guard prefix.hasPrefix("["), prefix.contains("] ") else { return nil }
        return "\(speaker): “\(String(text[r]))”"
    }
}

@MainActor
final class MeetilyDocument {
    let processStart: String
    let host: NSRunningApplication
    let window: AXUIElement
    let web: AXUIElement
    let windowID: CGWindowID
    let meeting: String
    let segments: [(String, AXUIElement, String)]
    let title: String
    let edit: AXUIElement?
    let field: AXUIElement?
    let save: AXUIElement?
    let titleDialog: AXUIElement?

    static func attr(_ e: AXUIElement, _ key: String) -> CFTypeRef? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(e, key as CFString, &value) == .success else { return nil }
        return value
    }

    static func role(_ e: AXUIElement) -> String { attr(e, "AXRole") as? String ?? "" }
    static func value(_ e: AXUIElement) -> String { attr(e, "AXValue") as? String ?? "" }
    static func name(_ e: AXUIElement) -> String {
        for key in ["AXTitle", "AXDescription", "AXValue"] {
            if let text = attr(e, key) as? String, !text.isEmpty { return text }
        }
        return ""
    }

    static func focusedWindow(_ app: NSRunningApplication) throws -> (AXUIElement, CGWindowID) {
        guard !app.isTerminated, app.isActive,
            NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
            app.bundleIdentifier == "com.meetily.ai",
            NSRunningApplication.runningApplications(withBundleIdentifier: "com.meetily.ai").count == 1,
            let bundle = app.bundleURL?.resolvingSymlinksInPath(),
            app.executableURL?.resolvingSymlinksInPath() == bundle.appendingPathComponent("Contents/MacOS/meetily")
        else { throw MeetingError.unavailable }
        guard AXIsProcessTrusted() else { throw MeetingError.permission }
        let root = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(root, 1)
        guard let list = attr(root, "AXWindows") as? [AXUIElement], list.count == 1,
            let window = list.first, let focused = attr(root, "AXFocusedWindow"), CFEqual(focused, window),
            attr(window, "AXMinimized") as? Bool != true,
            let id = NativeGuestWindow.verifiedWindowID(pid: app.processIdentifier, window: window, target: nil)
        else { throw MeetingError.changed }
        return (window, id)
    }

    init(_ app: NSRunningApplication, editing original: MeetilyDocument? = nil) throws {
        guard let stamp = NativeGuestWindow.start(app.processIdentifier) else { throw MeetingError.unavailable }
        processStart = stamp
        host = app
        let (target, number) = try Self.focusedWindow(app)
        window = target
        windowID = number
        var elements = [AXUIElement]()
        func walk(_ node: AXUIElement, _ depth: Int) throws {
            guard depth < 60, elements.count < 4000,
                !["AXSheet", "AXMenu", "AXMenuBar", "AXDialog"].contains(Self.role(node)),
                !["AXSecureTextField", "AXDialog", "AXSystemDialog"].contains(
                    Self.attr(node, "AXSubrole") as? String ?? ""),
                Self.attr(node, "AXModal") as? Bool != true
            else { throw MeetingError.changed }
            elements.append(node)
            for child in Self.attr(node, "AXChildren") as? [AXUIElement] ?? [] { try walk(child, depth + 1) }
        }
        try walk(target, 0)
        let docs = elements.filter { Self.role($0) == "AXWebArea" }
        guard docs.count == 1, let document = docs.first,
            let url = Self.attr(document, "AXURL") as? URL,
            url.scheme == "tauri", url.host == "localhost",
            ["/meeting-details", "/meeting-details/", "/meeting-details.html"].contains(url.path),
            let ids = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.filter({ $0.name == "id" }),
            ids.count == 1, let id = ids.first?.value, !id.isEmpty, id.utf8.count <= 160
        else { throw MeetingError.changed }
        web = document
        meeting = id
        let buttons = elements.indices.filter { Self.role(elements[$0]) == "AXButton" }
        func button(_ label: String) -> AXUIElement? {
            let found = buttons.filter { Self.name(elements[$0]) == label }
            guard found.count == 1, let i = found.first, Self.attr(elements[i], "AXEnabled") as? Bool == true else {
                return nil
            }
            return elements[i]
        }
        let editButton = button("Edit meeting title")
        edit = editButton
        let dialogs = elements.filter { Self.attr($0, "AXSubrole") as? String == "AXApplicationDialog" }
        if let original {
            // This WebKit dialog hides the transcript. Bind it to the same document
            // and compare the full transcript again only after the editor closes.
            guard original.processStart == processStart, original.meeting == meeting,
                original.windowID == windowID, CFEqual(original.window, window), CFEqual(original.web, web),
                dialogs.count == 1, let dialog = dialogs.first, Self.role(dialog) == "AXGroup",
                Self.name(dialog) == "Edit Meeting Title", editButton == nil,
                let confirm = button("Save"), let cancel = button("Cancel")
            else { throw MeetingError.changed }
            func inDialog(_ element: AXUIElement) -> Bool {
                var node = element
                for _ in 0..<16 {
                    guard let parent = Self.attr(node, "AXParent"),
                        CFGetTypeID(parent) == AXUIElementGetTypeID() else { return false }
                    if CFEqual(parent, dialog) { return true }
                    node = parent as! AXUIElement
                }
                return false
            }
            let fields = elements.filter { Self.role($0) == "AXTextField" }
            guard fields.count == 1, let input = fields.first, Self.name(input) == "Meeting Title",
                Self.attr(input, "AXFocused") as? Bool == true, Self.attr(input, "AXEnabled") as? Bool == true,
                inDialog(input), inDialog(confirm), inDialog(cancel)
            else { throw MeetingError.changed }
            field = input
            save = confirm
            titleDialog = dialog
            title = Self.value(input)
            segments = []
            return
        } else {
            guard dialogs.isEmpty else { throw MeetingError.changed }
            titleDialog = nil
            guard let editButton, let i = elements.firstIndex(where: { CFEqual($0, editButton) }),
                let text = elements[..<i].last(where: { Self.role($0) == "AXStaticText" }),
                !Self.value(text).isEmpty
            else { throw MeetingError.changed }
            title = Self.value(text)
            field = nil
            save = nil
        }
        guard let start = elements.firstIndex(where: { Self.role($0) == "AXGroup" && Self.name($0) == "Transcript" }),
            let end = elements.indices.first(where: { $0 > start && Self.role(elements[$0]) == "AXSplitter" }),
            button("Copy Transcript") != nil
        else { throw MeetingError.unavailable }
        var rows = [(String, AXUIElement, String)]()
        var time: String?
        var size = 0
        for e in elements[(start + 1)..<end] {
            if Self.role(e) == "AXButton" {
                let label = Self.name(e)
                time = label.range(of: #"^\[(?:\d+:)?\d{2}:\d{2}\]$"#, options: .regularExpression) == nil ? nil : label
            } else if Self.role(e) == "AXStaticText", let stamp = time {
                let text = Self.value(e)
                size += text.utf8.count
                guard !text.isEmpty, size <= 256_000 else { throw MeetingError.changed }
                rows.append((stamp, e, text))
                time = nil
            }
        }
        guard !rows.isEmpty, CFEqual(try Self.focusedWindow(app).0, target) else { throw MeetingError.changed }
        segments = rows
    }

    var passage: String { segments.map { $0.0 + " " + $0.2 }.joined(separator: "\n\n") }
    var token: String {
        let fields = [
            String(host.processIdentifier), processStart,
            String(windowID), meeting, title, passage,
        ]
        return SHA256.hash(data: Data(fields.map { "\($0.utf8.count):\($0)" }.joined().utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    func selectedText() throws -> String {
        func parameter(_ key: String, _ data: CFTypeRef) -> CFTypeRef? {
            var result: CFTypeRef?
            return AXUIElementCopyParameterizedAttributeValue(web, key as CFString, data, &result) == .success
                ? result : nil
        }
        func offsets(_ value: CFTypeRef) throws -> Range<Int> {
            guard CFGetTypeID(value) == AXTextMarkerRangeGetTypeID() else { throw MeetingError.selection }
            let range = value as! AXTextMarkerRange
            guard let a = parameter("AXIndexForTextMarker", AXTextMarkerRangeCopyStartMarker(range)) as? Int,
                let b = parameter("AXIndexForTextMarker", AXTextMarkerRangeCopyEndMarker(range)) as? Int,
                a >= 0, b > a
            else { throw MeetingError.selection }
            return a..<b
        }
        guard let marker = Self.attr(web, "AXSelectedTextMarkerRange") else { throw MeetingError.selection }
        let selected = try offsets(marker)
        guard selected.count <= 2000, let text = parameter("AXStringForTextMarkerRange", marker) as? String,
            text.utf16.count <= 2000, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { throw MeetingError.selection }
        for (_, element, body) in segments where body.contains(text) {
            guard let value = parameter("AXTextMarkerRangeForUIElement", element) else { continue }
            let valid = try offsets(value)
            if valid.lowerBound <= selected.lowerBound && selected.upperBound <= valid.upperBound,
                let current = Self.attr(web, "AXSelectedTextMarkerRange"), try offsets(current) == selected,
                parameter("AXStringForTextMarkerRange", current) as? String == text
            {
                return text
            }
        }
        throw MeetingError.selection
    }

    private func targets(_ element: AXUIElement) -> Bool {
        !host.isTerminated && NativeGuestWindow.start(host.processIdentifier) == processStart &&
            NativeGuestWindow.matches(pid: host.processIdentifier, window: window, windowID: windowID, target: element)
    }

    func rename(_ newTitle: String) throws -> MeetilyDocument {
        guard TranscriptEdit.canRename(from: title, to: newTitle), let edit else {
            throw MeetingError.invalidTitle
        }
        guard try MeetilyDocument(host).token == token, targets(edit),
            AXUIElementPerformAction(edit, kAXPressAction as CFString) == .success
        else { throw MeetingError.changed }
        Thread.sleep(forTimeInterval: 0.25)
        let form = try MeetilyDocument(host, editing: self)
        guard form.title == title, let dialog = form.titleDialog, let input = form.field,
            form.targets(input), Self.value(input) == title,
            AXUIElementSetAttributeValue(input, kAXValueAttribute as CFString, newTitle as CFString) == .success
        else { throw MeetingError.changed }
        Thread.sleep(forTimeInterval: 0.25)
        let check = try MeetilyDocument(host, editing: self)
        guard let same = check.titleDialog, CFEqual(dialog, same), check.title == newTitle,
            let field = check.field, CFEqual(field, input), let save = check.save, let priorSave = form.save,
            CFEqual(priorSave, save), check.targets(save), Self.value(field) == newTitle,
            AXUIElementPerformAction(save, kAXPressAction as CFString) == .success
        else { throw MeetingError.changed }
        Thread.sleep(forTimeInterval: 0.4)
        let result = try MeetilyDocument(host)
        guard result.processStart == processStart, CFEqual(result.window, window), CFEqual(result.web, web),
            result.meeting == meeting, result.windowID == windowID, result.title == newTitle,
            result.passage == passage
        else { throw MeetingError.changed }
        return result
    }
}

@MainActor
enum MeetilyControl {
    static func run(_ args: [String]) throws {
        guard args.count == 5, let pid = pid_t(args[2]), pid > 0,
            let host = NSRunningApplication(processIdentifier: pid),
            host.bundleURL?.resolvingSymlinksInPath().path
                == URL(fileURLWithPath: args[3]).resolvingSymlinksInPath().path,
            let started = NativeGuestWindow.start(pid), started == args[4]
        else { throw MeetingError.unavailable }
        let data = FileHandle.standardInput.readDataToEndOfFile()
        guard data.count <= 2048 else { throw MeetingError.unavailable }
        let request = try JSONDecoder().decode(MeetingRequest.self, from: data)
        // Explicit user gesture in Desktop. Wait for the user to return to this exact guest.
        // No activation, keystrokes, permission prompt, or read of a different window.
        for _ in 0..<80 {
            if host.isActive || host.isTerminated { break }
            guard getppid() > 1, NSWorkspace.shared.frontmostApplication?.processIdentifier == getppid() else {
                throw MeetingError.changed
            }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        }
        var doc = try MeetilyDocument(host)
        guard doc.processStart == started else { throw MeetingError.changed }
        var selection: String?
        switch request.action {
        case "inspect": break
        case "selection": selection = try doc.selectedText()
        case "rename":
            guard request.token == doc.token, let title = request.title else { throw MeetingError.changed }
            doc = try doc.rename(title)
        default: throw MeetingError.unavailable
        }
        let end = try MeetilyDocument(host)
        guard doc.token == end.token, CFEqual(doc.window, end.window) else { throw MeetingError.changed }
        if let selection {
            // Discard if the range changes before the user returns to Desktop.
            var returned = false
            for _ in 0..<48 {
                guard !host.isTerminated else { throw MeetingError.changed }
                if !host.isActive {
                    returned = NSWorkspace.shared.frontmostApplication?.processIdentifier == getppid()
                    break
                }
                guard try MeetilyDocument.focusedWindow(host).1 == end.windowID,
                    try end.selectedText() == selection
                else { throw MeetingError.changed }
                RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.12))
            }
            guard returned else { throw MeetingError.changed }
        }
        let result = MeetingReply(token: doc.token, title: doc.title, count: doc.segments.count, selection: selection)
        FileHandle.standardOutput.write(try JSONEncoder().encode(result))
    }
}

@MainActor
final class TranscriptPanel: NSObject, NSWindowDelegate, NSTextFieldDelegate {
    let host: NSRunningApplication
    let profile: URL
    private var originalDir: (dev_t, ino_t)?
    let corrections: Bool
    var title: String { corrections ? "Correct transcript" : "Label speakers" }
    var symbol: String { corrections ? "text.badge.checkmark" : "person.2" }
    private var panel: NSPanel?
    private let body = NSTextView()
    private let find = NSTextField()
    private let entry = NSTextField()
    private let status = NSTextField(wrappingLabelWithString: "")
    private let undo = NSButton()
    private let save = NSButton()
    private let showFile = NSButton()
    private var saved: (URL, dev_t, ino_t)?
    private var history: [(String, NSRange)] = []
    private var original = ""

    init(_ host: NSRunningApplication, profile: String, corrections: Bool) {
        self.host = host
        self.profile = URL(fileURLWithPath: profile, isDirectory: true)
        self.corrections = corrections
        super.init()
    }

    func show() {
        if let current = panel {
            NSApp.activate(ignoringOtherApps: true)
            current.makeKeyAndOrderFront(nil)
            return
        }
        do {
            let doc = try MeetilyDocument(host)
            original = doc.passage
            var info = stat()
            let docs = profile.appendingPathComponent("Documents")
            guard lstat(docs.path, &info) == 0, info.st_uid == getuid(),
                (info.st_mode & S_IFMT) == S_IFDIR, (info.st_mode & 0o077) == 0,
                docs.path == docs.resolvingSymlinksInPath().path
            else { throw MeetingError.changed }
            originalDir = (info.st_dev, info.st_ino)
            let window = NSPanel(
                contentRect: NSRect(x: 0, y: 0, width: 680, height: 530),
                styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
            window.title = title + " — " + doc.title
            window.isReleasedWhenClosed = false
            window.minSize = NSSize(width: 610, height: 380)
            window.delegate = self
            let root = NSStackView()
            root.orientation = .vertical
            root.alignment = .leading
            root.spacing = 12
            root.edgeInsets = NSEdgeInsets(top: 18, left: 18, bottom: 18, right: 18)
            let intro = NSTextField(
                wrappingLabelWithString: corrections
                    ? "Correct exact words in a copy of the loaded transcript. Changes leave Meetily untouched."
                    : "Select one speaker’s words within a paragraph, then add their name. The original stays unchanged."
            )
            let scroll = NSScrollView()
            scroll.borderType = .bezelBorder
            scroll.hasVerticalScroller = true
            body.isRichText = false
            body.isEditable = false
            body.isSelectable = true
            body.isVerticallyResizable = true
            body.isHorizontallyResizable = false
            body.autoresizingMask = [.width]
            body.textContainer?.widthTracksTextView = true
            body.textContainer?.containerSize = NSSize(width: 600, height: CGFloat.greatestFiniteMagnitude)
            body.textContainerInset = NSSize(width: 10, height: 10)
            body.font = .systemFont(ofSize: 14)
            body.string = original
            body.setAccessibilityLabel("Transcript copy")
            scroll.documentView = body
            let row = NSStackView()
            row.orientation = .horizontal
            row.spacing = 8
            func input(_ field: NSTextField, _ label: String) {
                field.stringValue = ""
                field.placeholderString = label
                field.setAccessibilityLabel(label)
                field.delegate = self
                field.widthAnchor.constraint(greaterThanOrEqualToConstant: 115).isActive = true
                row.addArrangedSubview(field)
            }
            if corrections { input(find, "Find word or name") }
            input(entry, corrections ? "Replace with" : "Speaker name")
            if corrections {
                row.addArrangedSubview(NSButton(title: "Next", target: self, action: #selector(nextMatch)))
            }
            let apply = NSButton(
                title: corrections ? "Replace" : "Label selection", target: self, action: #selector(applyOne))
            apply.keyEquivalent = "\r"
            row.addArrangedSubview(apply)
            if corrections {
                row.addArrangedSubview(NSButton(title: "Replace all", target: self, action: #selector(applyAll)))
            }
            undo.title = "Undo"
            undo.target = self
            undo.action = #selector(revert)
            undo.isEnabled = false
            undo.keyEquivalent = "z"
            undo.keyEquivalentModifierMask = .command
            save.title = "Save local copy"
            save.target = self
            save.action = #selector(saveCopy)
            save.keyEquivalent = "s"
            save.keyEquivalentModifierMask = .command
            save.isEnabled = false
            showFile.title = "Show in Finder"
            showFile.target = self
            showFile.action = #selector(revealCopy)
            showFile.isHidden = true
            let bottom = NSStackView(views: [status, undo, save, showFile])
            status.textColor = .secondaryLabelColor
            status.setContentHuggingPriority(.defaultLow, for: .horizontal)
            status.stringValue = "\(doc.segments.count) loaded paragraphs. Close to discard this copy."
            for view in [intro, scroll, row, bottom] as [NSView] {
                root.addArrangedSubview(view)
                view.widthAnchor.constraint(equalTo: root.widthAnchor, constant: -36).isActive = true
            }
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 150).isActive = true
            window.contentView = root
            window.setContentSize(NSSize(width: 680, height: 530))
            panel = window
            window.center()
            // Capture and validate the foreground transcript before changing focus.
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            window.makeFirstResponder(corrections ? find : body)
        } catch {
            let alert = NSAlert()
            alert.messageText = "Open a single Meetily transcript"
            alert.informativeText =
                "Keep its window in front and unobstructed. Reading the transcript requires Accessibility."
            alert.runModal()
        }
    }

    private var matches: [NSRange] {
        TranscriptEdit.matches(find.stringValue, in: body.string).filter { range in
            let text = body.string as NSString
            let line = text.lineRange(for: range)
            let prefix = text.substring(with: NSRange(location: line.location, length: range.location - line.location))
            return prefix.hasPrefix("[") && prefix.contains("] ")
        }
    }

    func controlTextDidChange(_ obj: Notification) {
        if corrections { status.stringValue = "\(matches.count) exact matches" }
    }

    private func highlight(_ range: NSRange) {
        body.setSelectedRange(range)
        body.scrollRangeToVisible(range)
    }

    @objc private func nextMatch() {
        let ranges = matches
        guard let first = ranges.first else {
            status.stringValue = "No exact matches"
            return
        }
        let range = ranges.first(where: { $0.location >= NSMaxRange(body.selectedRange()) }) ?? first
        highlight(range)
        status.stringValue = "\(ranges.count) exact matches"
    }

    @objc private func applyOne() { change(all: false) }
    @objc private func applyAll() { change(all: true) }

    private func change(all: Bool) {
        let name = entry.stringValue
        guard TranscriptEdit.validName(name) else {
            status.stringValue = "Enter a name or word on one line."
            return
        }
        let before = body.string
        let selected = body.selectedRange()
        var result = before
        var mark = selected
        if corrections {
            let ranges = matches
            guard let first = ranges.first, name != find.stringValue else {
                status.stringValue = "Check the word and replacement."
                return
            }
            let chosen =
                ranges.contains(selected)
                ? selected : ranges.first(where: { $0.location >= selected.location }) ?? first
            let edits = all ? ranges : [chosen]
            guard before.utf16.count + edits.count * (name.utf16.count - first.length) <= 300_000 else {
                status.stringValue = "Try a shorter replacement."
                return
            }
            let copy = NSMutableString(string: before)
            for r in edits.reversed() { copy.replaceCharacters(in: r, with: name) }
            result = copy as String
            mark = NSRange(location: all ? first.location : chosen.location, length: name.utf16.count)
            status.stringValue = "Replaced \(edits.count) of \(ranges.count) matches."
        } else {
            guard let label = TranscriptEdit.label(selected, in: before, speaker: name),
                before.utf16.count + label.utf16.count < 300_000
            else {
                status.stringValue = "Select only spoken words in one paragraph."
                return
            }
            result = (before as NSString).replacingCharacters(in: selected, with: label)
            mark.length = label.utf16.count
            status.stringValue = "Labeled the selected words."
        }
        history.append((before, selected))
        if history.count > 25 { history.removeFirst() }
        showFile.isHidden = true
        body.string = result
        highlight(mark)
        undo.isEnabled = true
        save.isEnabled = result != original
    }

    @objc private func revert() {
        guard let (text, range) = history.popLast() else { return }
        showFile.isHidden = true
        body.string = text
        highlight(range)
        undo.isEnabled = !history.isEmpty
        save.isEnabled = text != original
        status.stringValue = "Undid the last change."
    }

    @objc private func saveCopy() {
        guard !host.isTerminated, body.string != original else { return }
        // A directory descriptor pins the destination. Never follow a link or replace a file.
        guard profile.standardizedFileURL.path == profile.resolvingSymlinksInPath().path else {
            status.stringValue = "The private profile changed."
            return
        }
        let root = open(profile.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
        guard root >= 0 else {
            status.stringValue = "Cannot access the private profile."
            return
        }
        defer { close(root) }
        let dir = openat(root, "Documents", O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
        guard dir >= 0 else {
            status.stringValue = "Cannot access Documents."
            return
        }
        defer { close(dir) }
        var info = stat()
        guard let originalDir, fstat(dir, &info) == 0,
            info.st_dev == originalDir.0, info.st_ino == originalDir.1,
            info.st_uid == getuid(), (info.st_mode & 0o077) == 0
        else {
            status.stringValue = "The private folder changed."
            return
        }
        let name = (corrections ? "Corrections-" : "Speakers-") + String(UUID().uuidString.prefix(8)) + ".txt"
        let fd = openat(dir, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o600))
        guard fd >= 0 else {
            status.stringValue = "Could not create the copy. Try again."
            return
        }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: Data(body.string.utf8))
            try handle.synchronize()
            guard fstat(fd, &info) == 0, info.st_nlink == 1 else { throw MeetingError.changed }
            try handle.close()
            saved = (profile.appendingPathComponent("Documents").appendingPathComponent(name), info.st_dev, info.st_ino)
            showFile.isHidden = false
            status.stringValue = "Saved \(name)"
            save.isEnabled = false
        } catch {
            status.stringValue = "Could not finish saving. A partial file may remain."
        }
    }

    @objc private func revealCopy() {
        var info = stat()
        guard let (url, device, inode) = saved, url.path == url.resolvingSymlinksInPath().path,
            lstat(url.path, &info) == 0, info.st_dev == device, info.st_ino == inode,
            info.st_uid == getuid(), info.st_nlink == 1, (info.st_mode & S_IFMT) == S_IFREG
        else {
            status.stringValue = "The saved file moved or changed."
            return
        }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    func windowWillClose(_ notification: Notification) {
        body.string = ""
        history.removeAll()
        original = ""
        saved = nil
        originalDir = nil
        find.stringValue = ""
        entry.stringValue = ""
        panel = nil
    }
}
