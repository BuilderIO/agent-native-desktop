import CryptoKit
import ExpoModulesCore
import Network
import WebKit

/// A webview whose loopback is another environment's: `localhost` requests go to a SOCKS
/// listener in this process, which carries each connection over the environment's tunnel.
final class T3TunnelWebView: ExpoView, WKNavigationDelegate {
  let onAccessRequest = EventDispatcher()
  let onNavigationChange = EventDispatcher()
  let onLoadError = EventDispatcher()
  let onPageScroll = EventDispatcher()

  private var webView: WKWebView?
  private var proxyPort: UInt16?
  private var environmentId: String?
  private var proxy: T3EnvironmentProxy?
  private static var pairedMacs: Set<String>?

  @MainActor static func removeUnpaired(_ paired: Set<String>) {
    pairedMacs = paired
    T3EnvironmentProxy.removeUnpaired(paired)
  }

  @MainActor static func openAppIds(_ mac: String) -> [String] {
    T3EnvironmentProxy.openAppIds(mac)
  }

  @MainActor static func deleteData(_ profile: String) async throws {
    guard profile.hasPrefix("phone-app:"), #available(iOS 17, *) else {
      throw T3AppError.unavailable
    }
    T3EnvironmentProxy.close(profile)
    // The network process can retain a closed store. Clear only this app's
    // identified store, then verify it before dropping its executable files.
    let store = WKWebsiteDataStore(forIdentifier: T3EnvironmentProxy.storeID(profile))
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    await store.removeData(ofTypes: types, modifiedSince: .distantPast)
    let remaining = await store.dataRecords(ofTypes: types)
    guard remaining.isEmpty else { throw T3AppError.unavailable }
  }

  func setKeptApp(_ values: [String: String]) {
    guard environmentId == nil else { return }
    guard let mac = values["mac"], Self.pairedMacs?.contains(mac) != false,
      let id = values["id"], let profile = values["profile"],
      profile.hasPrefix("phone-app:"), let app = try? T3AppStorage.open(mac, id),
      app.version == values["version"]
    else {
      reportError(URLError(.fileDoesNotExist))
      return
    }
    firstLoadPending = true
    setEnvironment(profile, app: app, mac: mac)
  }

  func revoke() {
    observations = []
    webView?.stopLoading()
    webView?.removeFromSuperview()
    webView = nil
    proxy = nil
    reportError(URLError(.userAuthenticationRequired))
  }
  private var firstLoadPending = false
  private var pendingUrl: String?
  private var requestedUrl: URL?
  /// A link that failed before its page committed leaves the old page current, so retry it.
  private var failedUrl: URL?
  private var observations: [NSKeyValueObservation] = []
  private var reportedScrollY: CGFloat = 0
  private var scrolledDistance: CGFloat = 0
  private var lastOffsetY: CGFloat = 0
  private var topInset: CGFloat = 0

  /// JavaScript remounts the view for another environment, so only the first one counts.
  func setEnvironment(_ environmentId: String, app: T3KeptApp? = nil, mac: String? = nil) {
    guard self.environmentId == nil else { return }
    self.environmentId = environmentId
    let proxy = T3EnvironmentProxy.forEnvironment(environmentId, app: app, mac: mac)
    self.proxy = proxy
    proxy.attach(self) { [weak self] port in
      self?.proxyPort = port
      self?.attachWebView()
    }
  }

  private func attachWebView() {
    guard webView == nil, let proxyPort, let proxy else { return }
    let configuration = WKWebViewConfiguration()
    // Request protection before navigation. WebKit may still swap processes after the response.
    if #available(iOS 26.4, *), environmentId?.hasPrefix("phone-app:") == true {
      configuration.defaultWebpagePreferences.securityRestrictionMode = .maximizeCompatibility
    }
    configuration.websiteDataStore = proxy.store(proxyPort: proxyPort)
    let webView = WKWebView(frame: bounds, configuration: configuration)
    webView.navigationDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    // The page scrolls under the browser bar, like Safari; `topInset` keeps its top clear.
    webView.scrollView.contentInsetAdjustmentBehavior = .never
    webView.isOpaque = false
    applyTopInset(to: webView)
    webView.isInspectable = true
    addSubview(webView)
    self.webView = webView
    observations = [
      webView.observe(\.url) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.title) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.isLoading) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.canGoBack) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.canGoForward) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.themeColor) { [weak self] _, _ in self?.reportNavigation() },
      webView.observe(\.underPageBackgroundColor) { [weak self] _, _ in self?.reportNavigation() },
      webView.scrollView.observe(\.contentOffset) { [weak self] scrollView, _ in
        self?.reportScroll(scrollView)
      },
    ]
    if let pendingUrl { load(pendingUrl) }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    webView?.frame = bounds
    if let webView { applyIndicatorInsets(to: webView) }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    if let webView { applyIndicatorInsets(to: webView) }
  }

  /// The scroll indicator runs from under the bar to above the home indicator.
  private func applyIndicatorInsets(to webView: WKWebView) {
    let insets = UIEdgeInsets(top: topInset, left: 0, bottom: safeAreaInsets.bottom, right: 0)
    if webView.scrollView.verticalScrollIndicatorInsets != insets {
      webView.scrollView.verticalScrollIndicatorInsets = insets
    }
  }

  func load(_ url: String) {
    guard let webView else {
      pendingUrl = url
      return
    }
    pendingUrl = nil
    guard let target = URL(string: url).map(T3Loopback.standIn), webView.url != target else {
      return
    }
    requestedUrl = target
    webView.load(URLRequest(url: target))
  }

  /// Opens `url`, even when it is the address already showing.
  func navigate(_ url: String) {
    guard let webView else {
      pendingUrl = url
      return
    }
    guard let target = URL(string: url).map(T3Loopback.standIn) else { return }
    requestedUrl = target
    webView.load(URLRequest(url: target))
  }

  func setTopInset(_ inset: CGFloat) {
    guard inset != topInset else { return }
    topInset = inset
    if let webView { applyTopInset(to: webView) }
  }

  /// A page resting at its top stays there when the bar grows or shrinks.
  private func applyTopInset(to webView: WKWebView) {
    let scrollView = webView.scrollView
    let atTop = scrollView.contentOffset.y <= -scrollView.contentInset.top + 1
    scrollView.contentInset.top = topInset
    // The scroll inset alone leaves fixed elements laid out for the full height, below the screen.
    if #available(iOS 26.0, *) { webView.obscuredContentInsets.top = topInset }
    applyIndicatorInsets(to: webView)
    if atTop { scrollView.contentOffset.y = -topInset }
  }

  func goBack() { webView?.goBack() }
  func goForward() { webView?.goForward() }
  // After a failed load the webview may show no page or the previous one, so retry what failed.
  func reload() {
    guard let proxy else { return reloadPage() }
    proxy.ensureListening { [weak self] port in
      guard let self else { return }
      // A failed listener start may have given up the initial attachment callback.
      if self.webView == nil {
        self.proxyPort = port
        self.attachWebView()
      } else {
        self.reloadPage()
      }
    }
  }

  private func reloadPage() {
    guard let webView else { return }
    if let target = failedUrl ?? (webView.url == nil ? requestedUrl : nil) {
      failedUrl = nil
      webView.load(URLRequest(url: target))
    } else {
      webView.reload()
    }
  }

  /// Reports how far the user has scrolled, in steps, enough for the bar to follow its direction.
  private func reportScroll(_ scrollView: UIScrollView) {
    // Rubber-banding past either end isn't scrolling, or the bounce back would flip the bar.
    let top = -scrollView.adjustedContentInset.top
    let bottom = max(
      top,
      scrollView.contentSize.height - scrollView.bounds.height
        + scrollView.adjustedContentInset.bottom
    )
    let offset = min(max(scrollView.contentOffset.y, top), bottom)
    defer { lastOffsetY = offset }
    // WebKit's own offset changes while loading aren't the user scrolling.
    let userScrolling = scrollView.isTracking || scrollView.isDragging || scrollView.isDecelerating
    if userScrolling { scrolledDistance = max(0, scrolledDistance + offset - lastOffsetY) }
    if offset <= top + 1 { scrolledDistance = 0 }
    let y = scrolledDistance
    guard abs(y - reportedScrollY) >= 24 || (y == 0 && reportedScrollY != 0) else { return }
    reportedScrollY = y
    onPageScroll(["y": y])
  }

  private func reportNavigation() {
    guard let webView else { return }
    onNavigationChange([
      "url": webView.url.map(T3Loopback.shown)?.absoluteString ?? "",
      "title": webView.title ?? "",
      "loading": firstLoadPending || webView.isLoading,
      "canGoBack": webView.canGoBack,
      "canGoForward": webView.canGoForward,
      // What Safari tints its bar with: the page's theme-color, else its background.
      "pageColor": Self.hex(webView.themeColor ?? webView.underPageBackgroundColor) ?? "",
    ])
  }

  private static func hex(_ color: UIColor?) -> String? {
    var (red, green, blue, alpha): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
    guard let color, color.getRed(&red, green: &green, blue: &blue, alpha: &alpha), alpha > 0
    else { return nil }
    let byte = { (value: CGFloat) in Int((min(max(value, 0), 1) * 255).rounded()) }
    return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
  }

  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    let nsError = error as NSError
    if !(nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled) {
      let failing = nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String
      failedUrl = failing.flatMap(URL.init(string:)) ?? requestedUrl
    }
    reportError(error)
  }

  /// Links and redirects to loopback go to the stand-in host, which is the one the proxy carries.
  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    let url = navigationAction.request.url
    if environmentId?.hasPrefix("phone-app:") == true {
      guard let url, url.scheme == "http", url.port == 8123,
        T3Loopback.standIn(url).host == T3Loopback.standInHost,
        navigationAction.targetFrame != nil
      else { return decisionHandler(.cancel) }
    }
    guard let url, navigationAction.targetFrame?.isMainFrame ?? true,
      T3Loopback.standIn(url) != url
    else { return decisionHandler(.allow) }
    decisionHandler(.cancel)
    // The same request at the stand-in host, so a form keeps its method, headers and body.
    var request = navigationAction.request
    let target = T3Loopback.standIn(url)
    request.url = target
    requestedUrl = target
    webView.load(request)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    firstLoadPending = false
    reportNavigation()
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if firstLoadPending { reportError(URLError(.cannotLoadFromNetwork)) }
  }

  fileprivate func listenerFailed() {
    reportError(URLError(.cannotConnectToHost))
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    failedUrl = nil
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    reportError(error)
  }

  private func reportError(_ error: Error) {
    let error = error as NSError
    if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
    let failingUrl = (error.userInfo[NSURLErrorFailingURLStringErrorKey] as? String)
      .flatMap(URL.init(string:)).map(T3Loopback.shown)?.absoluteString
    onLoadError([
      "code": error.code,
      "description": error.localizedDescription,
      "url": failingUrl ?? "",
      "debug": "\(error.domain) \(error.code), port \(proxyPort.map(String.init) ?? "none"), "
        + T3TunnelDiagnostics.shared.summary,
      "cause": proxy?.lastFailure?.rawValue ?? "",
    ])
  }
}

