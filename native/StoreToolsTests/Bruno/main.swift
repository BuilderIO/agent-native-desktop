import Foundation

let check = BrunoCheck.requests
let source = #"{"collection":{"item":[{"name":"Maps","item":[{"name":"Tiles","request":{"method":"GET","url":{"query":[{"key":"layer","value":"PRIVATE"},{"key":"zoom"}]},"header":[{"value":"PRIVATE"}]},"event":[{"script":{"exec":["throw Error('PRIVATE')"]}}]}]}]}}"#
let target = #"{"items":[{"name":"Maps","items":[{"name":"Tiles","request":{"method":"GET","url":"https://example.invalid/?layer=PRIVATE","params":[{"name":"zoom","type":"query"},{"name":"layer","type":"query"},{"name":"other","type":"path"}]}}]}]}"#
let left = try check.read(Data(source.utf8), at: 0)
let right = try check.read(Data(target.utf8), at: 1)
precondition(left == right && left.count == 1)
precondition(!String(describing: check.compare(left, right)).contains("PRIVATE"))
for token in ["GET", "Maps", "zoom", "Tiles"] {
    let edited = target.replacingOccurrences(of: token, with: "POST")
    let other = try check.read(Data(edited.utf8), at: 1)
    precondition(check.compare(left, other).allSatisfy(\.changed))
}
let env = BrunoCheck.environments
let variable = #"{"name":"region","value":"PRIVATE","enabled":true,"secret":true}"#
func export(_ variables: String) -> Data {
    Data(#"{"info":{"type":"bruno-environment"},"variables":[\#(variables)]}"#.utf8)
}
let baseline = try env.read(export(variable), at: 0)
let differentValue = try env.read(export(variable.replacingOccurrences(of: "PRIVATE", with: "OTHER")), at: 1)
precondition(baseline == differentValue)
for text in ["", variable.replacingOccurrences(of: #""enabled":true"#, with: #""enabled":false"#),
             variable.replacingOccurrences(of: #""secret":true"#, with: #""secret":false"#)] {
    let rows = env.compare(baseline, try env.read(export(text), at: 1))
    precondition(rows.count == 1 && rows[0].changed && !rows[0].detail.contains("PRIVATE"))
}
for data in [export(variable + "," + variable), Data("{}".utf8), Data(target.utf8), Data(count: 8_000_001)] {
    precondition((try? env.read(data, at: 0)) == nil)
}
if CommandLine.arguments.count == 3 {
    let a = try check.read(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])), at: 0)
    let b = try check.read(Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])), at: 1)
    precondition(a == b && a.count == 5)
    print("All five imported requests have matching structure")
}
print("Bruno checks passed")
