import AppKit
import UniformTypeIdentifiers

@MainActor
final class OpenWhisprPanel: NSObject, NSWindowDelegate, NSTextViewDelegate {
    enum Mode: String {
        case corrections = "transcript-corrections", captions = "caption-check"
        var title: String { self == .captions ? "Check captions" : "Fix transcript terms" }
        var symbol: String { self == .captions ? "captions.bubble" : "text.magnifyingglass" }
    }
    let host: NSRunningApplication
    let mode: Mode
    private let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 640, height: 520),
                                styleMask: [.titled, .closable, .resizable, .nonactivatingPanel],
                                backing: .buffered, defer: false)
    private let rules = NSTextView.scrollableTextView()
    private let preview = NSTextView.scrollableTextView()
    private let status = NSTextField(wrappingLabelWithString: "")
    private let fileName = NSTextField(labelWithString: "")
    private let save = NSButton()
    private var input = "", output = "", stem = "Transcript"
    private var sourceURL: URL?
    private var ruleText: NSTextView { rules.documentView as! NSTextView }
    private var resultText: NSTextView { preview.documentView as! NSTextView }

    init(_ mode: Mode, _ host: NSRunningApplication) {
        self.mode = mode
        self.host = host
        super.init()
        panel.title = mode.title
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.minSize = NSSize(width: 510, height: 440)
        panel.center()
        let open = NSButton(title: mode == .captions ? "Open SRT…" : "Open text…", target: self, action: #selector(choose))
        open.keyEquivalent = "o"
        open.keyEquivalentModifierMask = [.command]
        fileName.lineBreakMode = .byTruncatingMiddle
        fileName.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let header = NSStackView(views: [open, fileName])
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        func row(_ view: NSView) {
            stack.addArrangedSubview(view)
            view.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        row(header)
        if mode == .captions {
            row(NSTextField(wrappingLabelWithString: "SRT times can be inaccurate. This tool preserves the supplied times."))
        }
        if mode == .corrections {
            row(NSTextField(labelWithString: "One correction per line, matching case. For example, Jon = John"))
            ruleText.isRichText = false
            ruleText.isAutomaticQuoteSubstitutionEnabled = false
            ruleText.isAutomaticTextReplacementEnabled = false
            ruleText.isAutomaticSpellingCorrectionEnabled = false
            ruleText.allowsUndo = true
            ruleText.delegate = self
            ruleText.setAccessibilityLabel("Corrections")
            rules.heightAnchor.constraint(equalToConstant: 90).isActive = true
            row(rules)
        }
        for view in [ruleText, resultText] {
            view.font = .systemFont(ofSize: 14)
            view.textContainerInset = NSSize(width: 10, height: 10)
        }
        resultText.isEditable = false
        resultText.setAccessibilityLabel(mode == .captions ? "Caption report and WebVTT" : "Corrected transcript")
        status.textColor = .secondaryLabelColor
        row(status)
        row(preview)
        save.title = mode == .captions ? "Save WebVTT…" : "Save corrected copy…"
        save.target = self
        save.action = #selector(exportCopy)
        save.keyEquivalent = "s"
        save.keyEquivalentModifierMask = [.command]
        row(NSStackView(views: [NSView(), save]))
        stack.translatesAutoresizingMaskIntoConstraints = false
        let content = panel.contentView!
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -16)
        ])
    }

    func show() {
        guard host.isActive, !host.isTerminated else { return }
        if panel.isVisible { panel.makeKeyAndOrderFront(nil); return }
        refresh()
        panel.makeKeyAndOrderFront(nil)
        if mode == .corrections { panel.makeFirstResponder(ruleText) }
    }

    func windowWillClose(_ notification: Notification) {
        sourceURL = nil
        input = ""
        output = ""
        stem = "Transcript"
        fileName.stringValue = ""
        ruleText.string = ""
        ruleText.undoManager?.removeAllActions()
        resultText.string = ""
    }

    @objc private func choose() {
        let picker = NSOpenPanel()
        let ext = mode == .captions ? "srt" : "txt"
        picker.allowedContentTypes = [UTType(filenameExtension: ext) ?? .plainText]
        picker.beginSheetModal(for: panel) { [weak self] choice in
            guard choice == .OK, let url = picker.url, let self else { return }
            self.load(url)
        }
    }

    func load(_ url: URL) {
        sourceURL = nil
        input = ""
        fileName.stringValue = ""
        refresh()
        do {
            let meta = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            guard meta.isRegularFile == true, meta.isSymbolicLink != true,
                  url.pathExtension.lowercased() == (mode == .captions ? "srt" : "txt") else { throw CocoaError(.fileReadUnsupportedScheme) }
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            let data = try file.read(upToCount: 1_000_001) ?? Data()
            guard !data.isEmpty, data.count <= 1_000_000, let text = String(data: data, encoding: .utf8),
                  !text.contains("\0") else { throw CocoaError(.fileReadCorruptFile) }
            input = text
            sourceURL = url
            fileName.stringValue = url.lastPathComponent
            stem = url.deletingPathExtension().lastPathComponent
            refresh()
        } catch {
            status.stringValue = "Choose a local UTF-8 \(mode == .captions ? "SRT" : "TXT") file up to 1 MB."
        }
    }

    func textDidChange(_ notification: Notification) { refresh() }

    private func refresh() {
        output = ""
        resultText.string = ""
        save.isEnabled = false
        guard !input.isEmpty else {
            status.stringValue = mode == .captions ? "Open subtitles to check reading speed, overlaps and line length." :
                "Open a TXT transcript exported from OpenWhispr."
            return
        }
        do {
            switch mode {
            case .captions:
                let report = try CaptionCheck.convert(input)
                output = report.vtt
                status.stringValue = "\(report.count) \(report.count == 1 ? "cue" : "cues") · \(report.issues.count) flagged · Original times preserved"
                resultText.string = (report.issues.isEmpty ? "" : report.issues.joined(separator: "\n") + "\n\n") + output
            case .corrections:
                resultText.string = input
                guard !ruleText.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    status.stringValue = "Enter a correction to see the changes."
                    return
                }
                let result = try TranscriptCorrections.correct(input, rules: ruleText.string)
                status.stringValue = result.count == 1 ? "1 correction" : "\(result.count) corrections"
                guard result.count > 0 else { return }
                output = result.text
                resultText.string = output
            }
            resultText.scrollToBeginningOfDocument(nil)
            save.isEnabled = true
        } catch { status.stringValue = error.localizedDescription }
    }

    @objc private func exportCopy() {
        guard !output.isEmpty else { return }
        let picker = NSSavePanel()
        let ext = mode == .captions ? "vtt" : "txt"
        picker.allowedContentTypes = [UTType(filenameExtension: ext) ?? .plainText]
        picker.nameFieldStringValue = stem + (mode == .captions ? ".vtt" : "-corrected.txt")
        picker.beginSheetModal(for: panel) { [weak self, output] choice in
            guard choice == .OK, let url = picker.url, let self, self.output == output else { return }
            do {
                guard url != self.sourceURL, url.pathExtension.lowercased() == ext else { throw CocoaError(.fileWriteFileExists) }
                try Data(output.utf8).write(to: url, options: .withoutOverwriting)
                self.status.stringValue = "Saved \(url.lastPathComponent)"
            } catch { self.status.stringValue = "Choose a new filename in a writable folder. Existing files are preserved." }
        }
    }
}
