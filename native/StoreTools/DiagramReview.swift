import AppKit
import Compression
import SwiftUI
import UniformTypeIdentifiers

private extension XMLElement {
    func attr(_ key: String) -> String? { attribute(forName: key)?.stringValue }
    func number(_ key: String) -> CGFloat {
        guard let value = Double(attr(key) ?? ""), value.isFinite, abs(value) < 1e8 else { return 0 }
        return CGFloat(value)
    }
    var point: CGPoint { CGPoint(x: number("x"), y: number("y")) }
}

struct Diagram {
    struct Cell {
        let id, label, parent: String
        let edge: Bool
        let bounds: CGRect
        /// Group containers and `connectable="0"` cells can't take a line end.
        let connectable: Bool
        let source, target: String?
        let start, end: CGPoint?
        var name: String { label.isEmpty ? "#\(id)" : label }
    }

    struct Page {
        let id, name: String
        var cells: [String: Cell] = [:]
        /// Every cell's parent, layers included, and the cells switched off.
        var parents: [String: String] = [:]
        var hidden: Set<String> = []

        func isHidden(_ id: String) -> Bool {
            var key: String? = id
            for _ in 0..<64 {
                guard let current = key else { return false }
                if hidden.contains(current) { return true }
                key = parents[current]
            }
            return false
        }

        func origin(_ id: String) -> CGPoint? {
            var point = CGPoint.zero
            var key = id
            for _ in 0..<64 {
                guard let cell = cells[key] else { return point }
                point.x += cell.bounds.minX
                point.y += cell.bounds.minY
                key = cell.parent
            }
            return nil
        }

        func describe(_ cell: Cell) -> String {
            guard cell.edge else { return cell.name }
            func terminal(_ id: String?) -> String {
                id.flatMap { cells[$0]?.name } ?? "Loose end"
            }
            let route = terminal(cell.source) + " → " + terminal(cell.target)
            return cell.label.isEmpty ? route : "\(cell.label) · \(route)"
        }
    }

    struct Finding: Equatable {
        let page, title, before, after, detail: String
        var beforeCaption = "Earlier"
        var afterCaption = "Newer"
    }

    var pages: [Page] = []
    enum Failure: Error { case invalid, tooLarge }

    private static func root(_ data: Data) throws -> XMLElement {
        guard let xml = String(data: data, encoding: .utf8), !xml.contains("<!DOCTYPE"),
              !xml.utf8.contains(0),
              let root = try XMLDocument(xmlString: xml, options: [.nodeLoadExternalEntitiesNever]).rootElement()
        else { throw Failure.invalid }
        return root
    }

