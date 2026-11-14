import ActivityKit
import Foundation

struct BridgeActivityAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    struct Action: Codable, Hashable {
      var title: String
      var url: String
    }
    var title: String
    var subtitle: String
    var startedAt: Double?
    var progress: Double?
    var actions: [Action]
  }
  var returnPath: String
  var owner: String
}
