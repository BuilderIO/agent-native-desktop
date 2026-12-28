import AppKit
import Foundation

// Read-only comparison: nothing here writes, moves, deletes or follows a symlink out of a picked folder.

struct FolderComparison: Equatable, Sendable {
    enum Status: Sendable { case onlyLeft, onlyRight, changed }
    struct Row: Equatable, Sendable {
        let path: String
        let status: Status
        let isDirectory: Bool
    }
    var rows: [Row] = []
    var onlyLeft = 0
    var onlyRight = 0
    var changed = 0
    /// Items that could not be read or were past a size or depth limit.
    var incomplete = 0
    var isIdentical: Bool { onlyLeft + onlyRight + changed + incomplete == 0 }
}

struct FolderLimits: Sendable {
    var maxEntries = 100_000
    var maxDepth = 40
    var maxRows = 10_000
    var maxBytes: Int64 = 8 << 30
    static let standard = FolderLimits()
}

enum CompareFoldersEngine {
    private enum Kind { case file, directory, symlink, other }
    private struct Entry {
        let path: String
        let kind: Kind
        let size: Int64
        let target: String?
    }

    private static let keys: [URLResourceKey] = [
        .isSymbolicLinkKey, .isDirectoryKey, .isRegularFileKey, .fileSizeKey,
    ]

    static func compare(left: URL, right: URL, limits: FolderLimits = .standard,
                        isCancelled: @Sendable () -> Bool) throws -> FolderComparison {
        var result = FolderComparison()
        let a = try scan(left, limits, isCancelled, &result.incomplete)
        let b = try scan(right, limits, isCancelled, &result.incomplete)
        var collapsed = Set<String>()
        var budget = limits.maxBytes
        var rows: [FolderComparison.Row] = []

        func add(_ entry: Entry, _ status: FolderComparison.Status) {
            switch status {
            case .onlyLeft: result.onlyLeft += 1
            case .onlyRight: result.onlyRight += 1
            case .changed: result.changed += 1
            }
            if rows.count < limits.maxRows {
                rows.append(.init(path: entry.path, status: status, isDirectory: entry.kind == .directory))
            }
        }

        for key in Set(a.keys).union(b.keys).sorted() {
            if isCancelled() { throw CancellationError() }
            if hasCollapsedAncestor(key, collapsed) { continue }
            switch (a[key], b[key]) {
            case let (x?, nil):
                add(x, .onlyLeft)
                if x.kind == .directory { collapsed.insert(key) }
            case let (nil, y?):
                add(y, .onlyRight)
                if y.kind == .directory { collapsed.insert(key) }
            case let (x?, y?):
                if x.kind != y.kind {
                    add(x, .changed)
                    collapsed.insert(key)
                    continue
                }
                switch x.kind {
                case .symlink:
                    if x.target != y.target { add(x, .changed) }
                case .file:
                    if x.size != y.size {
                        add(x, .changed)
                    } else {
                        switch try differs(x, y, left, right, &budget, isCancelled) {
                        case true?: add(x, .changed)
                        case nil: result.incomplete += 1
                        case false?: break
                        }
                    }
                case .directory, .other:
                    break
                }
            case (nil, nil):
                break
            }
        }
        result.rows = rows.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
        return result
    }

    private static func hasCollapsedAncestor(_ key: String, _ collapsed: Set<String>) -> Bool {
        if collapsed.isEmpty { return false }
        var prefix = Substring(key)
        while let slash = prefix.lastIndex(of: "/") {
            prefix = prefix[..<slash]
            if collapsed.contains(String(prefix)) { return true }
        }
        return false
    }