    init(_ data: Data) throws {
        let limit = 16 << 20
        guard data.count <= limit else { throw Failure.tooLarge }
        let root = try Self.root(data)
        let diagrams = root.name == "mxGraphModel" ? [root] : root.elements(forName: "diagram")
        guard !diagrams.isEmpty else { throw Failure.invalid }
        guard diagrams.count <= 512 else { throw Failure.tooLarge }
        var buffer = [UInt8]()
        var budget = limit
        var ids = Set<String>()
        for diagram in diagrams {
            let model: XMLElement
            if diagram.name == "mxGraphModel" {
                model = diagram
            } else if let child = diagram.elements(forName: "mxGraphModel").first {
                model = child
            } else {
                guard let text = diagram.stringValue,
                      let bytes = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
                      !bytes.isEmpty else { throw Failure.invalid }
                if buffer.isEmpty { buffer = [UInt8](repeating: 0, count: limit + 1) }
                let count = bytes.withUnsafeBytes { raw in
                    compression_decode_buffer(&buffer, budget + 1, raw.bindMemory(to: UInt8.self).baseAddress!,
                                              bytes.count, nil, COMPRESSION_ZLIB)
                }
                guard count <= budget else { throw Failure.tooLarge }
                budget -= count
                guard let xml = String(bytes: buffer.prefix(count), encoding: .utf8)?.removingPercentEncoding
                else { throw Failure.invalid }
                model = try Self.root(Data(xml.utf8))
            }
            guard model.name == "mxGraphModel", let graph = model.elements(forName: "root").first
            else { throw Failure.invalid }
            let name = diagram.attr("name") ?? "Page \(pages.count + 1)"
            var page = Page(id: diagram.attr("id") ?? name, name: name)
            guard ids.insert(page.id).inserted else { throw Failure.invalid }
            for case let item as XMLElement in graph.children ?? [] {
                guard let cell = item.name == "mxCell" ? item : item.elements(forName: "mxCell").first,
                      let id = item.attr("id") ?? cell.attr("id") else { continue }
                // Layers are neither vertices nor edges, but they can be hidden.
                if let parent = cell.attr("parent") { page.parents[id] = parent }
                if cell.attr("visible") == "0" { page.hidden.insert(id) }
                guard cell.attr("vertex") == "1" || cell.attr("edge") == "1" else { continue }
                guard page.cells[id] == nil else { throw Failure.invalid }
                let geometry = cell.elements(forName: "mxGeometry").first
                func endpoint(_ key: String) -> CGPoint? {
                    geometry?.elements(forName: "mxPoint").first { $0.attr("as") == key }?.point
                }
                let rawLabel = item.attr("label") ?? cell.attr("value") ?? ""
                guard rawLabel.utf8.count <= 65536, page.cells.count < 50000 else { throw Failure.tooLarge }
                let style = (cell.attr("style") ?? "").split(separator: ";")
                var text = rawLabel
                    .replacingOccurrences(of: "<[^>]*>", with: " ", options: .regularExpression)
                    .replacingOccurrences(of: "&nbsp;", with: " ")
                // HTML labels keep their own entities. `&amp;` goes last so it can't form new ones.
                if style.contains("html=1") {
                    for (entity, value) in [("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&")] {
                        text = text.replacingOccurrences(of: entity, with: value)
                    }
                }
                let label = text.trimmingCharacters(in: .whitespacesAndNewlines)
                page.cells[id] = Cell(id: id, label: label, parent: cell.attr("parent") ?? "",
                    edge: cell.attr("edge") == "1",
                    bounds: CGRect(origin: geometry?.point ?? .zero,
                                   size: CGSize(width: geometry?.number("width") ?? 0, height: geometry?.number("height") ?? 0)),
                    connectable: cell.attr("connectable") != "0" && !style.contains("group"),
                    source: cell.attr("source"), target: cell.attr("target"),
                    start: endpoint("sourcePoint"), end: endpoint("targetPoint"))
            }
            pages.append(page)
        }
    }

    static let findingLimit = 500

    func looseEnds() throws -> [Finding] { try looseEndReport().findings }

