import Foundation
// Synthetic input boundary for isolated packaging tests; it never controls another app.
let output = CommandLine.arguments[0] + ".insertion.json"
while let line = readLine() {
    guard let data = line.data(using: .utf8),
          let request = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = request["uuid"] as? String,
          let command = request["command"] as? String else { continue }
    var result: Any = true
    if command == "captureTarget" { result = "qa-test-target" }
    if command == "cancelPaste" { result = false }
    if command == "paste" {
        let receipt = ["text": request["text"] as? String ?? "", "target": request["target"] as? String ?? ""]
        if let data = try? JSONSerialization.data(withJSONObject: receipt) {
            try? data.write(to: URL(fileURLWithPath: output), options: .atomic)
        }
    }
    if let data = try? JSONSerialization.data(withJSONObject: ["uuid": id, "result": result]), let value = String(data: data, encoding: .utf8) {
        print(value)
        fflush(stdout)
    }
}
