import SwiftUI
import WebKit

/// Owns one long-lived web view per site (so each keeps its place), plus the YouTube mini player.
@MainActor
final class WebViewStore: NSObject, ObservableObject {
    struct EdgeColors: Equatable {
        var top: UIColor?
        var bottom: UIColor?
    }

    struct MiniPlayer: Equatable {
        var videoID: String
        var paused = false
        var started = false
    }

    @Published var requestedSite: Site?
    @Published var dock = DockState()
    @Published var dockPick: DockItem?
    @Published var mini: MiniPlayer?
    @Published private(set) var edges: [Site: EdgeColors] = [:]
    @Published private(set) var ready: Set<Site> = []
    @Published private(set) var backgrounds: [Site: UIColor] = [:]
    @Published var prefs: Prefs = Prefs.load() {
        didSet {
            guard prefs != oldValue else { return }
            prefs.save()
            reinstallScripts()
            applyAdBlocking()
            if !prefs.miniPlayer { closeMini() }
        }
    }

    let filters = FilterEngine()
    private var views: [Site: WKWebView] = [:]
    private var miniView: WKWebView?
    private var loaded: Set<Site> = []
    private var observations: [NSKeyValueObservation] = []
    private var refreshControls: [Site: UIRefreshControl] = [:]
    private var lastNativeRedirect: (url: URL, time: Date)?
    private let selection = UISelectionFeedbackGenerator()
    private(set) var activeSite: Site?
    private var videoFullscreen = false
    private var adRules: WKContentRuleList?
    private var adSetupDone = false
    private var preloadRequested = false
    private var wentToBackground = false
    private var unmuteAfterLoad = false

