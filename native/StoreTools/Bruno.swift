import AppKit
import UniformTypeIdentifiers

enum BrunoCheck: String, CaseIterable {
    case requests = "check-import"
    case environments = "compare-environments"

    var title: String { self == .requests ? "Check Postman import" : "Compare environments" }
    var symbol: String { self == .requests ? "folder.badge.questionmark" : "square.2.layers.3d" }
    var labels: [String] { self == .requests ? ["Postman collection", "Bruno collection"] : ["Reference environment", "Target environment"] }

    enum Invalid: Error { case format, duplicate, size }
    struct Row: Equatable {
        let name: String
        let detail: String
        let changed: Bool
    }

    // Decode just the structural fields. Never render raw JSON, URLs, values or decoder errors.
    private struct Export: Decodable {
        let item, items: [Item]?
        let variables: [Variable]?
        let info: Info?
        let extends: String?
        struct Info: Decodable { let type: String? }
    }
    private struct Envelope: Decodable { let collection: Export }
    private struct Item: Decodable {
        let name: String
        let item, items: [Item]?
        let request: Request?
        struct Request: Decodable {
            let method: String
            let url: Address?
            let params: [Parameter]?
        }
        struct Parameter: Decodable { let name, type: String }
        struct Address: Decodable {
            let query: [Query]?
            let rawQuery: Bool
            struct Query: Decodable { let key: String }
            enum Keys: CodingKey { case query }
            init(from decoder: Decoder) throws {
                if let text = try? decoder.singleValueContainer().decode(String.self) {
                    // Raw URLs are not reliable evidence of named parameters.
                    rawQuery = text.contains("?")
                    query = nil
                } else {
                    rawQuery = false
                    query = try decoder.container(keyedBy: Keys.self).decodeIfPresent([Query].self, forKey: .query)
                }
            }
        }
    }
    private struct Variable: Decodable {
        let name: String
        let enabled, secret: Bool
    }
    struct Shape: Equatable {
        let label: String
        let names: [String]
    }
    typealias Snapshot = [[String]: Shape]

    func read(_ data: Data, at index: Int) throws -> Snapshot {
        guard data.count <= 8_000_000 else { throw Invalid.size }
        let decoder = JSONDecoder()
        let postman = self == .requests && index == 0
        let file: Export
        if postman, let wrapper = try? decoder.decode(Envelope.self, from: data) {
            file = wrapper.collection
        } else {
            file = try decoder.decode(Export.self, from: data)
        }
        var snapshot = Snapshot()
        func add(_ path: [String], _ shape: Shape) throws {
            guard snapshot.count < 5000 else { throw Invalid.size }
            guard snapshot.updateValue(shape, forKey: path) == nil else { throw Invalid.duplicate }
        }
        func walk(_ items: [Item], _ path: [String]) throws {
            guard path.count < 40 else { throw Invalid.size }
            for item in items {
                let key = path + [item.name]
                if let children = postman ? item.item : item.items, item.request == nil {
                    try walk(children, key)
                } else {
                    guard let request = item.request,
                          ["GET","POST","PUT","DELETE","PATCH","HEAD","OPTIONS","TRACE","CONNECT"].contains(request.method)
                    else { throw Invalid.format }
                    if postman && request.url?.rawQuery == true { throw Invalid.format }
                    let names = postman ? request.url?.query?.map(\.key) ?? []
                        : request.params?.filter { $0.type == "query" }.map(\.name) ?? []
                    try add(key, Shape(label: request.method, names: names.sorted()))
                }
            }
        }
        switch self {
        case .requests:
            guard let items = postman ? file.item : file.items else { throw Invalid.format }
            try walk(items, [])
            guard !snapshot.isEmpty else { throw Invalid.format }
        case .environments:
            guard file.info?.type == "bruno-environment", let variables = file.variables,
                  file.extends == nil else { throw Invalid.format }
            for variable in variables {
                let state = (variable.enabled ? "Enabled" : "Disabled") + (variable.secret ? " · secret" : " · plain")
                try add([variable.name], Shape(label: state, names: []))
            }
        }
        return snapshot
    }

    func compare(_ left: Snapshot, _ right: Snapshot) -> [Row] {
        let paths = Set(left.keys).union(right.keys).sorted { $0.lexicographicallyPrecedes($1) }
        return paths.map { path in
            let a = left[path], b = right[path]
            func describe(_ shape: Shape?) -> String {
                guard let shape else { return "Missing" }
                return shape.label + (shape.names.isEmpty ? "" : "   " + shape.names.joined(separator: ", "))
            }
            return Row(name: path.joined(separator: "  ›  "),
                       detail: a == b ? describe(a) : describe(a) + "   →   " + describe(b), changed: a != b)
        }
    }
}