    /// Never descends through a symlink: a link is compared by its destination text.
    private static func scan(_ root: URL, _ limits: FolderLimits, _ isCancelled: @Sendable () -> Bool,
                             _ incomplete: inout Int) throws -> [String: Entry] {
        let fm = FileManager.default
        var entries: [String: Entry] = [:]
        var pending: [(url: URL, prefix: String, depth: Int)] = [(root, "", 0)]
        while let (dir, prefix, depth) = pending.popLast() {
            if isCancelled() { throw CancellationError() }
            guard let children = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys) else {
                incomplete += 1
                continue
            }
            for child in children {
                let name = child.lastPathComponent
                if name == ".DS_Store" { continue }
                if entries.count >= limits.maxEntries {
                    incomplete += 1
                    return entries
                }
                let path = prefix.isEmpty ? name : prefix + "/" + name
                let values = try? child.resourceValues(forKeys: Set(keys))
                let kind: Kind
                var target: String?
                if values?.isSymbolicLink == true {
                    kind = .symlink
                    target = try? fm.destinationOfSymbolicLink(atPath: child.path)
                } else if values?.isDirectory == true {
                    kind = .directory
                    if depth + 1 < limits.maxDepth {
                        pending.append((child, path, depth + 1))
                    } else {
                        incomplete += 1
                    }
                } else if values?.isRegularFile == true {
                    kind = .file
                } else {
                    kind = .other
                }
                entries[path.precomposedStringWithCanonicalMapping] = Entry(
                    path: path, kind: kind, size: Int64(values?.fileSize ?? 0),
                    target: target)
            }
        }
        return entries
    }

    private static func open(_ url: URL) -> FileHandle? {
        let descriptor = Darwin.open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        guard descriptor >= 0 else { return nil }
        var info = stat()
        guard fstat(descriptor, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else {
            close(descriptor)
            return nil
        }
        return FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    }

    /// nil means the files could not be compared (unreadable or over the byte budget).
    private static func differs(_ x: Entry, _ y: Entry, _ left: URL, _ right: URL, _ budget: inout Int64,
                                _ isCancelled: @Sendable () -> Bool) throws -> Bool? {
        if x.size > budget / 2 { return nil }
        budget -= x.size * 2
        guard let f = open(left.appendingPathComponent(x.path)),
              let g = open(right.appendingPathComponent(y.path)) else { return nil }
        defer {
            try? f.close()
            try? g.close()
        }
        let chunk = 1 << 20
        while true {
            if isCancelled() { throw CancellationError() }
            let p: Data, q: Data
            do {
                p = try f.read(upToCount: chunk) ?? Data()
                q = try g.read(upToCount: chunk) ?? Data()
            } catch {
                return nil
            }
            if p != q { return true }
            if p.isEmpty { return false }
        }
    }
}

@MainActor
final class CompareFolders: NSObject, NSTableViewDataSource, NSTableViewDelegate, NSWindowDelegate {
    private(set) var window: NSWindow?
    private(set) var comparison: FolderComparison?
    private(set) var statusText = ""
    private(set) var run: Task<Void, Never>?
    private var folders: [URL?] = [nil, nil]
    private var work: Task<FolderComparison, Error>?
    private var generation = 0

    private var wells: [FolderWell] = []
    private let table = NSTableView()
    private let placeholder = NSTextField(labelWithString: "Drop two folders to compare them.")
    private let summary = NSTextField(labelWithString: "")
    private let spinner = NSProgressIndicator()
    private let stop = NSButton(title: "Stop", target: nil, action: nil)
    private let reveal = NSButton(title: "Reveal in Finder", target: nil, action: nil)

    func show() {
        let window = ensureWindow()
        if #available(macOS 14.0, *) { NSApp.activate() } else { NSApp.activate(ignoringOtherApps: true) }
        window.makeKeyAndOrderFront(nil)
    }

    func setFolders(left: URL, right: URL) {
        folders = [nil, nil]
        accept(left, at: 0, compareNow: false)
        accept(right, at: 1, compareNow: true)
    }

    // MARK: Comparing