    /// Ends near a shape come first. `omitted` counts the results past the limit.
    func looseEndReport() throws -> (findings: [Finding], omitted: Int) {
        var near: [Finding] = [], far: [Finding] = []
        var total = 0
        var budget = 5_000_000
        let reach: CGFloat = 12, tile: CGFloat = 256
        func column(_ value: CGFloat) -> Int { Int((value / tile).rounded(.down)) }
        func short(_ text: String) -> String { text.count > 80 ? String(text.prefix(79)) + "…" : text }
        for page in pages {
            // Bucket shapes by position, so large pages don't compare every end with every shape.
            var buckets: [SIMD2<Int>: [(Cell, CGRect)]] = [:]
            var large: [(Cell, CGRect)] = []
            for cell in page.cells.values.sorted(by: { $0.id < $1.id }) {
                guard !cell.edge, cell.connectable, !cell.bounds.isEmpty, !page.isHidden(cell.id),
                      let origin = page.origin(cell.id) else { continue }
                let box = CGRect(origin: origin, size: cell.bounds.size)
                let zone = box.insetBy(dx: -reach, dy: -reach)
                guard max(abs(zone.minX), abs(zone.minY), abs(zone.maxX), abs(zone.maxY)) < 1e9,
                      zone.width < tile * 8, zone.height < tile * 8 else { large.append((cell, box)); continue }
                for x in column(zone.minX)...column(zone.maxX) {
                    for y in column(zone.minY)...column(zone.maxY) {
                        buckets[SIMD2(x, y), default: []].append((cell, box))
                    }
                }
            }
            // Visio import represents a floating endpoint as an empty, zero-size vertex.
            func isStub(_ cell: Cell) -> Bool { !cell.edge && cell.label.isEmpty && cell.bounds.size == .zero }
            func connection(_ id: String?) -> Cell? {
                id.flatMap { page.cells[$0] }.flatMap { isStub($0) ? nil : $0 }
            }
            for line in page.cells.values.filter(\.edge).sorted(by: { $0.id < $1.id }) {
                guard !page.isHidden(line.id), let offset = page.origin(line.parent) else { continue }
                for (side, terminal, point, other) in [("Start", line.source, line.start, line.target),
                                                       ("End", line.target, line.end, line.source)] {
                    // A missing, empty or deleted terminal leaves the end free.
                    guard connection(terminal) == nil else { continue }
                    let tip: CGPoint?
                    if let terminal, page.cells[terminal] != nil {
                        tip = page.origin(terminal)
                    } else {
                        tip = point.map { CGPoint(x: $0.x + offset.x, y: $0.y + offset.y) }
                    }
                    total += 1
                    var best: (Cell, CGFloat)?
                    if let tip, max(abs(tip.x), abs(tip.y)) < 1e9 {
                        let candidates = [buckets[SIMD2(column(tip.x), column(tip.y))] ?? [], large]
                        let count = candidates[0].count + candidates[1].count
                        // Out of budget: keep listing ends, without the nearby-shape hint.
                        if count <= budget {
                            budget -= count
                            for group in candidates {
                                for (shape, box) in group where shape.id != other && shape.id != line.parent {
                                    let dx = max(box.minX - tip.x, tip.x - box.maxX)
                                    let dy = max(box.minY - tip.y, tip.y - box.maxY)
                                    let distance = box.contains(tip) ? -max(dx, dy) : hypot(max(0, dx), max(0, dy))
                                    if distance <= reach && distance < (best?.1 ?? .infinity) { best = (shape, distance) }
                                }
                            }
                        }
                    }
                    guard (best == nil ? far.count : near.count) < Self.findingLimit else { continue }
                    let connected = connection(other).map { short($0.name) } ?? "Not connected"
                    let position = tip.map { "(\(Int(max(-1e9, min(1e9, $0.x)))), \(Int(max(-1e9, min(1e9, $0.y)))))   ·   " } ?? ""
                    let name = "Line " + short(line.label.isEmpty ? "#\(line.id)" : line.label)
                    if let (shape, gap) = best {
                        let target = short(shape.name)
                        near.append(Finding(page: page.name, title: "\(side) near \(target)",
                            before: side == "End" ? connected : target, after: side == "End" ? target : connected,
                            detail: "\(position)\(Int(gap.rounded())) units from boundary   ·   \(name)",
                            beforeCaption: side == "End" ? "From" : "Near",
                            afterCaption: side == "End" ? "Near" : "To"))
                    } else {
                        far.append(Finding(page: page.name, title: "\(side) not connected",
                            before: side == "End" ? connected : "Not connected",
                            after: side == "End" ? "Not connected" : connected,
                            detail: position + name, beforeCaption: "From", afterCaption: "To"))
                    }
                }
            }
        }
        let findings = Array((near + far).prefix(Self.findingLimit))
        return (findings, total - findings.count)
    }

    func changes(to new: Diagram) -> [Finding] {
        var changes: [Finding] = []
        let oldPages = Dictionary(uniqueKeysWithValues: pages.map { ($0.id, $0) })
        let newPages = Dictionary(uniqueKeysWithValues: new.pages.map { ($0.id, $0) })
        for page in pages + new.pages.filter({ oldPages[$0.id] == nil }) {
            let old = oldPages[page.id], next = newPages[page.id]
            if old?.name != next?.name {
                changes.append(Finding(page: page.name, title: old == nil ? "Page added" : next == nil ? "Page removed" : "Page renamed",
                                       before: old?.name ?? "—", after: next?.name ?? "—", detail: "Page #\(page.id)"))
            }
            guard let old, let next else { continue }
            for key in Set(old.cells.keys).union(next.cells.keys).sorted() {
                let a = old.cells[key], b = next.cells[key]
                let kind = (a ?? b)?.edge == true ? "Connection" : "Shape"
                let title: String
                if a == nil { title = "\(kind) added" }
                else if b == nil { title = "\(kind) removed" }
                else if a?.source != b?.source || a?.target != b?.target { title = "Connection changed" }
                else if a?.label != b?.label { title = "Label changed" }
                else { continue }
                changes.append(Finding(page: next.name, title: title, before: a.map(old.describe) ?? "—",
                                       after: b.map(next.describe) ?? "—", detail: "\(kind) #\(key)"))
            }
        }
        return changes
    }
}

