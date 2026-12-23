import CryptoKit
import Foundation

enum T3AppError: Error { case invalid, unavailable }

/// One immutable archive per app. Mapping the open file pins this page's bytes even
/// when a newer version is renamed over it. No guest path is ever a filesystem path.
final class T3KeptApp: Sendable {
  private struct Manifest: Decodable {
    struct File: Decodable {
      let path, mime, sha256: String
      let size: Int
    }
    let id, version: String
    enum Policy: String, Decodable { case personal, `static` }
    let policy: Policy
    let files: [File]
  }

  static let limit = 260 * 1024 * 1024 + 4
  let id: String
  let version: String
  private let bytes: Data
  private let headers: String
  private let files: [String: (Range<Int>, String, String)]

  init(url: URL, id: String, verify: Bool = false) throws {
    let bytes = try Data(contentsOf: url, options: .alwaysMapped)
    guard bytes.count >= 4, bytes.count <= Self.limit else { throw T3AppError.invalid }
    let length = bytes.prefix(4).reduce(0) { $0 * 256 + Int($1) }
    var offset = length + 4
    guard length <= 4 * 1024 * 1024, offset <= bytes.count else { throw T3AppError.invalid }
    let manifest = try JSONDecoder().decode(Manifest.self, from: bytes[4..<offset])
    guard manifest.id == id, !manifest.version.isEmpty, manifest.files.count <= 10000 else {
      throw T3AppError.invalid
    }
    var index: [String: (Range<Int>, String, String)] = [:]
    for file in manifest.files {
      guard Self.publicPath(file.path), index[file.path] == nil,
        Self.printable(file.mime), (0...64 * 1024 * 1024).contains(file.size),
        offset + file.size <= bytes.count
      else { throw T3AppError.invalid }
      let range = offset..<(offset + file.size)
      if verify && Self.digest(bytes[range]) != file.sha256 { throw T3AppError.invalid }
      index[file.path] = (range, file.mime, file.sha256)
      offset = range.upperBound
    }
    guard offset == bytes.count, offset - length - 4 <= 256 * 1024 * 1024,
      let page = index["index.html"], !page.0.isEmpty
    else { throw T3AppError.invalid }
    self.bytes = bytes
    // Only these two local policies are supported. Never install arbitrary response headers.
    let csp: String
    switch manifest.policy {
    case .static:
      csp =
        "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://t3lo.test:8123; frame-src 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
    case .personal:
      csp =
        "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; img-src 'self' blob: data:; worker-src 'self' blob:; media-src 'self' blob: data:; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-scripts allow-same-origin allow-forms allow-modals"
    }
    self.headers = [
      "Content-Security-Policy: " + csp, "Cache-Control: no-store",
      "X-Content-Type-Options: nosniff", "Referrer-Policy: no-referrer",
      "Permissions-Policy: camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()",
      "",
    ].joined(separator: "\r\n")
    self.id = manifest.id
    self.version = manifest.version
    self.files = index
  }

  static func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  private static func printable(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= 4096 && value.utf8.allSatisfy { (32...126).contains($0) }
  }

  private static func publicPath(_ path: String) -> Bool {
    path.utf8.count <= 1024 && !path.hasSuffix(".map") && !path.contains("\\")
      && !path.utf8.contains(where: { $0 < 32 || $0 == 127 })
      && path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy {
        !$0.isEmpty && !$0.hasPrefix(".")
      }
  }

  /// A single, bounded request. In particular, a miss or an upgrade has no path to the tunnel.
  func response(_ request: String, hasBody: Bool = false) -> Data {
    func reject(_ status: String) -> Data {
      Data("HTTP/1.1 \(status)\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".utf8)
    }
    let bad = reject("400 Bad Request")
    let lines = request.components(separatedBy: "\r\n")
    guard request.hasSuffix("\r\n\r\n"), lines.count >= 4 else { return bad }
    let start = lines[0].split(separator: " ")
    guard start.count == 3, start[2] == "HTTP/1.1", start[1].hasPrefix("/"),
      let raw = start[1].split(separator: "?", maxSplits: 1).first?.dropFirst()
        .removingPercentEncoding
    else { return bad }
    guard start[0] == "GET" || start[0] == "HEAD" else { return reject("405 Method Not Allowed") }
    guard !hasBody else { return bad }
    var host = false
    var html = false
    for line in lines.dropFirst().dropLast(2) {
      guard let colon = line.firstIndex(of: ":") else { return bad }
      let name = line[..<colon].lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      switch name {
      case "host":
        guard !host, value == "t3lo.test:8123" else { return bad }
        host = true
      case "upgrade", "transfer-encoding": return bad
      case "content-length" where value != "0": return bad
      case "origin" where value != "http://t3lo.test:8123": return bad
      case "accept": html = value.contains("text/html")
      default: break
      }
    }
    guard host else { return bad }
    let path = raw.isEmpty ? "index.html" : raw
    guard Self.publicPath(html && path.hasSuffix("/") ? String(path.dropLast()) : path),
      let (range, mime, digest) = files[path] ?? (html ? files["index.html"] : nil),
      Self.digest(bytes[range]) == digest
    else { return reject("404 Not Found") }
    var reply = Data(
      "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: \(mime)\r\nContent-Length: \(range.count)\r\n\(headers)\r\n"
        .utf8)
    if start[0] == "GET" { reply.append(bytes[range]) }
    return reply
  }
}