    private func accept(_ url: URL, at index: Int, compareNow: Bool = true) {
        _ = ensureWindow()
        let root = url.resolvingSymlinksInPath().standardizedFileURL
        guard (try? root.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else {
            setSummary("That is not a folder.")
            return
        }
        folders[index] = root
        wells[index].folder = root
        if compareNow { startIfReady() }
    }

    private func startIfReady() {
        cancel()
        comparison = nil
        table.reloadData()
        refresh()
        guard let left = folders[0], let right = folders[1] else { return }
        if left == right {
            setSummary("Pick two different folders.")
            return
        }
        generation += 1
        let mine = generation
        setSummary("Comparing…", busy: true)
        let job = Task.detached(priority: .userInitiated) {
            try CompareFoldersEngine.compare(left: left, right: right, isCancelled: { Task.isCancelled })
        }
        work = job
        run = Task { [weak self] in
            let outcome = await job.result
            guard let self, mine == self.generation else { return }
            self.work = nil
            switch outcome {
            case .success(let result):
                self.comparison = result
                self.setSummary(Self.describe(result))
            case .failure:
                self.setSummary("Stopped.")
            }
            self.table.reloadData()
            self.refresh()
        }
    }

    private func cancel() {
        work?.cancel()
        work = nil
        generation += 1
        run = nil
    }

    private static func describe(_ c: FolderComparison) -> String {
        var parts: [String] = []
        if c.onlyLeft > 0 { parts.append("\(c.onlyLeft) only in A") }
        if c.onlyRight > 0 { parts.append("\(c.onlyRight) only in B") }
        if c.changed > 0 { parts.append("\(c.changed) changed") }
        if parts.isEmpty && c.incomplete == 0 { return "The folders match." }
        if c.incomplete > 0 { parts.append("\(c.incomplete) could not be checked") }
        if c.rows.count < c.onlyLeft + c.onlyRight + c.changed {
            parts.append("showing the first \(c.rows.count)")
        }
        return parts.joined(separator: " · ")
    }

    private func setSummary(_ text: String, busy: Bool = false) {
        statusText = text
        summary.stringValue = text
        spinner.isHidden = !busy
        if busy { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
        stop.isHidden = !busy
        refresh()
    }

    private func refresh() {
        let idle = comparison == nil && work == nil
        placeholder.isHidden = !idle
        table.usesAlternatingRowBackgroundColors = !idle
        table.gridStyleMask = []
        table.headerView?.isHidden = idle
        reveal.isEnabled = table.selectedRow >= 0
    }

    // MARK: Reveal

    @objc private func revealSelected(_ sender: Any?) {
        guard let comparison, comparison.rows.indices.contains(table.selectedRow),
              let left = folders[0], let right = folders[1] else { return }
        let row = comparison.rows[table.selectedRow]
        let targets: [URL] = switch row.status {
        case .onlyLeft: [left.appendingPathComponent(row.path)]
        case .onlyRight: [right.appendingPathComponent(row.path)]
        case .changed: [left.appendingPathComponent(row.path), right.appendingPathComponent(row.path)]
        }
        let existing = targets.filter { (try? FileManager.default.attributesOfItem(atPath: $0.path)) != nil }
        if existing.isEmpty {
            setSummary("That item no longer exists.")
        } else {
            NSWorkspace.shared.activateFileViewerSelecting(existing)
        }
    }

    @objc private func stopComparing(_ sender: Any?) {
        cancel()
        setSummary("Stopped.")
    }

    // MARK: Table

    func numberOfRows(in tableView: NSTableView) -> Int { comparison?.rows.count ?? 0 }

    func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
        guard let item = comparison?.rows[row], let column else { return nil }
        let id = NSUserInterfaceItemIdentifier(column.identifier.rawValue)
        let cell = (tableView.makeView(withIdentifier: id, owner: nil) as? NSTableCellView) ?? {
            let cell = NSTableCellView()
            cell.identifier = id
            let field = NSTextField(labelWithString: "")
            field.lineBreakMode = .byTruncatingMiddle
            field.translatesAutoresizingMaskIntoConstraints = false
            cell.addSubview(field)
            cell.textField = field
            NSLayoutConstraint.activate([
                field.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 4),
                field.trailingAnchor.constraint(equalTo: cell.trailingAnchor, constant: -4),
                field.centerYAnchor.constraint(equalTo: cell.centerYAnchor),
            ])
            return cell
        }()
        guard let field = cell.textField else { return nil }
        if column.identifier.rawValue == "status" {
            switch item.status {
            case .onlyLeft: (field.stringValue, field.textColor) = ("Only in A", Self.statusColor(.onlyLeft))
            case .onlyRight: (field.stringValue, field.textColor) = ("Only in B", Self.statusColor(.onlyRight))
            case .changed: (field.stringValue, field.textColor) = ("Changed", Self.statusColor(.changed))
            }
            field.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        } else {
            field.stringValue = item.isDirectory ? item.path + "/" : item.path
            field.textColor = .labelColor
            field.font = .systemFont(ofSize: NSFont.systemFontSize)
        }
        return cell
    }