@MainActor
final class DiagramReview {
    enum Mode: String {
        case loose = "loose-connectors", compare = "compare-revisions"
        var title: String { self == .loose ? "Check loose connectors" : "Compare revisions" }
    }
    let mode: Mode
    private var window: NSWindow?
    init(_ mode: Mode) { self.mode = mode }

    func show() {
        NSApp.activate(ignoringOtherApps: true)
        if let window, window.isVisible { window.makeKeyAndOrderFront(nil); return }
        func pick(_ title: String) -> URL? {
            let panel = NSOpenPanel()
            panel.message = title
            panel.allowedContentTypes = ["drawio", "xml", "dio"].compactMap { UTType(filenameExtension: $0) }
            return panel.runModal() == .OK ? panel.url : nil
        }
        guard let first = pick(mode == .loose ? "Choose a saved diagram" : "Choose the earlier diagram") else { return }
        let second = mode == .compare ? pick("Choose the newer diagram") : nil
        if mode == .compare && second == nil { return }
        do {
            func read(_ url: URL) throws -> Diagram {
                let file = try FileHandle(forReadingFrom: url)
                defer { try? file.close() }
                return try Diagram(file.read(upToCount: (16 << 20) + 1) ?? Data())
            }
            let diagram = try read(first)
            let report = try second.map { (findings: diagram.changes(to: try read($0)), omitted: 0) }
                ?? diagram.looseEndReport()
            let names = [first, second].compactMap { $0?.lastPathComponent }.joined(separator: " → ")
            let panel = NSWindow(contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            panel.title = mode.title
            panel.isReleasedWhenClosed = false
            panel.contentView = NSHostingView(rootView: DiagramResults(mode: mode, files: names, rows: report.findings, omitted: report.omitted) { [weak panel] in
                panel?.close()
            })
            panel.setContentSize(panel.contentView!.fittingSize)
            panel.center()
            panel.makeKeyAndOrderFront(nil)
            window = panel
        } catch {
            let alert = NSAlert()
            alert.messageText = "Couldn’t read the diagram"
            alert.informativeText = (error as? Diagram.Failure) == .tooLarge
                ? "Try a smaller diagram or save individual pages separately."
                : "Choose a saved .drawio file. For a Visio .vsdx file, import it and save as .drawio first."
            alert.runModal()
        }
    }
}

struct DiagramResults: View {
    let mode: DiagramReview.Mode
    let files: String
    let rows: [Diagram.Finding]
    let omitted: Int
    let close: () -> Void
    @State private var index = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(files, systemImage: "doc").foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            if rows.isEmpty {
                Text(mode == .loose ? "No unconnected ends found." :
                     "No page, label or connection changes found. Layout and styles aren’t compared.")
                    .frame(maxWidth: .infinity, minHeight: 100)
            } else {
                let item = rows[index]
                HStack {
                    Text(item.page).fontWeight(.medium).lineLimit(1)
                    Spacer()
                    Text("\(index + 1) of \(rows.count)" + (omitted > 0 ? ", and \(omitted) more" : ""))
                        .monospacedDigit().foregroundStyle(.secondary)
                }
                Divider()
                Text(item.title).font(.title2.bold()).lineLimit(2)
                HStack(spacing: 12) {
                    value(item.before, caption: item.beforeCaption)
                    Image(systemName: mode == .compare ? "arrow.right" : "link.badge.plus")
                        .foregroundStyle(mode == .compare ? Color.secondary : Color.orange)
                    value(item.after, caption: item.afterCaption)
                }
                Text(item.detail).foregroundStyle(.secondary).lineLimit(2)
                if mode == .loose { Text("Some free lines are intentional.").foregroundStyle(.secondary) }
            }
            Divider()
            HStack {
                if rows.count > 1 {
                    Button("Previous") { index -= 1 }.keyboardShortcut(.leftArrow, modifiers: []).disabled(index == 0)
                    Button("Next") { index += 1 }.keyboardShortcut(.rightArrow, modifiers: []).disabled(index + 1 == rows.count)
                }
                Spacer()
                Button("Done", action: close).keyboardShortcut(.cancelAction)
            }
        }.padding(20).frame(width: 500).textSelection(.enabled)
    }

    func value(_ text: String, caption: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(caption).font(.callout).foregroundStyle(.secondary)
            Text(text).font(.headline).lineLimit(3).help(text)
        }.frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
            .padding(12).background(.quaternary, in: RoundedRectangle(cornerRadius: 9))
    }
}
