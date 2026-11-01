import AppKit
import ApplicationServices
import Foundation

func emit(_ id: Int, _ result: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: ["id": id, "result": result], options: [.sortedKeys]) else { exit(1) }
    FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10]))
}
func error(_ reason: String) -> [String: Any] { ["isError": true, "content": [["type": "text", "text": reason]]] }
// Secure fields use kAXSecureTextFieldSubrole; keep role compatibility for unusual providers.
func isSecureAXField(_ role:String?,_ subrole:String?)->Bool {
    return role == kAXSecureTextFieldSubrole || subrole == kAXSecureTextFieldSubrole
}
#if AX_SECURITY_SELF_TEST
let checks:[(String?,String?,Bool)] = [
    ("AXTextField","AXSecureTextField",true),
    ("AXSecureTextField",nil,true),
    ("AXTextField","AXSearchField",false),
    ("AXGroup","AXSecureTextField",true)
]
for (role,subrole,expected) in checks {
    if isSecureAXField(role,subrole) != expected { exit(1) }
}
print("secure field policy passed")
#else
let argv = CommandLine.arguments
guard argv.count == 4, let pid = Int32(argv[1]), pid > 1, !argv[2].isEmpty,
      argv[3].hasPrefix("/"), let initial = NSRunningApplication(processIdentifier: pid),
      initial.bundleIdentifier == argv[2], initial.bundleURL?.standardizedFileURL.path == URL(fileURLWithPath: argv[3]).standardizedFileURL.path,
      let launched = initial.launchDate, !initial.isTerminated else { exit(2) }
func validTarget() -> Bool {
    guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
    return !app.isTerminated && app.bundleIdentifier == argv[2] && app.bundleURL?.standardizedFileURL.path == URL(fileURLWithPath: argv[3]).standardizedFileURL.path && app.launchDate == launched
}
func attr(_ element: AXUIElement, _ name: CFString) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name, &value) == .success ? value : nil
}
func text(_ element: AXUIElement, _ name: CFString) -> String? { attr(element, name) as? String }
func children(_ element: AXUIElement) -> [AXUIElement] { (attr(element, kAXChildrenAttribute as CFString) as? [AXUIElement]) ?? [] }
let application = AXUIElementCreateApplication(pid)
func secure(_ element: AXUIElement) -> Bool {
    var current: AXUIElement? = element
    for _ in 0..<33 {
        guard let node = current else { return true }
        if isSecureAXField(text(node,kAXRoleAttribute as CFString),text(node,kAXSubroleAttribute as CFString)) { return true }
        if CFEqual(node, application) { return false }
        guard let parent = attr(node, kAXParentAttribute as CFString), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return true }
        current = (parent as! AXUIElement)
    }
    return true
}
var refs: [Int: AXUIElement] = [:]
while let line = readLine() {
    if line.utf8.count > 16384 { break }
    guard let data = line.data(using: .utf8), let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let id = request["id"] as? Int, let name = request["name"] as? String, let args = request["args"] as? [String: Any] else { break }
    guard validTarget() else { refs.removeAll(); emit(id, error("target-changed")); break }
    guard AXIsProcessTrusted() else { refs.removeAll(); emit(id, error("accessibility-unavailable")); continue }
    var result: [String: Any] = error("invalid-request")
    if name == "query", Set(args.keys).isSubset(of: ["text", "role"]),
       (args["text"] as? String != nil || args["role"] as? String != nil),
       args.values.allSatisfy({ ($0 as? String).map { !$0.isEmpty && $0.utf16.count <= 1024 } ?? false }) {
        refs.removeAll()
        let app = application; AXUIElementSetMessagingTimeout(app, 0.1)
        var visited = 0; var matches: [[String: Any]] = []
        func visit(_ node: AXUIElement, _ depth: Int) {
            guard visited < 5000, depth <= 32, matches.count < 100 else { return }
            visited += 1; AXUIElementSetMessagingTimeout(node, 0.1)
            guard !secure(node) else { return }
            let role = text(node, kAXRoleAttribute as CFString) ?? ""
            let label = text(node, kAXTitleAttribute as CFString) ?? text(node, kAXDescriptionAttribute as CFString)
            let roleOK = (args["role"] as? String).map { $0 == role } ?? true
            let textOK = (args["text"] as? String).map { $0 == label } ?? true
            if roleOK && textOK {
                let index = matches.count; refs[index] = node
                var item: [String: Any] = ["index": index, "role": String(role.prefix(256))]
                if let label { item["label"] = String(label.prefix(1024)) }
                matches.append(item)
            }
            for child in children(node) { visit(child, depth + 1) }
        }
        visit(app, 0)
        if let encoded = try? JSONSerialization.data(withJSONObject: ["matches": matches]), let json = String(data: encoded, encoding: .utf8) {
            result = ["content": [["type": "text", "text": json]]]
        }
    } else if (name == "click" || name == "set_value"),
              Set(args.keys) == (name == "click" ? ["element_index"] : ["element_index", "value"]),
              let indexString = args["element_index"] as? String, let index = Int(indexString), index >= 0,
              let node = refs[index] {
        refs.removeAll()
        if !secure(node) {
            let status: AXError
            if name == "click" { status = AXUIElementPerformAction(node, kAXPressAction as CFString) }
            else if let value = args["value"] as? String, value.utf16.count <= 4096 {
                status = AXUIElementSetAttributeValue(node, kAXValueAttribute as CFString, value as CFString)
            } else { status = .illegalArgument }
            result = status == .success ? ["content": [["type": "text", "text": "ok"]]] : error("action-unavailable")
        } else { result = error("secure-target") }
    } else { refs.removeAll() }
    guard validTarget() else { refs.removeAll(); emit(id, error("target-changed")); break }
    emit(id, result)
}

#endif