    /// Dark enough on white and bright enough on the dark table, so no status reads as pale text.
    private static func statusColor(_ status: FolderComparison.Status) -> NSColor {
        let (light, dark): (NSColor, NSColor) = switch status {
        case .onlyLeft: (NSColor(srgbRed: 0.75, green: 0.13, blue: 0.20, alpha: 1), NSColor(srgbRed: 1.0, green: 0.45, blue: 0.48, alpha: 1))
        case .onlyRight: (NSColor(srgbRed: 0.08, green: 0.45, blue: 0.20, alpha: 1), NSColor(srgbRed: 0.35, green: 0.85, blue: 0.50, alpha: 1))
        case .changed: (NSColor(srgbRed: 0.70, green: 0.36, blue: 0.0, alpha: 1), NSColor(srgbRed: 1.0, green: 0.72, blue: 0.25, alpha: 1))
        }
        return NSColor(name: nil) { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light }
    }

    func tableViewSelectionDidChange(_ notification: Notification) { refresh() }

    func windowWillClose(_ notification: Notification) { cancel() }

    // MARK: Window

    func ensureWindow() -> NSWindow {
        if let window { return window }
        let made = makeWindow()
        window = made
        return made
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 520),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "Compare Folders"
        window.minSize = NSSize(width: 560, height: 360)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.center()

        wells = ["A", "B"].enumerated().map { index, title in
            let well = FolderWell(title: title)
            well.onPick = { [weak self] url in self?.accept(url, at: index) }
            return well
        }
        let top = NSStackView(views: wells)
        top.distribution = .fillEqually
        top.spacing = 12

        for (id, title, width) in [("status", "Status", 100.0), ("path", "Path", 520.0)] {
            let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier(id))
            column.title = title
            column.width = width
            column.minWidth = 70
            column.resizingMask = id == "path" ? .autoresizingMask : .userResizingMask
            table.addTableColumn(column)
        }
        table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        table.usesAlternatingRowBackgroundColors = true
        table.dataSource = self
        table.delegate = self
        table.target = self
        table.doubleAction = #selector(revealSelected)
        table.setAccessibilityLabel("Differences")
        let scroll = NSScrollView()
        scroll.documentView = table
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        placeholder.textColor = .secondaryLabelColor
        placeholder.translatesAutoresizingMaskIntoConstraints = false

        summary.textColor = .secondaryLabelColor
        summary.lineBreakMode = .byTruncatingTail
        summary.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isHidden = true
        stop.target = self
        stop.action = #selector(stopComparing)
        stop.isHidden = true
        reveal.target = self
        reveal.action = #selector(revealSelected)
        reveal.isEnabled = false
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let bottom = NSStackView(views: [spinner, summary, spacer, stop, reveal])
        bottom.spacing = 8

        let content = NSStackView(views: [top, scroll, bottom])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 12
        content.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        content.translatesAutoresizingMaskIntoConstraints = false
        for view in [top, scroll, bottom] {
            view.widthAnchor.constraint(equalTo: content.widthAnchor, constant: -32).isActive = true
        }
        let host = NSView()
        host.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            content.topAnchor.constraint(equalTo: host.topAnchor),
            content.bottomAnchor.constraint(equalTo: host.bottomAnchor),
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 120),
        ])
        host.addSubview(placeholder)
        NSLayoutConstraint.activate([
            placeholder.centerXAnchor.constraint(equalTo: scroll.centerXAnchor),
            placeholder.centerYAnchor.constraint(equalTo: scroll.centerYAnchor, constant: 12),
        ])
        window.contentView = host
        return window
    }
}

