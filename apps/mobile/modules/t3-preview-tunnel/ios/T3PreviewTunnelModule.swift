import ExpoModulesCore
import Foundation

public final class T3PreviewTunnelModule: Module {
  public func definition() -> ModuleDefinition {
    Name("T3PreviewTunnel")

    Function("resolveAccess") { (requestId: String, url: String?) in
      T3TunnelAccess.shared.resolve(requestId: requestId, url: url)
    }

    AsyncFunction("syncPhoneApps") { (macs: [String]) async throws in
      await MainActor.run { T3TunnelWebView.removeUnpaired(Set(macs)) }
      try await T3AppStorage.shared.reconcile(macs)
    }

    AsyncFunction("prunePhoneApps") { (mac: String, ids: [String]) async throws -> Bool in
      let open = await MainActor.run { T3TunnelWebView.openAppIds(mac) }
      return try await T3AppStorage.shared.prune(mac: mac, keeping: ids, open: open)
    }

    AsyncFunction("deletePhoneAppData") { (mac: String, id: String, profile: String) async throws in
      try await T3TunnelWebView.deleteData(profile)
      try await T3AppStorage.shared.delete(mac: mac, id: id)
    }

    AsyncFunction("phoneAppVersion") { (mac: String, id: String) -> String? in
      try? T3AppStorage.open(mac, id).version
    }

    AsyncFunction("hasPhoneAppFiles") { (mac: String, id: String) in
      T3AppStorage.exists(mac, id)
    }

    AsyncFunction("keepPhoneApp") {
      (mac: String, id: String, version: String, url: URL) async throws in
      try await T3AppStorage.shared.keep(mac: mac, id: id, version: version, url: url)
    }

    View(T3TunnelWebView.self) {
      Events("onAccessRequest", "onNavigationChange", "onLoadError", "onPageScroll")

      Prop("environmentId") { (view: T3TunnelWebView, environmentId: String) in
        view.setEnvironment(environmentId)
      }

      Prop("keptApp") { (view: T3TunnelWebView, values: [String: String]) in
        view.setKeptApp(values)
      }

      Prop("topInset") { (view: T3TunnelWebView, inset: Double) in
        view.setTopInset(CGFloat(inset))
      }

      Prop("url") { (view: T3TunnelWebView, url: String) in
        view.load(url)
      }

      AsyncFunction("loadUrl") { (view: T3TunnelWebView, url: String) in
        view.navigate(url)
      }.runOnQueue(.main)

      AsyncFunction("goBack") { (view: T3TunnelWebView) in
        view.goBack()
      }.runOnQueue(.main)

      AsyncFunction("goForward") { (view: T3TunnelWebView) in
        view.goForward()
      }.runOnQueue(.main)

      AsyncFunction("reload") { (view: T3TunnelWebView) in
        view.reload()
      }.runOnQueue(.main)
    }
  }
}

/// Pending asks for a tunnel URL. JavaScript owns the environment's credentials and the route in
/// use, so every connection asks it for a freshly ticketed URL.
final class T3TunnelAccess {
  static let shared = T3TunnelAccess()

  private let lock = NSLock()
  private var pending: [String: (String?) -> Void] = [:]
  private var nextId = 0

  func request(ask: (String) -> Void, completion: @escaping (String?) -> Void) {
    let requestId: String = lock.withLock {
      nextId += 1
      let requestId = "preview-tunnel-\(nextId)"
      pending[requestId] = completion
      return requestId
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + 15) { [weak self] in
      self?.resolve(requestId: requestId, url: nil)
    }
    ask(requestId)
  }

  func resolve(requestId: String, url: String?) {
    let completion = lock.withLock { pending.removeValue(forKey: requestId) }
    completion?(url)
  }
}
