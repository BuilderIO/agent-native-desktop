import Foundation

// From this module: swiftc ios/T3KeptApp.swift tests/ios/main.swift -o /tmp/kept && /tmp/kept
let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: dir) }
let current = dir.appendingPathComponent("current")
let stage = dir.appendingPathComponent("stage")

func archive(_ version: String, name: String = "lazy file.js", mime: String = "text/javascript")
  throws -> Data
{
  var body = Data()
  let files = [("index.html", "text/html", "home"), (name, mime, version)].map {
    path, type, value -> [String: Any] in
    let bytes = Data(value.utf8)
    body.append(bytes)
    return ["path": path, "size": bytes.count, "mime": type, "sha256": T3KeptApp.digest(bytes)]
  }
  let manifest = try JSONSerialization.data(withJSONObject: [
    "id": "site", "version": version, "files": files,
    "policy": "personal",
    "headers": [
      "Content-Security-Policy": "default-src 'self'", "Permissions-Policy": "camera=()",
      "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    ],
  ])
  var length = UInt32(manifest.count).bigEndian
  return withUnsafeBytes(of: &length) { Data($0) } + manifest + body
}

func promote(_ data: Data) throws -> T3KeptApp {
  try data.write(to: stage, options: .atomic)
  let candidate = try T3KeptApp(url: stage, id: "site", verify: true)
  precondition(rename(stage.path, current.path) == 0)
  return candidate
}

func request(
  _ app: T3KeptApp, _ path: String, method: String = "GET", host: String = "t3lo.test:8123",
  extra: String = ""
) -> String {
  String(
    decoding: app.response("\(method) /\(path) HTTP/1.1\r\nHost: \(host)\r\n\(extra)\r\n"),
    as: UTF8.self)
}

let first = try promote(archive("one"))
let second = try archive("two")
var corrupt = second
corrupt[corrupt.count - 1] ^= 1
let bad = try [
  second.dropLast(), second + Data([0]), corrupt,
  archive("two", mime: "text/plain\r\nSet-Cookie: x"),
]
for data in bad
  + (try ["index.html", "a//b", "a\\b", "../x", "x/.env", "a.map"].map {
    try archive("two", name: $0)
  })
{
  precondition((try? promote(data)) == nil)
  let old = try T3KeptApp(url: current, id: "site")
  precondition(old.version == "one")
}
let latest = try promote(second)
precondition(request(first, "lazy%20file.js?x=1").hasSuffix("\r\n\r\none"))
precondition(request(latest, "lazy%20file.js").hasSuffix("\r\n\r\ntwo"))
precondition(request(latest, "missing").hasPrefix("HTTP/1.1 404"))
precondition(request(latest, "route", extra: "Accept: text/html\r\n").hasSuffix("home"))
precondition(request(latest, "route/", extra: "Accept: text/html\r\n").hasSuffix("home"))
precondition(request(latest, "route/").hasPrefix("HTTP/1.1 404"))
precondition(
  request(latest, "%2e%2e/secret", extra: "Accept: text/html\r\n").hasPrefix("HTTP/1.1 404"))
precondition(request(latest, "", host: "localhost:8123").hasPrefix("HTTP/1.1 400"))
precondition(request(latest, "", method: "POST").hasPrefix("HTTP/1.1 405"))
precondition(request(latest, "", extra: "Upgrade: websocket\r\n").hasPrefix("HTTP/1.1 400"))
precondition(request(latest, "", extra: "Content-Length: 2\r\n").hasPrefix("HTTP/1.1 400"))
let trailing = latest.response("GET / HTTP/1.1\r\nHost: t3lo.test:8123\r\n\r\n", hasBody: true)
precondition(String(decoding: trailing, as: UTF8.self).hasPrefix("HTTP/1.1 400"))
let head = request(latest, "", method: "HEAD")
precondition(head.contains("Content-Length: 4\r\n") && head.hasSuffix("\r\n\r\n"))
precondition(head.contains("Content-Security-Policy: default-src 'self'"))
precondition(head.contains("sandbox allow-scripts allow-same-origin allow-forms allow-modals"))
precondition(head.contains("microphone=()"))
precondition((try? T3KeptApp(url: current, id: "another")) == nil)
print("Kept app checks passed")