@MainActor
private final class FolderWell: NSView {
    var onPick: ((URL) -> Void)?
    var folder: URL? { didSet { update() } }
    private let name = NSTextField(labelWithString: "")
    private let location = NSTextField(labelWithString: "")
    private let icon = NSImageView()
    private let choose = NSButton(title: "Choose…", target: nil, action: nil)
    private var highlighted = false { didSet { needsDisplay = true } }

    override var wantsUpdateLayer: Bool { true }

    init(title: String) {
        super.init(frame: .zero)
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.borderWidth = 1
        registerForDraggedTypes([.fileURL])
        setAccessibilityLabel("Folder \(title)")

        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 11, weight: .semibold)
        heading.textColor = .secondaryLabelColor
        name.font = .systemFont(ofSize: 13, weight: .semibold)
        name.lineBreakMode = .byTruncatingMiddle
        location.font = .systemFont(ofSize: 11)
        location.textColor = .secondaryLabelColor
        location.lineBreakMode = .byTruncatingHead
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.widthAnchor.constraint(equalToConstant: 32).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 32).isActive = true
        choose.target = self
        choose.action = #selector(pick)
        choose.controlSize = .small
        choose.setContentHuggingPriority(.required, for: .horizontal)
        choose.setContentCompressionResistancePriority(.required, for: .horizontal)

        let text = NSStackView(views: [heading, name, location])
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 2
        let gap = NSView()
        gap.setContentHuggingPriority(.init(1), for: .horizontal)
        gap.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        let row = NSStackView(views: [icon, text, gap, choose])
        row.spacing = 10
        row.alignment = .centerY
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            row.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
        ])
        location.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        for view in [name, location, text] { view.setContentHuggingPriority(.init(300), for: .horizontal) }
        name.setContentCompressionResistancePriority(.init(250), for: .horizontal)
        text.setContentCompressionResistancePriority(.init(250), for: .horizontal)
        update()
    }

    required init?(coder: NSCoder) { nil }

    private func update() {
        if let folder {
            name.stringValue = folder.lastPathComponent
            location.stringValue = (folder.deletingLastPathComponent().path as NSString).abbreviatingWithTildeInPath
            icon.image = NSWorkspace.shared.icon(forFile: folder.path)
        } else {
            name.stringValue = "Drop a folder"
            location.stringValue = ""
            icon.image = NSImage(systemSymbolName: "folder", accessibilityDescription: nil)
        }
        location.isHidden = folder == nil
        setAccessibilityValue(folder?.path ?? "No folder")
    }

    override func updateLayer() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.backgroundColor = (highlighted ? NSColor.controlAccentColor.withAlphaComponent(0.12)
                                                  : NSColor.controlBackgroundColor).cgColor
            layer?.borderColor = (highlighted ? NSColor.controlAccentColor : NSColor.separatorColor).cgColor
        }
    }

    @objc private func pick() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.prompt = "Choose"
        if panel.runModal() == .OK, let url = panel.url { onPick?(url) }
    }

    private func folderURL(_ info: NSDraggingInfo) -> URL? {
        let urls = info.draggingPasteboard.readObjects(forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]) as? [URL]
        guard let url = urls?.first, urls?.count == 1,
              (try? url.resolvingSymlinksInPath().resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
        else { return nil }
        return url
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard folderURL(sender) != nil else { return [] }
        highlighted = true
        return .link
    }

    override func draggingExited(_ sender: NSDraggingInfo?) { highlighted = false }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        highlighted = false
        guard let url = folderURL(sender) else { return false }
        onPick?(url)
        return true
    }
}
