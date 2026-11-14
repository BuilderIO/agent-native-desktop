import ExpoModulesCore
import Foundation
import UIKit

final class BridgeUploader: NSObject, URLSessionTaskDelegate, URLSessionDelegate {
  static let shared = BridgeUploader()
  static var identifier: String { (Bundle.main.bundleIdentifier ?? "shell") + ".native-bridge-upload" }
  var completionHandler: (() -> Void)?
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false
    config.httpMaximumConnectionsPerHost = 2
    return URLSession(configuration: config, delegate: self, delegateQueue: nil)
  }()

  func reconnect() { _ = session }

  func enqueue(file: URL, recordingId: String, chunkId: String, index: Int, endpoint: String, token: String) {
    guard let url = URL(string: endpoint) else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "PUT"
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    request.setValue("audio/x-caf", forHTTPHeaderField: "Content-Type")
    request.setValue(recordingId, forHTTPHeaderField: "X-Recording-Id")
    request.setValue(chunkId, forHTTPHeaderField: "X-Chunk-Id")
    request.setValue(String(index), forHTTPHeaderField: "X-Chunk-Index")
    let task = session.uploadTask(with: request, fromFile: file)
    task.taskDescription = recordingId + "/" + chunkId
    task.resume()
  }

  func cancel(recordingId: String) {
    session.getAllTasks { tasks in
      for task in tasks where task.taskDescription?.hasPrefix(recordingId + "/") == true { task.cancel() }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard error == nil, let status = (task.response as? HTTPURLResponse)?.statusCode, (200...299).contains(status),
      let parts = task.taskDescription?.split(separator: "/"), parts.count == 2,
      UUID(uuidString: String(parts[0])) != nil, UUID(uuidString: String(parts[1])) != nil else { return }
    let file = BridgeRecorder.root.appendingPathComponent(String(parts[0])).appendingPathComponent(String(parts[1]) + ".caf")
    guard FileManager.default.fileExists(atPath: file.path) else { return }
    try? Data().write(to: file.appendingPathExtension("uploaded"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    DispatchQueue.main.async { [weak self] in
      self?.completionHandler?()
      self?.completionHandler = nil
    }
  }
}

public final class BridgeUploadSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
    completionHandler: @escaping () -> Void) {
    guard identifier == BridgeUploader.identifier else { completionHandler(); return }
    BridgeUploader.shared.completionHandler = completionHandler
    BridgeUploader.shared.reconnect()
  }
}
