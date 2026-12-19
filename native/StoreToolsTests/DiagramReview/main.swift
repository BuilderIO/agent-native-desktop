import Foundation

let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .appendingPathComponent("../../../agent-native/mods/drawio")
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
    precondition(findings[0].detail.contains("7 units"))
    let steps = diagram.pages[0].cells.values.filter { ["Pack items", "Ship order"].contains($0.name) }
    precondition(steps.count == 2 && steps[0].parent == steps[1].parent && steps[0].parent != "1")
}
let fixed = try revised.looseEnds()
precondition(fixed.isEmpty)
precondition(original.changes(to: original).isEmpty)
let diff = original.changes(to: revised)
precondition(diff.map(\.title) == ["Connection changed", "Label changed"])
precondition(diff[0].after == "Ship order → Notify customer")
precondition(diff[1].before == "Backorder" && diff[1].after == "Wait for stock")
for invalid in ["<other/>", "<!DOCTYPE mxfile><mxfile/>", "<mxfile><diagram>junk</diagram></mxfile>"] {
    precondition((try? Diagram(Data(invalid.utf8))) == nil)
}
print("Diagram review passed")
