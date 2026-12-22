import CryptoKit
import Foundation

/// The current archive is a single atomic rename. A partial transfer is never a candidate for opening.
actor T3AppStorage {
  static let shared = T3AppStorage()
  private static let root = URL.applicationSupportDirectory.appendingPathComponent("PhoneApps")
  private let fm = FileManager.default
  private var transfers: [URL: URLSessionWebSocketTask] = [:]
  private var reservations: [String: Int] = [:]
  private var paired = Set<String>()
  private let budget = 512 * 1024 * 1024

  private static func directory(_ mac: String) -> URL {
    root.appendingPathComponent(T3KeptApp.digest(Data(mac.utf8)), isDirectory: true)
  }

  private static func file(_ mac: String, _ id: String) -> URL {
    directory(mac).appendingPathComponent(T3KeptApp.digest(Data(id.utf8)))
  }

  static func open(_ mac: String, _ id: String) throws -> T3KeptApp {
    try T3KeptApp(url: file(mac, id), id: id)
  }

  // A damaged manifest cannot open, but it still needs a byte comparison on reconnect.
  static func exists(_ mac: String, _ id: String) -> Bool {
    FileManager.default.fileExists(atPath: file(mac, id).path)
  }

  func reconcile(_ macs: [String]) throws {
    let valid = Set(macs.map { Self.directory($0).lastPathComponent })
    paired = valid
    for (url, task) in transfers
    where !valid.contains(url.deletingLastPathComponent().lastPathComponent) {
      reservations.removeValue(forKey: url.path)
      transfers.removeValue(forKey: url)
      task.cancel()
    }
    guard fm.fileExists(atPath: Self.root.path) else { return }
    for dir in try fm.contentsOfDirectory(at: Self.root, includingPropertiesForKeys: nil)
    where !valid.contains(dir.lastPathComponent) {
      try fm.removeItem(at: dir)
    }
    // Also discard a partial download left by a terminated process.
    _ = try used()
  }

  /// A complete Mac catalog can retire files, never the website data. Retry after a
  /// transfer or a page using an obsolete copy has finished.
  func prune(mac: String, keeping ids: [String], open: [String]) throws -> Bool {
    let dir = Self.directory(mac)
    guard fm.fileExists(atPath: dir.path) else { return true }
    let keep = Set(ids.map { Self.file(mac, $0).lastPathComponent })
    let busy = Set(
      open.map { Self.file(mac, $0).lastPathComponent }
        + transfers.keys.filter { $0.deletingLastPathComponent().path == dir.path }.map(
          \.lastPathComponent))
    for url in try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
    where url.pathExtension != "part" && !keep.contains(url.lastPathComponent)
      && !busy.contains(url.lastPathComponent)
    {
      try fm.removeItem(at: url)
    }
    return busy.isSubset(of: keep)
  }

  func delete(mac: String, id: String) throws {
    let dest = Self.file(mac, id)
    transfers.removeValue(forKey: dest)?.cancel()
    reservations.removeValue(forKey: dest.path)
    for url in [dest, dest.appendingPathExtension("part")] where fm.fileExists(atPath: url.path) {
      try fm.removeItem(at: url)
    }
  }

  private func used() throws -> Int {
    var size = reservations.values.reduce(0, +)
    for dir in try fm.contentsOfDirectory(at: Self.root, includingPropertiesForKeys: nil) {
      for url in try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.fileSizeKey]) {
        if url.pathExtension == "part" {
          if transfers.isEmpty {
            try fm.removeItem(at: url)
          }
        } else {
          size += try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        }
      }
    }
    return size
  }

  func keep(mac: String, id: String, version: String, url: URL) async throws {
    let dir = Self.directory(mac)
    let dest = Self.file(mac, id)
    guard ["ws", "wss"].contains(url.scheme),
      let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      query.contains(where: { $0.name == "wsTicket" && $0.value?.isEmpty == false }),
      query.contains(where: { $0.name == "phoneApp" && $0.value?.isEmpty == false }),
      paired.contains(dir.lastPathComponent)
    else { throw T3AppError.unavailable }
    let kept = try? Data(contentsOf: dest, options: .alwaysMapped)
    let digest = kept.map { Data(SHA256.hash(data: $0)) } ?? Data(count: 32)
    try fm.createDirectory(
      at: dir, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    var root = Self.root
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    let stage = dest.appendingPathExtension("part")
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForResource = 120
    let session = URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    let socket = session.webSocketTask(with: url)
    socket.maximumMessageSize = 1024 * 1024
    transfers.updateValue(socket, forKey: dest)?.cancel()
    reservations.removeValue(forKey: dest.path)
    defer {
      session.invalidateAndCancel()
      if transfers[dest] === socket {
        reservations.removeValue(forKey: dest.path)
        transfers.removeValue(forKey: dest)
        try? fm.removeItem(at: stage)
      }
    }
    try Data().write(
      to: stage, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    let handle = try FileHandle(forWritingTo: stage)
    defer { try? handle.close() }
    socket.resume()
    try await socket.send(.data(Data([1]) + digest))
    var length = Data()
    var count = 0
    var expected = 0
    repeat {
      guard case .data(var chunk) = try await socket.receive(), transfers[dest] === socket else {
        throw T3AppError.invalid
      }
      if length.count < 4 {
        let prefix = chunk.prefix(4 - length.count)
        length.append(prefix)
        chunk.removeFirst(prefix.count)
        if length.count < 4 { continue }
        expected = length.reduce(0) { $0 * 256 + Int($1) }
        if expected == 0 && kept != nil && chunk.isEmpty { return }
        guard expected > 4, expected <= T3KeptApp.limit, try used() + expected <= budget else {
          throw T3AppError.invalid
        }
        reservations[dest.path] = expected
      }
      count += chunk.count
      guard count <= expected else { throw T3AppError.invalid }
      try handle.write(contentsOf: chunk)
    } while length.count < 4 || count < expected
    try handle.synchronize()
    let app = try T3KeptApp(url: stage, id: id, verify: true)
    guard app.version == version else { throw T3AppError.invalid }
    guard transfers[dest] === socket, rename(stage.path, dest.path) == 0
    else { throw T3AppError.unavailable }
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
