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
        let source, target: String?
        let start, end: CGPoint?
        var name: String { label.isEmpty ? "#\(id)" : label }
    }

    struct Page {
        let id, name: String
        var cells: [String: Cell] = [:]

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
                      cell.attr("vertex") == "1" || cell.attr("edge") == "1",
                      let id = item.attr("id") ?? cell.attr("id") else { continue }
                guard page.cells[id] == nil else { throw Failure.invalid }
                let geometry = cell.elements(forName: "mxGeometry").first
                func endpoint(_ key: String) -> CGPoint? {
                    geometry?.elements(forName: "mxPoint").first { $0.attr("as") == key }?.point
                }
                let rawLabel = item.attr("label") ?? cell.attr("value") ?? ""
                guard rawLabel.utf8.count <= 65536, page.cells.count < 50000 else { throw Failure.tooLarge }
                let label = rawLabel
                    .replacingOccurrences(of: "<[^>]*>", with: " ", options: .regularExpression)
                    .replacingOccurrences(of: "&nbsp;", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                page.cells[id] = Cell(id: id, label: label, parent: cell.attr("parent") ?? "",
                    edge: cell.attr("edge") == "1",
                    bounds: CGRect(origin: geometry?.point ?? .zero,
                                   size: CGSize(width: geometry?.number("width") ?? 0, height: geometry?.number("height") ?? 0)),
                    source: cell.attr("source"), target: cell.attr("target"),
                    start: endpoint("sourcePoint"), end: endpoint("targetPoint"))
            }
            pages.append(page)
        }
    }

    func looseEnds() throws -> [Finding] {
        var results: [Finding] = []
        var budget = 5_000_000
        for page in pages {
            let shapes = page.cells.values.compactMap { cell -> (Cell, CGRect)? in
                guard !cell.edge, !cell.bounds.isEmpty, let origin = page.origin(cell.id) else { return nil }
                return (cell, CGRect(origin: origin, size: cell.bounds.size))
            }.sorted { $0.0.id < $1.0.id }
            // Visio import represents a floating endpoint as an empty, zero-size vertex.
            func isStub(_ cell: Cell) -> Bool { !cell.edge && cell.label.isEmpty && cell.bounds.size == .zero }
            for line in page.cells.values.filter(\.edge).sorted(by: { $0.id < $1.id }) {
                guard let offset = page.origin(line.parent) else { continue }
                for (side, terminal, point, other) in [("Start", line.source, line.start, line.target),
                                                       ("End", line.target, line.end, line.source)] {
                    let tip: CGPoint
                    if let terminal {
                        guard let stub = page.cells[terminal], isStub(stub),
                              let origin = page.origin(terminal) else { continue }
                        tip = origin
                    } else if let point {
                        tip = CGPoint(x: point.x + offset.x, y: point.y + offset.y)
                    } else { continue }
                    budget -= shapes.count
                    guard budget >= 0 else { throw Failure.tooLarge }
                    var best: (Cell, CGFloat)?
                    for (shape, box) in shapes where shape.id != other && shape.id != line.parent {
                        let dx = max(box.minX - tip.x, tip.x - box.maxX)
                        let dy = max(box.minY - tip.y, tip.y - box.maxY)
                        let distance = box.contains(tip) ? -max(dx, dy) : hypot(max(0, dx), max(0, dy))
                        if distance <= 12 && distance < (best?.1 ?? .infinity) { best = (shape, distance) }
                    }
                    let attached = other.flatMap { page.cells[$0] }.flatMap { isStub($0) ? nil : $0.name }
                    let position = "(\(Int(tip.x)), \(Int(tip.y)))"
                    if let (shape, gap) = best {
                        let from = attached ?? line.name
                        results.append(Finding(page: page.name, title: "\(side) near \(shape.name)",
                            before: side == "End" ? from : shape.name, after: side == "End" ? shape.name : from,
                            detail: "Line #\(line.id)   ·   \(Int(gap.rounded())) units from boundary   ·   \(position)",
                            beforeCaption: side == "End" ? "From" : "Near",
                            afterCaption: side == "End" ? "Near" : "To"))
                    } else {
                        let connected = attached ?? "Not connected"
                        results.append(Finding(page: page.name, title: "\(side) not connected",
                            before: side == "End" ? connected : "Not connected",
                            after: side == "End" ? "Not connected" : connected,
                            detail: "Line \(line.label.isEmpty ? "#\(line.id)" : line.label)   ·   \(position)",
                            beforeCaption: "From", afterCaption: "To"))
                    }
                }
            }
        }
        return results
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
            let rows = try second.map { diagram.changes(to: try read($0)) } ?? diagram.looseEnds()
            let names = [first, second].compactMap { $0?.lastPathComponent }.joined(separator: " → ")
            let panel = NSWindow(contentRect: .zero, styleMask: [.titled, .closable], backing: .buffered, defer: false)
            panel.title = mode.title
            panel.isReleasedWhenClosed = false
            panel.contentView = NSHostingView(rootView: DiagramResults(mode: mode, files: names, rows: rows) { [weak panel] in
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
                    Text("\(index + 1) of \(rows.count)").monospacedDigit().foregroundStyle(.secondary)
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
