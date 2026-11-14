import AVFoundation
import ExpoModulesCore
import UIKit

struct BridgeFailure: LocalizedError {
  let code: String
  init(_ code: String) { self.code = code }
  var errorDescription: String? { code }
}

public final class AgentNativeBridgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AgentNativeBridge")
    Events("onAudioStatus")
    OnCreate {
      BridgeRecorder.shared.onStatus = { [weak self] owner, status in
        DispatchQueue.main.async { [weak self] in
          guard UIApplication.shared.applicationState == .active else { return }
          self?.sendEvent("onAudioStatus", ["owner": owner, "status": status])
        }
      }
    }
    OnDestroy { BridgeRecorder.shared.onStatus = nil }
    AsyncFunction("capabilities") { () async -> [String: Bool] in
      await MainActor.run {
        ["audio": true, "liveActivity": BridgeActivities.available(),
          "liveActivityAllowed": BridgeActivities.supported(),
          "microphoneDenied": AVAudioApplication.shared.recordPermission == .denied]
      }
    }
    AsyncFunction("requestMicrophone") { () async -> Bool in
      await AVAudioApplication.requestRecordPermission()
    }
    AsyncFunction("audioStart") { (owner: String, json: String) async throws -> [String: Any] in
      let allowed = await MainActor.run {
        (UIApplication.shared.applicationState == .active, AVAudioApplication.shared.recordPermission == .granted)
      }
      guard allowed.0 else { throw BridgeFailure("NOT_FOREGROUND") }
      guard allowed.1 else { throw BridgeFailure("PERMISSION_DENIED") }
      return try BridgeRecorder.shared.start(owner: owner, json: json)
    }
    AsyncFunction("audioCommand") { (owner: String, command: String, id: String) async throws -> [String: Any] in
      if command == "resume" {
        let foreground = await MainActor.run { UIApplication.shared.applicationState == .active }
        guard foreground else { throw BridgeFailure("NOT_FOREGROUND") }
      }
      return try BridgeRecorder.shared.command(owner: owner, command: command, id: id)
    }
    AsyncFunction("audioStatus") { (owner: String) throws -> [String: Any] in
      try BridgeRecorder.shared.status(owner: owner)
    }
    AsyncFunction("liveStart") { (owner: String, returnPath: String, json: String) async throws -> String in
      try await MainActor.run { try BridgeActivities.start(owner: owner, returnPath: returnPath, json: json) }
    }
    AsyncFunction("liveUpdate") { (owner: String, id: String, json: String) async throws in
      try await BridgeActivities.update(owner: owner, id: id, json: json)
    }
    AsyncFunction("liveEnd") { (owner: String, id: String?) async in
      await BridgeActivities.end(owner: owner, id: id)
    }
  }
}