/// Each environment keeps one listener on one port for the app's life, restarted there if iOS tore
/// it down, and one in-memory data store pointed at it, so cookies survive closing or maximizing a
/// page and never reach another environment's pages. A store saved on disk kept an old launch's
/// proxy port on devices. Access requests go to the newest live view. Main thread only.
private final class T3EnvironmentProxy {
  nonisolated(unsafe) private static var proxies: [String: T3EnvironmentProxy] = [:]

  nonisolated(unsafe) private static var foregroundObserver: NSObjectProtocol?

  // Phone pages own their listener and pinned version. Only the persistent store's
  // identifier is shared across launches, including the first live-to-local transition.
  nonisolated(unsafe) private static let pages = NSHashTable<T3EnvironmentProxy>.weakObjects()
  private var app: T3KeptApp?
  private var mac: String?

  @MainActor static func removeUnpaired(_ paired: Set<String>) {
    for page in pages.allObjects {
      guard let mac = page.mac, !paired.contains(mac) else { continue }
      page.revoke()
    }
  }

  @MainActor static func openAppIds(_ mac: String) -> [String] {
    pages.allObjects.compactMap { $0.mac == mac ? $0.app?.id : nil }
  }

  @MainActor static func close(_ profile: String) {
    for page in pages.allObjects where page.profile == profile {
      page.revoke()
    }
  }

