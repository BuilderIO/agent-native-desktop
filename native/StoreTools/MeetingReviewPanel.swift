import AppKit
import UniformTypeIdentifiers

@MainActor
final class MeetingReviewPanel: NSObject, NSWindowDelegate {
    private let mode: MeetingReview
    private let profile: URL
    private let host: NSRunningApplication
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 440),
                                  styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    private let status = NSTextField(wrappingLabelWithString: "")
    private let content = NSTextView()
    private let choose = NSButton(), previous = NSButton(), next = NSButton(), mark = NSButton(), undo = NSButton()
    private let position = NSTextField(labelWithString: "")
    private var rows = [MeetingReview.Row]()
    private var reviewed = Set<Int>()
    private var history = [Int]()
    private var index = 0
    private var generation = 0
    private var loading = false

    init(_ mode: MeetingReview, profile: URL, host: NSRunningApplication) {
        self.mode = mode
        self.profile = profile
        self.host = host
        super.init()
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.title = mode.title
        window.minSize = NSSize(width: 520, height: 330)
        window.center()
        status.stringValue = mode.instructions
        status.textColor = .secondaryLabelColor
        status.font = .systemFont(ofSize: 12)
        content.isEditable = false
        content.isSelectable = true
        content.isAutomaticLinkDetectionEnabled = false
        content.textContainerInset = NSSize(width: 12, height: 8)
        content.autoresizingMask = [.width]
        content.isVerticallyResizable = true
        content.isHorizontallyResizable = false
        content.textContainer?.widthTracksTextView = true
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        scroll.documentView = content
        for (button, title, action, key) in [
            (choose, "Choose export…", #selector(selectFile), "o"),
            (previous, "Previous", #selector(back), "["),
            (next, "Next", #selector(forward), "]"),
            (undo, "Undo", #selector(undoMark), "z"),
            (mark, "Mark reviewed", #selector(toggle), "\r")
        ] {
            button.title = title
            button.bezelStyle = .rounded
            button.target = self
            button.action = action
            button.keyEquivalent = key
            button.keyEquivalentModifierMask = key == "\r" ? [] : .command
        }
        position.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        let header = NSStackView(views: [status, choose])
        let footer = NSStackView(views: [previous, next, position, NSView(), undo, mark])
        let stack = NSStackView(views: [header, scroll, footer])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        guard let view = window.contentView else { return }
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: view.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            header.widthAnchor.constraint(equalTo: stack.widthAnchor),
            scroll.widthAnchor.constraint(equalTo: stack.widthAnchor),
            footer.widthAnchor.constraint(equalTo: stack.widthAnchor)
        ])
        render()
    }

    func show() {
        guard !host.isTerminated else { return }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        if rows.isEmpty && !loading && window.attachedSheet == nil { selectFile() }
    }

    private func reset() {
        generation += 1
        loading = false
        index = 0
        rows.removeAll()
        history.removeAll()
        reviewed.removeAll()
        window.title = mode.title
        status.stringValue = mode.instructions
        render()
    }

    func windowWillClose(_ notification: Notification) { reset() }

    @objc private func selectFile() {
        guard !host.isTerminated, !loading, window.attachedSheet == nil else { return }
        let dialog = NSOpenPanel()
        dialog.directoryURL = profile.appendingPathComponent("Downloads", isDirectory: true)
        dialog.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
        dialog.resolvesAliases = false
        dialog.allowsMultipleSelection = false
        dialog.canChooseDirectories = false
        dialog.message = mode.instructions
        dialog.beginSheetModal(for: window) { [weak self] result in
            guard let self, self.window.isVisible, result == .OK, let file = dialog.url, !self.host.isTerminated else { return }
            self.reset()
            let request = self.generation
            self.loading = true
            self.choose.isEnabled = false
            self.status.stringValue = "Checking this export…"
            let mode = self.mode, profile = self.profile
            Task {
                let result = await Task.detached(priority: .userInitiated) {
                    Result { try mode.read(file, profile: profile) }
                }.value
                guard self.generation == request, !self.host.isTerminated, self.window.isVisible else { return }
                self.loading = false
                switch result {
                case .success(let rows):
                    self.rows = rows
                    self.window.title = mode.title + " · " + file.lastPathComponent
                    self.status.stringValue = mode == .details
                        ? "Check names, dates and amounts against the closest passages. Confirm any changes in Anarlog."
                        : "Compare each memo line with the summary. Different wording can still convey the same idea."
                case .failure(let error):
                    self.status.stringValue = (error as? MeetingReview.Failure)?.rawValue ?? MeetingReview.Failure.file.rawValue
                }
                self.render()
            }
        }
    }

    @objc private func back() { if index > 0 { index -= 1; render() } }
    @objc private func forward() { if index + 1 < rows.count { index += 1; render() } }
    @objc private func toggle() {
        guard rows.indices.contains(index) else { return }
        history.append(index)
        if reviewed.insert(index).inserted {
            if let remaining = rows.indices.first(where: { !reviewed.contains($0) }) { index = remaining }
        } else { reviewed.remove(index) }
        render()
    }
    @objc private func undoMark() {
        guard let prior = history.popLast() else { return }
        index = prior
        if !reviewed.insert(index).inserted { reviewed.remove(index) }
        render()
    }

    private func render() {
        choose.isEnabled = !loading
        previous.isEnabled = index > 0
        next.isEnabled = index + 1 < rows.count
        mark.isEnabled = !rows.isEmpty
        mark.title = reviewed.contains(index) ? "Mark not reviewed" : "Mark reviewed"
        undo.isEnabled = !history.isEmpty
        position.stringValue = rows.isEmpty ? "" : "\(index + 1) of \(rows.count) · \(reviewed.count) reviewed"
        let body = NSMutableAttributedString()
        func add(_ text: String, _ font: NSFont, _ color: NSColor) {
            body.append(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
        }
        let heading = NSFont.systemFont(ofSize: 12, weight: .semibold)
        let prose = NSFont.systemFont(ofSize: 14)
        if rows.indices.contains(index) {
            let row = rows[index]
            add(row.reason + "\n\n", .systemFont(ofSize: 17, weight: .semibold), .labelColor)
            add(mode == .details ? "Summary\n" : "Memo\n", heading, .secondaryLabelColor)
            add(row.line + "\n\n", prose, .labelColor)
            add(mode == .details ? "Related transcript passages\n" : "Related summary lines\n", heading, .secondaryLabelColor)
            add(row.evidence.isEmpty ? "No shared keywords. Review this line manually." : row.evidence.joined(separator: "\n\n"), prose, .labelColor)
        } else {
            add(mode == .details ? "Compare a summary with its transcript" : "Check what made it into the summary", .systemFont(ofSize: 17, weight: .semibold), .labelColor)
            add("\n\nChoose one Anarlog Markdown export. Review marks last until you close this window or choose another file. The original stays unchanged.", prose, .secondaryLabelColor)
        }
        content.textStorage?.setAttributedString(body)
        content.scrollRangeToVisible(NSRange(location: 0, length: 0))
    }
}
