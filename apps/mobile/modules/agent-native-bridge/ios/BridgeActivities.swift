import ActivityKit
import Foundation
import UIKit

@MainActor
enum BridgeActivities {
  static func available() -> Bool {
    Bundle.main.object(forInfoDictionaryKey: "AgentNativeLiveActivities") as? Bool == true
  }

  static func supported() -> Bool {
    available() && ActivityAuthorizationInfo().areActivitiesEnabled
  }

  static func state(_ json: String, owner: String) throws -> BridgeActivityAttributes.ContentState {
    guard json.utf8.count <= 3000 else { throw BridgeFailure("INVALID_REQUEST") }
    let state = try JSONDecoder().decode(BridgeActivityAttributes.ContentState.self, from: Data(json.utf8))
    guard state.title.count <= 256, state.subtitle.count <= 256, state.actions.count <= 3,
      state.actions.allSatisfy({ BridgeRecorder.validEndpoint($0.url, owner: owner) }),
      state.progress.map({ $0.isFinite && (0...1).contains($0) }) ?? true else {
      throw BridgeFailure("INVALID_REQUEST")
    }
    return state
  }

  static func start(owner: String, returnPath: String, json: String) throws -> String {
    guard available() else { throw BridgeFailure("UNSUPPORTED") }
    guard supported() else { throw BridgeFailure("PERMISSION_DENIED") }
    guard UIApplication.shared.applicationState == .active else { throw BridgeFailure("NOT_FOREGROUND") }
    guard Activity<BridgeActivityAttributes>.activities.filter({ $0.attributes.owner == owner }).isEmpty else {
      throw BridgeFailure("BUSY")
    }
    let state = try state(json, owner: owner)
    let activity = try Activity.request(attributes: BridgeActivityAttributes(returnPath: returnPath, owner: owner),
      content: ActivityContent(state: state, staleDate: Date().addingTimeInterval(3600)), pushType: nil)
    return activity.id
  }

  static func update(owner: String, id: String, json: String) async throws {
    guard let activity = Activity<BridgeActivityAttributes>.activities.first(where: { $0.id == id && $0.attributes.owner == owner }) else {
      throw BridgeFailure("NOT_FOUND")
    }
    await activity.update(ActivityContent(state: try state(json, owner: owner), staleDate: Date().addingTimeInterval(3600)))
  }

  static func end(owner: String, id: String?) async {
    for activity in Activity<BridgeActivityAttributes>.activities where activity.attributes.owner == owner && (id == nil || activity.id == id) {
      await activity.end(nil, dismissalPolicy: .immediate)
    }
  }
}