    override init() {
        super.init()
        for site in Site.allCases {
            views[site] = makeWebView(site: site)
        }
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(deviceRotated), name: UIDevice.orientationDidChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(appWillResignActive), name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(appDidBecomeActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(appDidEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        setUpAdBlocking()
        Task { await self.refreshFilters(force: true) }
    }

    // MARK: - Web views

    private func makeConfiguration(site: Site, mini: Bool) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        // Identify as Safari so the sites (and Google sign-in) treat this like the browser.
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        config.applicationNameForUserAgent = "Version/\(major).0 Mobile/15E148 Safari/604.1"
        let controller = WKUserContentController()
        for script in filters.userScripts(site: site, prefsJSON: prefs.json, mini: mini) {
            controller.addUserScript(script)
        }
        controller.add(self, name: "detox")
        if let adRules, prefs.blockAds { controller.add(adRules) }
        config.userContentController = controller
        return config
    }

    private func makeWebView(site: Site) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: makeConfiguration(site: site, mini: false))
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        webView.scrollView.keyboardDismissMode = .interactive
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.hideFormAccessoryBar()
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        if #available(iOS 16.4, *) { webView.isInspectable = true }

        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak webView, weak refresh] _ in
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { refresh?.endRefreshing() }
        }, for: .valueChanged)
        webView.scrollView.refreshControl = refresh
        refreshControls[site] = refresh

        // Swipe in from the right edge → the app dock.
        let rightEdge = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(rightEdgePan(_:)))
        rightEdge.edges = .right
        rightEdge.delegate = self
        webView.addGestureRecognizer(rightEdge)
        webView.scrollView.panGestureRecognizer.require(toFail: rightEdge)

        observations.append(webView.observe(\.themeColor, options: [.initial, .new]) { [weak self] _, _ in
            Task { @MainActor in self?.updateBackground(site) }
        })
        observations.append(webView.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.updateBackground(site) }
        })
        observations.append(webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.progressChanged(site) }
        })
        return webView
    }

    func webView(for site: Site) -> WKWebView { views[site]! }

    func background(for site: Site) -> Color {
        Color(uiColor: backgrounds[site] ?? .systemBackground)
    }

    private func updateBackground(_ site: Site) {
        guard let webView = views[site] else { return }
        let theme: UIColor? = webView.themeColor
        let under: UIColor? = webView.underPageBackgroundColor
        backgrounds[site] = theme ?? under ?? .systemBackground
    }

    private func progressChanged(_ site: Site) {
        guard let webView = views[site] else { return }
        if webView.estimatedProgress >= 0.7 { markReady(site) }
    }

    private func markReady(_ site: Site) {
        if !ready.contains(site) { ready.insert(site) }
    }

    private func site(of webView: WKWebView) -> Site? {
        if webView === miniView { return .youtube }
        return views.first { $0.value === webView }?.key
    }

    // MARK: - Loading and remembering where you were

    private static var supportDir: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func stateURL(_ site: Site) -> URL {
        supportDir.appendingPathComponent("state-\(site.rawValue).bin")
    }

    /// Starts loading every site at launch, behind the chooser (after the ad blocker is ready, or 1.5 s).
    func preloadAll() {
        preloadRequested = true
        if adSetupDone {
            for site in Site.allCases { loadIfNeeded(site) }
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                guard let self else { return }
                for site in Site.allCases { self.loadIfNeeded(site) }
            }
        }
    }

    private func loadIfNeeded(_ site: Site) {
        guard !loaded.contains(site), let webView = views[site] else { return }
        loaded.insert(site)
        if let data = try? Data(contentsOf: Self.stateURL(site)) {
            webView.interactionState = data      // reopen the page (and history) you were on
        } else {
            webView.load(URLRequest(url: site.homeURL))
        }
        // Never leave the loading cover up for long, even on a slow connection.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.markReady(site) }
    }

    /// Saves each site's page and history, so they reopen in place even if iOS closes the app.
    func saveState() {
        for (site, webView) in views where loaded.contains(site) {
            if let data = webView.interactionState as? Data {
                try? data.write(to: Self.stateURL(site), options: .atomic)
            }
        }
    }

    // MARK: - Switching

    func activate(_ site: Site) {
        let previous = activeSite
        activeSite = site
        loadIfNeeded(site)
        for (other, webView) in views {
            // Only one scroll view may claim "tap the status bar to scroll to top".
            webView.scrollView.scrollsToTop = (other == site)
            if other != site {
                let allowPip = prefs.pip && other == .youtube && other == previous && mini == nil
                run("window.__detox && window.__detox.leave(\(allowPip));", in: webView)
            }
        }
        if site == .youtube {
            run("window.__detox && window.__detox.inline();", in: views[.youtube])
            run("window.__detox && window.__detox.inline();", in: miniView)
        } else if previous == .youtube, mini != nil {
            // the mini player floats on as PiP while you're in another app (or pauses)
            run("window.__detox && window.__detox.leave(\(prefs.pip));", in: miniView)
        }
    }

    func goHome(_ site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: site.homeURL))
    }

    func reload(_ site: Site) {
        views[site]?.reload()
    }

    /// Opens a link that belongs to another site in that site's view and switches to it.
    func open(_ url: URL, in site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: url))
        requestedSite = site
    }

    private func run(_ js: String, in webView: WKWebView?) {
        webView?.evaluateJavaScript(js + " 0;", completionHandler: nil)
    }

    // MARK: - Dock (swipe in from the right edge)

    @objc private func rightEdgePan(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard let window = gesture.view?.window else { return }
        let dx = min(0, gesture.translation(in: window).x)
        switch gesture.state {
        case .began:
            // always in the middle of the right edge
            dock = DockState(progress: 0, centerY: window.bounds.height / 2, hovered: nil, pinned: false)
        case .changed:
            dock.progress = min(1, -dx / DockLayout.revealDistance)
        case .ended:
            // a short swipe is enough; the dock then stays open until you use or dismiss it
            if dock.progress >= 0.25 || gesture.velocity(in: window).x < -300 {
                selection.selectionChanged()
                withAnimation(.spring(response: 0.32, dampingFraction: 0.82)) {
                    dock.progress = 1
                    dock.pinned = true
                }
            } else {
                closeDock()
            }
        default:
            closeDock()
        }
    }

    /// Dragging the open dock back toward the edge (0 = fully open, positive = pushed right).
    func dragDock(by dx: CGFloat) {
        dock.progress = max(0, min(1, 1 - max(0, dx) / DockLayout.revealDistance))
    }

    func endDockDrag(dx: CGFloat, velocity: CGFloat) {
        if dx > DockLayout.revealDistance * 0.4 || velocity > 400 {
            closeDock()
        } else {
            withAnimation(.spring(response: 0.3, dampingFraction: 0.82)) { dock.progress = 1 }
        }
    }

    func pick(_ item: DockItem) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        dockPick = item
        closeDock()
    }

    func closeDock() {
        withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
            dock.progress = 0
            dock.pinned = false
            dock.hovered = nil
        }
    }

    // MARK: - Ad blocking (EasyList + EasyPrivacy, compiled by WebKit's content blocker)

    private func setUpAdBlocking() {
        Task { @MainActor in
            defer {
                adSetupDone = true
                if preloadRequested { for site in Site.allCases { loadIfNeeded(site) } }
            }
            guard let url = Bundle.main.url(forResource: "adblock", withExtension: "json"),
                  let json = try? String(contentsOf: url, encoding: .utf8), json.count > 10,
                  let store = WKContentRuleListStore.default() else { return }
            let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
            let identifier = "adblock-\(build)"
            var list: WKContentRuleList? = await withCheckedContinuation { cont in
                store.lookUpContentRuleList(forIdentifier: identifier) { found, _ in cont.resume(returning: found) }
            }
            if list == nil {
                list = await withCheckedContinuation { cont in
                    store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: json) { compiled, _ in
                        cont.resume(returning: compiled)
                    }
                }
                // drop lists compiled by older builds
                store.getAvailableContentRuleListIdentifiers { ids in
                    for old in ids ?? [] where old != identifier {
                        store.removeContentRuleList(forIdentifier: old) { _ in }
                    }
                }
            }
            adRules = list
            applyAdBlocking()
        }
    }

    private func applyAdBlocking() {
        guard let adRules else { return }
        for webView in Array(views.values) + [miniView].compactMap({ $0 }) {
            let controller = webView.configuration.userContentController
            controller.remove(adRules)
            if prefs.blockAds { controller.add(adRules) }
        }
    }

    // MARK: - YouTube mini player

    private func makeMiniView() -> WKWebView {
        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 180),
                                configuration: makeConfiguration(site: .youtube, mini: true))
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        webView.isUserInteractionEnabled = false     // taps go to the native mini player controls
        return webView
    }

    func miniWebView() -> WKWebView {
        if let miniView { return miniView }
        let view = makeMiniView()
        miniView = view
        return view
    }

    private func startMini(id: String, time: Double) {
        guard prefs.miniPlayer, !id.isEmpty, mini?.videoID != id else { return }
        let seconds = max(0, Int(time))
        guard let url = URL(string: "https://m.youtube.com/watch?v=\(id)&t=\(seconds)s") else { return }
        miniWebView().load(URLRequest(url: url))
        withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) { mini = MiniPlayer(videoID: id) }
    }

    func expandMini() {
        guard let current = mini else { return }
        evaluate("window.__detox ? window.__detox.miniTime() : '0'", in: miniView) { [weak self] value in
            guard let self else { return }
            let seconds = Int(Double(value) ?? 0)
            if let url = URL(string: "https://m.youtube.com/watch?v=\(current.videoID)&t=\(seconds)s") {
                self.unmuteAfterLoad = true
                self.views[.youtube]?.load(URLRequest(url: url))
            }
            self.closeMini()
        }
    }

    func closeMini() {
        guard mini != nil else { return }
        miniView?.load(URLRequest(url: URL(string: "about:blank")!))
        withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { mini = nil }
    }

    func toggleMiniPlayback() {
        evaluate("window.__detox ? window.__detox.miniToggle() : 'none'", in: miniView) { [weak self] state in
            self?.mini?.paused = (state == "paused")
        }
    }

    // MARK: - Picture in Picture and rotation

    // Notification Center / Control Center only make the app "inactive": the video keeps playing.
    @objc private func appWillResignActive() {
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.backgrounding && window.__detox.backgrounding();", in: webView)
        }
    }

    // Really leaving the app: iOS pauses web video, so restart it and the sound carries on.
    @objc private func appDidEnterBackground() {
        wentToBackground = true
        guard prefs.pip else { return }
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();", in: webView)
        }
    }

    @objc private func appDidBecomeActive() {
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.foregrounded && window.__detox.foregrounded();", in: webView)
        }
        // Coming back from Notification Center leaves a PiP window alone; coming back to the
        // app after really leaving it brings the video back in.
        let returning = wentToBackground
        wentToBackground = false
        guard returning, activeSite == .youtube else { return }
        run("window.__detox && window.__detox.inline();", in: views[.youtube])
        run("window.__detox && window.__detox.inline();", in: miniView)
    }

    /// Floating Picture-in-Picture window for the mini player's video (works outside the app too).
    func miniPictureInPicture() {
        run("window.__detox && window.__detox.pip();", in: miniView)
    }

    /// Turning the phone sideways on a YouTube video goes fullscreen; turning it back exits.
    @objc private func deviceRotated() {
        let orientation = UIDevice.current.orientation
        guard let site = activeSite, let webView = views[site] else { return }
        if orientation.isLandscape {
            if videoFullscreen {
                OrientationLock.set(.allButUpsideDown, prefer: OrientationLock.interfaceMask(for: orientation))
            } else if site == .youtube {
                run("window.__detox && window.__detox.autoFullscreen();", in: webView)
            }
        } else if orientation == .portrait, videoFullscreen {
            run("window.__detox && window.__detox.exitFullscreen();", in: webView)
        }
    }

    private func setVideoFullscreen(_ on: Bool) {
        guard on != videoFullscreen else { return }
        videoFullscreen = on
        if on {
            OrientationLock.set(.allButUpsideDown, prefer: OrientationLock.interfaceMask(for: UIDevice.current.orientation))
        } else {
            OrientationLock.set(.portrait)
        }
    }

    // MARK: - Filters

    @discardableResult
    func refreshFilters(force: Bool = false) async -> String {
        if !force, let last = filters.lastCheck, Date().timeIntervalSince(last) < 600 {
            return "Checked a few minutes ago (v\(filters.version))"
        }
        if await filters.refresh() {
            reinstallScripts()
            return "Updated to filters v\(filters.version)"
        }
        return "Filters are up to date (v\(filters.version))"
    }

    private func reinstallScripts() {
        var all: [(Site, WKWebView, Bool)] = views.map { ($0.key, $0.value, false) }
        if let miniView { all.append((.youtube, miniView, true)) }
        for (site, webView, isMini) in all {
            let controller = webView.configuration.userContentController
            controller.removeAllUserScripts()
            for script in filters.userScripts(site: site, prefsJSON: prefs.json, mini: isMini) {
                controller.addUserScript(script)
            }
            if !isMini {
                run("window.__detox && window.__detox.update && window.__detox.update(\(filters.rulesJSON), \(prefs.json));", in: webView)
            }
        }
    }

    private func evaluate(_ js: String, in webView: WKWebView?, done: @escaping (String) -> Void) {
        guard let webView else { done(""); return }
        webView.evaluateJavaScript(js) { result, error in
            if let text = result as? String {
                done(text)
            } else {
                done(error.map { "error: \($0.localizedDescription)" } ?? "no result")
            }
        }
    }

    func copyOutline(_ site: Site) async {
        let text: String = await withCheckedContinuation { cont in
            evaluate("window.__detox && window.__detox.outline ? window.__detox.outline() : 'filters not running on this page'",
                     in: views[site]) { cont.resume(returning: $0) }
        }
        UIPasteboard.general.string = text
    }

    private func allowNativeRedirect(_ url: URL) -> Bool {
        let now = Date()
        defer { lastNativeRedirect = (url, now) }
        if let last = lastNativeRedirect, last.url == url, now.timeIntervalSince(last.time) < 5 { return false }
        return true
    }

    // MARK: - Alerts

    private func present(_ controller: UIViewController) -> Bool {
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }
        guard var top = window?.rootViewController else { return false }
        while let presented = top.presentedViewController { top = presented }
        top.present(controller, animated: true)
        return true
    }
}