@MainActor
final class BrunoPanel: NSObject, NSWindowDelegate {
    let check: BrunoCheck
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 590, height: 396),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    private let summary = NSTextField(labelWithString: "")
    private let output = NSTextView.scrollableTextView()
    private var snapshots: [BrunoCheck.Snapshot?] = [nil, nil]
    private var buttons: [NSButton] = []

    init(_ check: BrunoCheck) {
        self.check = check
        super.init()
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.title = check.title
        window.minSize = NSSize(width: 540, height: 320)
        let root = window.contentView!
        let header = NSTextField(labelWithString: check.title)
        header.font = .systemFont(ofSize: 21, weight: .semibold)
        let reset = NSButton(title: "Clear", target: self, action: #selector(clear))
        reset.keyEquivalent = "k"
        let bar = NSStackView(views: [header, NSView(), reset])
        for (index, label) in check.labels.enumerated() {
            let button = NSButton(title: label + "…", target: self, action: #selector(choose(_:)))
            button.tag = index
            button.keyEquivalent = String(index + 1)
            buttons.append(button)
        }
        let inputs = NSStackView(views: buttons)
        inputs.distribution = .fillEqually
        let note = NSTextField(labelWithString: "Local JSON files only. Values stay hidden. No requests are sent.")
        note.textColor = .secondaryLabelColor
        note.font = .systemFont(ofSize: 12)
        summary.font = .systemFont(ofSize: 13, weight: .semibold)
        let text = output.documentView as! NSTextView
        text.isEditable = false
        text.textContainerInset = NSSize(width: 10, height: 9)
        output.borderType = .bezelBorder
        let stack = NSStackView(views: [bar, note, inputs, summary, output])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: root.topAnchor, constant: 18),
            stack.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -20),
            stack.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -20),
            bar.widthAnchor.constraint(equalTo: stack.widthAnchor),
            inputs.widthAnchor.constraint(equalTo: stack.widthAnchor),
            output.widthAnchor.constraint(equalTo: stack.widthAnchor)
        ])
        clear()
    }

    func show() {
        NSApp.activate(ignoringOtherApps: true)
        if !window.isVisible { window.center() }
        window.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) { clear() }

    @objc private func clear() {
        snapshots = [nil, nil]
        refresh()
    }

    @objc private func choose(_ sender: NSButton) {
        let picker = NSOpenPanel()
        picker.allowedContentTypes = [.json]
        picker.message = check.labels[sender.tag]
        picker.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let url = picker.url else { return }
            self?.load(url, at: sender.tag)
        }
    }

    func load(_ url: URL, at index: Int) {
        snapshots[index] = nil
        refresh()
        do {
            guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                throw BrunoCheck.Invalid.format
            }
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            snapshots[index] = try check.read(file.read(upToCount: 8_000_001) ?? Data(), at: index)
            refresh()
        } catch BrunoCheck.Invalid.duplicate {
            summary.stringValue = "Duplicate names. Rename one in the same folder or environment and retry."
        } catch BrunoCheck.Invalid.size {
            summary.stringValue = "Choose a smaller export (up to 8 MB and 5,000 entries)."
        } catch {
            summary.stringValue = check == .requests ? "Choose an HTTP collection with structured query parameters." :
                "Choose one Bruno environment JSON file without inheritance."
        }
    }

    private func refresh() {
        for (index, button) in buttons.enumerated() {
            button.title = (snapshots[index] == nil ? "" : "✓  ") + check.labels[index] + "…"
        }
        let text = output.documentView as! NSTextView
        text.string = ""
        guard let left = snapshots[0], let right = snapshots[1] else {
            summary.stringValue = "Choose " + check.labels[leftMissingIndex].lowercased() + " to compare."
            return
        }
        let rows = check.compare(left, right)
        let changes = rows.filter(\.changed)
        summary.stringValue = "\(changes.count) differences  ·  \(rows.count - changes.count) matching " +
            (check == .requests ? "requests" : "variables")
        let result = NSMutableAttributedString()
        for row in changes + rows.filter({ !$0.changed }) {
            result.append(NSAttributedString(string: (row.changed ? "◆  " : "✓  ") + row.name + "\n",
                attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium),
                             .foregroundColor: row.changed ? NSColor.systemOrange : NSColor.labelColor]))
            result.append(NSAttributedString(string: "   " + row.detail + "\n\n",
                attributes: [.font: NSFont.monospacedSystemFont(ofSize: 12, weight: .regular),
                             .foregroundColor: NSColor.secondaryLabelColor]))
        }
        text.textStorage?.setAttributedString(result)
        text.scrollToBeginningOfDocument(nil)
    }

    private var leftMissingIndex: Int { snapshots[0] == nil ? 0 : 1 }
}