  @MainActor private func revoke() {
    // A delayed startup retry can retain the page across unpairing and foregrounding.
    Self.pages.remove(self)
    waiting.removeAll()
    listener?.stop()
    listener = nil
    for entry in views { entry.view?.revoke() }
    dataStore = nil
  }

  static func storeID(_ profile: String) -> UUID {
    let digest = SHA256.hash(data: Data(profile.utf8))
    return digest.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
  }

  deinit { listener?.stop() }

  static func forEnvironment(_ environmentId: String, app: T3KeptApp?, mac: String?)
    -> T3EnvironmentProxy
  {
    if let proxy = proxies[environmentId] { return proxy }
    // iOS can drop the listening socket during suspension while NWListener still reports ready.
    foregroundObserver = foregroundObserver ?? NotificationCenter.default.addObserver(
      forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
    ) { _ in
      for proxy in Array(proxies.values) + pages.allObjects { proxy.ensureListening(rebind: true) { _ in } }
    }
    let proxy = T3EnvironmentProxy()
    proxy.profile = environmentId
    proxy.app = app
    proxy.mac = mac
    if environmentId.hasPrefix("phone-app:") {
      pages.add(proxy)
    } else {
      proxies[environmentId] = proxy
    }
    return proxy
  }

  private var views: [WeakView] = []
  private var listener: T3SocksListener?
  private var port: UInt16?
  private var waiting: [(UInt16) -> Void] = []
  private var dataStore: WKWebsiteDataStore?
  private var profile = ""