// MARK: - Gestures and messages from the pages

extension WebViewStore: UIGestureRecognizerDelegate, WKScriptMessageHandler {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        !(otherGestureRecognizer is UIPanGestureRecognizer)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? String) == "tab" {
            selection.selectionChanged()
            return
        }
        guard let body = message.body as? [String: Any], let type = body["type"] as? String,
              let webView = message.webView else { return }
        if webView === miniView {
            if type == "miniPlaying", mini != nil { mini?.started = true }
            return
        }
        guard let site = site(of: webView) else { return }
        switch type {
        case "edges":
            let colors = EdgeColors(top: UIColor(css: body["top"] as? String ?? ""),
                                    bottom: UIColor(css: body["bottom"] as? String ?? ""))
            if edges[site] != colors { edges[site] = colors }
        case "fullscreen":
            setVideoFullscreen(body["on"] as? Bool ?? false)
        case "minimize":
            startMini(id: body["id"] as? String ?? "", time: body["time"] as? Double ?? 0)
        case "watching":
            closeMini()   // a new video opened full size replaces the mini player
        case "page":
            // pulling down on a YouTube video shrinks it, so no pull-to-refresh there
            let page = body["page"] as? String ?? ""
            webView.scrollView.refreshControl = (site == .youtube && page == "watch") ? nil : refreshControls[site]
        default:
            break
        }
    }
}

