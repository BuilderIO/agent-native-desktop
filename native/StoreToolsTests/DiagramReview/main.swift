import Foundation

let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .appendingPathComponent("../../../agent-native/upstream/mods/drawio")
func load(_ name: String) throws -> Diagram {
    try Diagram(Data(contentsOf: fixtures.appendingPathComponent(name + ".drawio")))
}

let original = try load("Northstar")
let imported = try load("Visio-import")
let revised = try load("Northstar-v2")
for diagram in [original, imported] {
    precondition(diagram.pages.map(\.name) == ["Order flow", "Returns"])
    let findings = try diagram.looseEnds()
    precondition(findings.count == 1 && findings[0].page == "Order flow")
    precondition(findings[0].before == "Ship order" && findings[0].after == "Notify customer")
    precondition(findings[0].beforeCaption == "From" && findings[0].afterCaption == "Near")
    precondition(findings[0].detail.contains("7 units"))
    let steps = diagram.pages[0].cells.values.filter { ["Pack items", "Ship order"].contains($0.name) }
    precondition(steps.count == 2 && steps[0].parent == steps[1].parent && steps[0].parent != "1")
}
let xml = try String(contentsOf: fixtures.appendingPathComponent("Northstar.drawio"), encoding: .utf8)
let reversed = xml.replacingOccurrences(of: #"source="send""#, with: #"target="send""#,
    range: xml.range(of: #"source="send""#))
    .replacingOccurrences(of: "targetPoint", with: "sourcePoint")
let start = try Diagram(Data(reversed.utf8)).looseEnds()
precondition(start.count == 1 && start[0].before == "Notify customer" && start[0].after == "Ship order")
precondition(start[0].beforeCaption == "Near" && start[0].afterCaption == "To")
let fixed = try revised.looseEnds()
precondition(fixed.isEmpty)
precondition(original.changes(to: original).isEmpty)
let diff = original.changes(to: revised)
precondition(diff.map(\.title) == ["Connection changed", "Label changed"])
precondition(diff[0].beforeCaption == "Earlier" && diff[0].afterCaption == "Newer")
precondition(diff[0].after == "Ship order → Notify customer")
precondition(diff[1].before == "Backorder" && diff[1].after == "Wait for stock")
for invalid in ["<other/>", "<!DOCTYPE mxfile><mxfile/>", "<mxfile><diagram>junk</diagram></mxfile>"] {
    precondition((try? Diagram(Data(invalid.utf8))) == nil)
}

func ends(_ cells: String) throws -> [Diagram.Finding] {
    try Diagram(Data("<mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/>\(cells)</root></mxGraphModel>".utf8))
        .looseEnds()
}
func box(_ id: String, _ name: String, _ x: Int, _ y: Int, parent: String = "1", width: Int = 100, height: Int = 40) -> String {
    "<mxCell id=\"\(id)\" value=\"\(name)\" vertex=\"1\" parent=\"\(parent)\"><mxGeometry x=\"\(x)\" y=\"\(y)\" width=\"\(width)\" height=\"\(height)\" as=\"geometry\"/></mxCell>"
}
func line(_ attributes: String, _ points: [(String, Double, Double)] = [], parent: String = "1") -> String {
    let geometry = points.map { "<mxPoint x=\"\($0.1)\" y=\"\($0.2)\" as=\"\($0.0)\"/>" }.joined()
    return "<mxCell id=\"e\" edge=\"1\" parent=\"\(parent)\" \(attributes)><mxGeometry relative=\"1\" as=\"geometry\">\(geometry)</mxGeometry></mxCell>"
}
let a = box("a", "A", 0, 0), b = box("b", "B", 300, 0)

// An end far from every shape is still reported.
var found = try ends(a + b + line("source=\"a\"", [("targetPoint", 700, 500)]))
precondition(found.map(\.title) == ["End not connected"])
precondition(found[0].before == "A" && found[0].after == "Not connected")
precondition(found[0].detail.contains("(700, 500)"))
found = try ends(a + line("target=\"a\"", [("sourcePoint", 700, 500)]))
precondition(found.map(\.title) == ["Start not connected"])
precondition(found[0].before == "Not connected" && found[0].after == "A")
// Both ends free.
found = try ends(line("", [("sourcePoint", 500, 500), ("targetPoint", 700, 500)]))
precondition(found.map(\.title) == ["Start not connected", "End not connected"])
precondition(found.allSatisfy { $0.before == "Not connected" && $0.after == "Not connected" })
// Attached at both ends.
found = try ends(a + b + line("source=\"a\" target=\"b\""))
precondition(found.isEmpty)
// Imported zero-size stubs, far from everything.
let s = box("s", "", 500, 500, width: 0, height: 0), t = box("t", "", 700, 500, width: 0, height: 0)
found = try ends(s + t + line("source=\"s\" target=\"t\""))
precondition(found.map(\.title) == ["Start not connected", "End not connected"])
precondition(found.allSatisfy { $0.before == "Not connected" && $0.after == "Not connected" })
// Shapes inside a group keep their near-shape hint.
let container = box("g", "", 200, 200, width: 300, height: 100)
    .replacingOccurrences(of: "vertex=\"1\"", with: "vertex=\"1\" style=\"group\" connectable=\"0\"")
let group = container + box("c", "C", 100, 0, parent: "g")
found = try ends(a + group + line("source=\"a\"", [("targetPoint", 290, 220)]))
precondition(found.map(\.title) == ["End near C"] && found[0].detail.contains("10 units"))
// The 12-unit hint boundary.
found = try ends(a + b + line("source=\"a\"", [("targetPoint", 288, 20)]))
precondition(found.map(\.title) == ["End near B"])
found = try ends(a + b + line("source=\"a\"", [("targetPoint", 287.5, 20)]))
precondition(found.map(\.title) == ["End not connected"])
// Reading never changes the diagram.
let before = original.pages.map { $0.cells.values.map { "\($0)" }.sorted() }
_ = try original.looseEnds()
precondition(original.pages.map { $0.cells.values.map { "\($0)" }.sorted() } == before)

func hide(_ cell: String) -> String { cell.replacingOccurrences(of: " parent=", with: " visible=\"0\" parent=") }
let free = [("sourcePoint", 500.0, 500.0), ("targetPoint", 700.0, 500.0)]
// Hidden layers, hidden groups and hidden shapes.
let layer = "<mxCell id=\"layer\" parent=\"0\" visible=\"0\"/>"
found = try ends(layer + line("", free, parent: "layer"))
precondition(found.isEmpty)
found = try ends(hide(container) + line("", free, parent: "g"))
precondition(found.isEmpty)
found = try ends(hide(line("", free)))
precondition(found.isEmpty)
found = try ends(a + hide(b) + line("source=\"a\"", [("targetPoint", 295, 20)]))
precondition(found.map(\.title) == ["End not connected"])
// Group containers are not shapes.
found = try ends(a + group + line("source=\"a\"", [("targetPoint", 210, 280)]))
precondition(found.map(\.title) == ["End not connected"])
// No point, an empty id and a deleted id are all free ends.
for attributes in ["source=\"a\"", "source=\"a\" target=\"\"", "source=\"a\" target=\"gone\""] {
    found = try ends(a + line(attributes))
    precondition(found.map(\.title) == ["End not connected"] && found[0].detail == "Line #e")
}
// Long lists are capped, near ends first, and large pages are not refused.
func report(_ cells: String) throws -> (findings: [Diagram.Finding], omitted: Int) {
    try Diagram(Data("<mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/>\(cells)</root></mxGraphModel>".utf8))
        .looseEndReport()
}
let boxes = (0..<2000).map { box("n\($0)", "N\($0)", ($0 % 50) * 300, ($0 / 50) * 200) }.joined()
let lines = (0..<1300).map { line("", [("sourcePoint", -5000, -5000), ("targetPoint", -6000, -6000)])
    .replacingOccurrences(of: "id=\"e\"", with: "id=\"l\($0)\"") }.joined()
let close = line("", [("sourcePoint", -9000, -9000), ("targetPoint", -5, 20)])
    .replacingOccurrences(of: "id=\"e\"", with: "id=\"z\"")
let many = try report(boxes + lines + close)
precondition(many.findings.count == 500 && many.omitted == 2102)
precondition(many.findings[0].title == "End near N0" && many.findings[0].before == "Not connected")
// Long names are shortened and the position comes first.
let long = String(repeating: "x", count: 5000)
found = try ends(box("a", long, 0, 0) + line("source=\"a\" value=\"\(long)\"", [("targetPoint", 700, 500)]))
precondition(found[0].before.count == 80 && found[0].detail.count < 120 && found[0].detail.hasPrefix("(700, 500)"))
// HTML labels decode their entities.
let html = box("a", "R&amp;amp;D &amp;lt;x&amp;gt; &amp;quot;q&amp;quot; &amp;#39;s", 0, 0)
    .replacingOccurrences(of: "vertex=\"1\"", with: "vertex=\"1\" style=\"rounded=0;html=1;\"")
found = try ends(html + line("source=\"a\"", [("targetPoint", 700, 500)]))
precondition(found[0].before == "R&D <x> \"q\" 's")
print("Diagram review passed")
