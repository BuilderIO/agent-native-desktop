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
        self?.sendEvent("onAudioStatus", ["owner": owner, "status": status])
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
    AsyncFunction("audioStart") { (owner: String, json: String) throws -> [String: Any] in
      guard UIApplication.shared.applicationState == .active else { throw BridgeFailure("NOT_FOREGROUND") }
      guard AVAudioApplication.shared.recordPermission == .granted else { throw BridgeFailure("PERMISSION_DENIED") }
      return try BridgeRecorder.shared.start(owner: owner, json: json)
    }.runOnQueue(.main)
    AsyncFunction("audioCommand") { (owner: String, command: String, id: String) throws -> [String: Any] in
      if command == "resume" && UIApplication.shared.applicationState != .active { throw BridgeFailure("NOT_FOREGROUND") }
      return try BridgeRecorder.shared.command(owner: owner, command: command, id: id)
    }.runOnQueue(.main)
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