// MARK: - Navigation

extension WebViewStore: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let site = site(of: webView), let url = navigationAction.request.url else { return .allow }
        guard navigationAction.targetFrame?.isMainFrame ?? true else { return .allow }

        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data", "javascript"].contains(scheme) { return .allow }
        // Never hand off to the real apps (instagram://, vnd.youtube://, fb://, ...).
        guard scheme == "http" || scheme == "https" else { return .cancel }

        let host = url.host?.lowercased() ?? ""
        if webView === miniView {
            return site.allows(host: host) ? .allow : .cancel
        }
        if site.allows(host: host) {
            if Site.owner(of: host) == site,
               let target = filters.redirect(for: url, site: site, prefs: prefs.dict),
               allowNativeRedirect(target) {
                webView.load(URLRequest(url: target))
                return .cancel
            }
            return .allow
        }
        if let other = Site.owner(of: host) {
            open(url, in: other)
            return .cancel
        }
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false   // no pinch-zoom, like an app
        if webView !== miniView, let site = site(of: webView) { markReady(site) }
        if unmuteAfterLoad, webView === views[.youtube] {
            unmuteAfterLoad = false
            run("window.__detox && window.__detox.unmuteSoon && window.__detox.unmuteSoon();", in: webView)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Links that want a new window (target=_blank) open in the same view or in Safari.
        guard webView !== miniView, let url = navigationAction.request.url, let site = site(of: webView) else { return nil }
        let host = url.host?.lowercased() ?? ""
        if site.allows(host: host) {
            webView.load(navigationAction.request)
        } else if let other = Site.owner(of: host) {
            open(url, in: other)
        } else if url.scheme == "http" || url.scheme == "https" {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
        }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async {
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in cont.resume() })
            if !present(alert) { cont.resume() }
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in cont.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in cont.resume(returning: true) })
            if !present(alert) { cont.resume(returning: false) }
        }
    }
}