  func store(proxyPort: UInt16) -> WKWebsiteDataStore {
    if let dataStore { return dataStore }
    let store: WKWebsiteDataStore
    if #available(iOS 17, *), profile.hasPrefix("phone-app:") {
      // Keep a drawing across restarts without sharing a cookie jar with other apps or dev servers.
      store = WKWebsiteDataStore(forIdentifier: Self.storeID(profile))
    } else {
      store = WKWebsiteDataStore.nonPersistent()
    }
    if let listener { store.proxyConfigurations = [listener.proxy(port: proxyPort)] }
    dataStore = store
    return store
  }

  func attach(_ view: T3TunnelWebView, onReady: @escaping (UInt16) -> Void) {
    views = views.filter { $0.view != nil } + [WeakView(view: view)]
    ensureListening(onReady)
  }

  /// Starts the listener, or restarts it on its port if iOS tore it down.
  func ensureListening(rebind: Bool = false, _ onReady: @escaping (UInt16) -> Void) {
    if !rebind, waiting.isEmpty, let port, listener?.isListening == true { return onReady(port) }
    waiting.append(onReady)
    guard waiting.count == 1 else { return }
    startListener(attempt: 0)
  }

  private func startListener(attempt: Int) {
    let listener = self.listener ?? T3SocksListener(app: app) { [weak self] completion in
      T3TunnelAccess.shared.request(
        ask: { requestId in
          DispatchQueue.main.async {
            guard let view = self?.views.last(where: { $0.view != nil })?.view else {
              return T3TunnelAccess.shared.resolve(requestId: requestId, url: nil)
            }
            view.onAccessRequest(["requestId": requestId])
          }
        },
        completion: completion
      )
    }
    self.listener = listener
    listener.start(
      port: port,
      onReady: { [weak self] port in self?.ready(port) },
      onFailed: { [weak self, weak listener] in
        guard let self, let listener, self.listener === listener else { return }
        if self.waiting.isEmpty { return self.ensureListening { _ in } }
        // Startup failed before it was ready: try again shortly, then give the waiters up so
        // a later reload starts over instead of queueing behind a listener that never came.
        guard attempt < 4 else {
          // The listener still owns connections accepted before the rebind.
          self.waiting = []
          for entry in self.views { entry.view?.listenerFailed() }
          return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
          guard self.listener === listener, !self.waiting.isEmpty else { return }
          self.startListener(attempt: attempt + 1)
        }
      }
    )
  }

  var lastFailure: T3TunnelFailure? { listener?.lastFailure }

  private func ready(_ port: UInt16) {
    self.port = port
    if let listener { dataStore?.proxyConfigurations = [listener.proxy(port: port)] }
    let waiting = self.waiting
    self.waiting = []
    for onReady in waiting { onReady(port) }
  }
}

private struct WeakView {
  weak var view: T3TunnelWebView?
}

/// Real iPhones never send loopback addresses to a webview's proxy (the simulator does), so the
/// view loads them under a stand-in host the proxy does carry, and shows `localhost` instead.
/// It is as long as `localhost`, so the proxy can swap the two in plain HTTP without
/// changing a message's length.
enum T3Loopback {
  static let standInHost = "t3lo.test"

  static func isLoopbackHost(_ host: String) -> Bool {
    let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host == "localhost" || host.hasSuffix(".localhost") { return true }
    if let address = IPv4Address(host) { return address.rawValue.first == 127 }
    if let address = IPv6Address(host) { return address.isLoopback }
    return false
  }

  static func standIn(_ url: URL) -> URL {
    guard let host = url.host(percentEncoded: false), isLoopbackHost(host) else { return url }
    return replacingHost(url, with: standInHost)
  }

  static func shown(_ url: URL) -> URL {
    guard url.host(percentEncoded: false)?.lowercased() == standInHost else { return url }
    return replacingHost(url, with: "localhost")
  }

  private static func replacingHost(_ url: URL, with host: String) -> URL {
    guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      return url
    }
    components.host = host
    return components.url ?? url
  }
}
