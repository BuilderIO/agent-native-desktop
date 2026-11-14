import ActivityKit
import SwiftUI
import WidgetKit

struct BridgeLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BridgeActivityAttributes.self) { context in
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Image(systemName: "waveform")
          Text(context.state.title).font(.headline).lineLimit(1)
          Spacer()
          if let start = context.state.startedAt {
            Text(Date(timeIntervalSince1970: start / 1000), style: .timer).monospacedDigit()
          }
        }
        Text(context.state.subtitle).font(.subheadline).lineLimit(2)
        if let progress = context.state.progress { ProgressView(value: progress) }
        HStack {
          ForEach(context.state.actions, id: \.url) { action in
            if let url = URL(string: action.url) {
              Link(action.title, destination: bridgeLink(url, returnPath: context.attributes.returnPath)).font(.caption.bold())
            }
          }
        }
      }
      .padding()
      .activityBackgroundTint(.black.opacity(0.85))
      .activitySystemActionForegroundColor(.white)
      .foregroundStyle(.white)
      .widgetURL(bridgeLink(URL(string: context.attributes.owner)!, returnPath: context.attributes.returnPath))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { Image(systemName: "waveform").foregroundStyle(.orange) }
        DynamicIslandExpandedRegion(.trailing) {
          if let start = context.state.startedAt {
            Text(Date(timeIntervalSince1970: start / 1000), style: .timer).monospacedDigit()
          }
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(alignment: .leading, spacing: 4) {
            Text(context.state.title).font(.headline).lineLimit(1)
            Text(context.state.subtitle).font(.caption).lineLimit(2)
            if let progress = context.state.progress { ProgressView(value: progress) }
            HStack {
              ForEach(context.state.actions, id: \.url) { action in
                if let url = URL(string: action.url) { Link(action.title, destination: bridgeLink(url, returnPath: context.attributes.returnPath)) }
              }
            }
          }
        }
      } compactLeading: {
        Image(systemName: "waveform").foregroundStyle(.orange)
      } compactTrailing: {
        if let start = context.state.startedAt {
          Text(Date(timeIntervalSince1970: start / 1000), style: .timer).monospacedDigit().frame(maxWidth: 56)
        } else { Image(systemName: "circle.fill").foregroundStyle(.orange) }
      } minimal: {
        Image(systemName: "waveform").foregroundStyle(.orange)
      }
      .widgetURL(bridgeLink(URL(string: context.attributes.owner)!, returnPath: context.attributes.returnPath))
    }
  }

  private func bridgeLink(_ url: URL, returnPath: String) -> URL {
    let scheme = Bundle.main.object(forInfoDictionaryKey: "AgentNativeURLScheme") as? String ?? "t3code"
    var link = URLComponents()
    link.scheme = scheme
    let parts = returnPath.split(separator: "/")
    link.host = parts.first.map(String.init) ?? ""
    link.path = "/" + parts.dropFirst().joined(separator: "/")
    link.queryItems = [URLQueryItem(name: "nativeApp", value: url.absoluteString)]
    return link.url!
  }
}
