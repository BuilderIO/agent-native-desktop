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
print("Diagram review passed")
