import SwiftUI
import WebKit

/// Swipe in from the right edge → the app dock.
final class DockEdgePan: UIScreenEdgePanGestureRecognizer {}
/// Swipe in from the left edge on a YouTube video → shrink it into the mini player (or go back).
final class MinimizeEdgePan: UIScreenEdgePanGestureRecognizer {}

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
        /// The playing video page itself was moved into the mini player (no reload, no gap in the sound).
        var swapped = false
        /// Its video floats in Picture in Picture right now (the in-app player hides meanwhile).
        var floating = false
    }

    /// Coming back after this long counts as opening the app fresh: every site on its home page,
    /// and the app chooser.
    static let freshAfter: TimeInterval = 30 * 60
    /// Page zoom for Facebook. Kept at 1: Facebook lays its page out in fixed pixels, so drawing it
    /// smaller left an empty strip on the right and cut off the last tab.
    static let facebookZoom: CGFloat = 1

    @Published var requestedSite: Site?
    @Published var dock = DockState()
    @Published var dockPick: DockItem?
    @Published var mini: MiniPlayer?
    @Published private(set) var edges: [Site: EdgeColors] = [:]
    @Published private(set) var ready: Set<Site> = []
    @Published private(set) var backgrounds: [Site: UIColor] = [:]
    /// Each site's own home-screen icon, loaded from the site.
    @Published private(set) var icons: [Site: UIImage] = [:]
    /// Unread private-message chats per site, read from each site's messages badge.
    @Published private(set) var unread: [Site: Int] = [:]
    /// Sites showing a page built like an app (fixed height, inner scrolling list), which is laid
    /// out inside the safe area instead of under the Dynamic Island and home bar.
    @Published private(set) var fitSafeArea: Set<Site> = []
    /// Bumped when the YouTube views trade places (video ↔ mini player), so SwiftUI re-attaches them.
    @Published private(set) var viewGeneration = 0
    /// Bumped when the app should look freshly opened (shows the chooser).
    @Published private(set) var freshStart = 0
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
    /// The YouTube page you were browsing, kept while a video is open full size again
    /// (pulling the video down returns to it instantly).
    private var parkedView: WKWebView?
    private var loaded: Set<Site> = []
    private var observations: [ObjectIdentifier: [NSKeyValueObservation]] = [:]
    private var refreshControls: [ObjectIdentifier: UIRefreshControl] = [:]
    private var pages: [ObjectIdentifier: String] = [:]
    private var lastNativeRedirect: (url: URL, time: Date)?
    private let selection = UISelectionFeedbackGenerator()
    private(set) var activeSite: Site?
    private var videoFullscreen = false
    private var adRules: WKContentRuleList?
    private var adSetupDone = false
    private var preloadRequested = false
    private var wentToBackground = false
    private var backgroundedAt: Date?
    private var externalOpenAt: Date?
    private var aliveChecks: [Site: Date] = [:]
    private var iconRequests: Set<Site> = []
    private var unmuteAfterLoad = false
    /// What the app did around YouTube video (Settings → Copy YouTube video log).
    private var videoEvents: [String] = []
    /// The mini player's PiP button was used (its floating window closing then brings the video back).
    private var miniPipByButton = false
    /// Expand the mini player as soon as its video is back from Picture in Picture.
    private var expandAfterPip = false
    /// When the app itself last brought the mini player's video back from PiP (not the user).
    private var ownInlineAt = Date.distantPast
    private weak var windowScene: UIWindowScene?
    /// The phone's own light/dark mode: the pages always follow it (see refreshPageStyle).
    var systemStyle: UIUserInterfaceStyle { windowScene?.traitCollection.userInterfaceStyle ?? .unspecified }

    private func note(_ event: String) {
        let time = Date().formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits))
        videoEvents.append("\(time) \(event)")
        if videoEvents.count > 100 { videoEvents.removeFirst() }
    }

    override init() {
        super.init()
        for site in Site.allCases {
            views[site] = makeWebView(site: site)
            // Pages are no longer restored at launch (a fresh open starts on the home pages).
            try? FileManager.default.removeItem(at: Self.supportDir.appendingPathComponent("state-\(site.rawValue).bin"))
            if let data = try? Data(contentsOf: Self.iconURL(site)), let image = UIImage(data: data) {
                icons[site] = image
            }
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
        for script in filters.userScripts(site: site, prefsJSON: prefs.json, extraJSON: extras(for: site), mini: mini) {
            controller.addUserScript(script)
        }
        controller.add(self, name: "detox")
        if let adRules, prefs.blockAds { controller.add(adRules) }
        config.userContentController = controller
        return config
    }

    /// Extra values for the page script: the home-indicator height in the page's CSS pixels.
    private func extras(for site: Site) -> String {
        let zoom = site == .facebook ? Self.facebookZoom : 1
        let bottom = Self.bottomInset / zoom
        return "{\"insetBottom\": \(Int(bottom.rounded()))}"
    }

    private static var bottomInset: CGFloat {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
        if let inset = windows.map(\.safeAreaInsets.bottom).max(), inset > 0 { return inset }
        return 34   // every Face ID iPhone in portrait
    }

    private func makeWebView(site: Site) -> WKWebView {
        let webView = AppWebView(frame: .zero, configuration: makeConfiguration(site: site, mini: false))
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
        if site == .facebook, Self.facebookZoom != 1 { webView.pageZoom = Self.facebookZoom }
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        webView.overrideUserInterfaceStyle = systemStyle

        let id = ObjectIdentifier(webView)
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self, weak webView, weak refresh] _ in
            if let webView { self?.refresh(webView, site: site) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { refresh?.endRefreshing() }
        }, for: .valueChanged)
        webView.scrollView.refreshControl = refresh
        refreshControls[id] = refresh

        let rightEdge = DockEdgePan(target: self, action: #selector(rightEdgePan(_:)))
        rightEdge.edges = .right
        rightEdge.delegate = self
        webView.addGestureRecognizer(rightEdge)
        webView.scrollView.panGestureRecognizer.require(toFail: rightEdge)

        if site == .youtube {
            let leftEdge = MinimizeEdgePan(target: self, action: #selector(leftEdgePan(_:)))
            leftEdge.edges = .left
            leftEdge.delegate = self
            webView.addGestureRecognizer(leftEdge)
        }

        observations[id] = [
            webView.observe(\.themeColor, options: [.initial, .new]) { [weak self] _, _ in
                Task { @MainActor in self?.updateBackground(site) }
            },
            webView.observe(\.underPageBackgroundColor, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.updateBackground(site) }
            },
            webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.progressChanged(site) }
            }
        ]
        return webView
    }

    /// Lets go of a web view for good (a closed mini player, a parked page no longer needed).
    private func discard(_ webView: WKWebView) {
        let id = ObjectIdentifier(webView)
        run("window.__detox && window.__detox.leave && window.__detox.leave(false);", in: webView)
        observations[id]?.forEach { $0.invalidate() }
        observations[id] = nil
        refreshControls[id] = nil
        pages[id] = nil
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "detox")
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
        webView.load(URLRequest(url: URL(string: "about:blank")!))   // stops any video right away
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
        if webView === miniView || webView === parkedView { return .youtube }
        return views.first { $0.value === webView }?.key
    }

    /// Every live web view, and whether it runs the mini player page script.
    private var allViews: [(site: Site, view: WKWebView, mini: Bool)] {
        var all = views.map { (site: $0.key, view: $0.value, mini: false) }
        if let parkedView { all.append((site: .youtube, view: parkedView, mini: false)) }
        if let miniView { all.append((site: .youtube, view: miniView, mini: mini?.swapped != true)) }
        return all
    }

    // MARK: - Loading

    private static var supportDir: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func iconURL(_ site: Site) -> URL {
        supportDir.appendingPathComponent("icon-\(site.rawValue).png")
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

    /// A fresh launch always starts on each site's home page.
    private func loadIfNeeded(_ site: Site) {
        guard !loaded.contains(site), let webView = views[site] else { return }
        loaded.insert(site)
        webView.load(URLRequest(url: site.homeURL))
        // Never leave the loading cover up for long, even on a slow connection.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.markReady(site) }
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
            inlineMini()
        } else if previous == .youtube, mini != nil {
            // the mini player floats on as PiP while you're in another app (or pauses)
            run("window.__detox && window.__detox.leave(\(prefs.pip));", in: miniView)
        }
        checkAlive(site)
    }

    func goHome(_ site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: site.homeURL))
    }

    func reload(_ site: Site) {
        loaded.insert(site)
        if let webView = views[site] { refresh(webView, site: site) }
    }

    /// Pull to refresh / "Reload": a page that never loaded (or lost its process) starts over at home.
    private func refresh(_ webView: WKWebView, site: Site) {
        if webView.url == nil || webView.url?.scheme == "about" {
            webView.load(URLRequest(url: site.homeURL))
        } else {
            webView.reload()
        }
    }

    /// Opens a site's private messages.
    func openInbox(_ site: Site) {
        guard let url = site.inboxURL else { return }
        open(url, in: site)
    }

    /// Opens a link that belongs to another site in that site's view and switches to it.
    func open(_ url: URL, in site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: url))
        requestedSite = site
    }

    /// A link handed to the app (socials://open?url=…, socials://instagram.com/…, or a plain
    /// https link) opens in the site it belongs to.
    @discardableResult
    func openExternal(_ incoming: URL) -> Bool {
        guard let url = Self.target(of: incoming), let host = url.host, let site = Site.owner(of: host) else { return false }
        externalOpenAt = Date()
        open(url, in: site)
        return true
    }

    static func target(of incoming: URL) -> URL? {
        let scheme = incoming.scheme?.lowercased() ?? ""
        if scheme == "http" || scheme == "https" { return incoming }
        guard scheme == "socials" else { return nil }
        if let comps = URLComponents(url: incoming, resolvingAgainstBaseURL: false),
           let value = comps.queryItems?.first(where: { $0.name == "url" })?.value,
           let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines)),
           ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            return url
        }
        var rest = String(incoming.absoluteString.dropFirst("socials:".count))
        while rest.hasPrefix("/") { rest.removeFirst() }
        if !rest.lowercased().hasPrefix("http") { rest = "https://" + rest }
        return URL(string: rest)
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

    /// Swipe in from the left edge on a YouTube video: a playing video shrinks into the mini
    /// player, a paused one goes back.
    @objc private func leftEdgePan(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard gesture.state == .ended, let webView = gesture.view as? WKWebView, let window = webView.window else { return }
        let dx = gesture.translation(in: window).x
        let vx = gesture.velocity(in: window).x
        guard dx > 60 || vx > 500 else { return }
        run("window.__detox && window.__detox.minimize && window.__detox.minimize();", in: webView)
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

    // MARK: - Per-page behaviour

    /// Story viewers and YouTube videos get the page's own gestures: no pull-to-refresh, no
    /// browser back swipe (it grabbed story swipes and the start of a video's progress bar).
    private func applyPageBehaviour(_ webView: WKWebView, site: Site, page: String) {
        let watch = site == .youtube && page == "watch"
        let viewer = site != .youtube && page == "stories"
        webView.scrollView.refreshControl = (watch || viewer) ? nil : refreshControls[ObjectIdentifier(webView)]
        webView.allowsBackForwardNavigationGestures = !(watch || viewer)
        webView.scrollView.bounces = !viewer
    }

    /// The top of a YouTube video page (header + player): edge swipes there belong to the
    /// player's progress bar, not to the dock or the back swipe.
    private func inPlayerArea(_ gesture: UIGestureRecognizer, of webView: WKWebView) -> Bool {
        let point = gesture.location(in: webView)
        let playerBottom = webView.safeAreaInsets.top + 48 + webView.bounds.width * 9 / 16 + 36
        return point.y < playerBottom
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
        for entry in allViews {
            let controller = entry.view.configuration.userContentController
            controller.remove(adRules)
            if prefs.blockAds { controller.add(adRules) }
        }
    }

    // MARK: - YouTube mini player

    private func makeMiniView() -> WKWebView {
        let webView = AppWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 180),
                                configuration: makeConfiguration(site: .youtube, mini: true))
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = true
        webView.backgroundColor = .black
        webView.scrollView.isScrollEnabled = false
        webView.isUserInteractionEnabled = false     // taps go to the native mini player controls
        return webView
    }

    /// The web view showing in the mini player right now, if any.
    var miniDisplayView: WKWebView? { miniView }

    /// Pulling a video down: this very page moves into the mini player and the page you came
    /// from takes its place. Nothing reloads, so the video never stops.
    private func swapToMini(id: String, paused: Bool) {
        guard prefs.miniPlayer, let player = views[.youtube] else { return }
        if mini != nil { closeMini() }
        let browse: WKWebView
        if let parked = parkedView {
            browse = parked
            parkedView = nil
        } else {
            browse = makeWebView(site: .youtube)
            browse.load(URLRequest(url: Self.browseURL(before: player) ?? Site.youtube.homeURL))
        }
        browse.isUserInteractionEnabled = true
        browse.scrollView.scrollsToTop = activeSite == .youtube
        player.isUserInteractionEnabled = false
        player.scrollView.scrollsToTop = false
        run("window.__detox && window.__detox.enterMini && window.__detox.enterMini();", in: player)
        miniView = player
        views[.youtube] = browse
        viewGeneration += 1
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        note("video moved into the mini player")
        withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) {
            mini = MiniPlayer(videoID: id, paused: paused, started: true, swapped: true)
        }
        syncMiniVideoID()
    }

    /// The page you browse knows which video sits in the mini player: tapping that same video
    /// there makes the mini player big again instead of starting the video over.
    private func syncMiniVideoID() {
        let id = (mini?.videoID ?? "").filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let arg = id.isEmpty ? "null" : "'\(id)'"
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(\(arg));", in: views[.youtube])
    }

    /// Brings the mini player's video back from Picture in Picture (the app's own doing, so the
    /// mini player stays small).
    private func inlineMini() {
        guard miniView != nil else { return }
        ownInlineAt = Date()
        run("window.__detox && window.__detox.inline();", in: miniView)
    }

    /// The mini player's video started or stopped floating.
    private func miniPipChanged(mode: String) {
        guard mini != nil else { return }
        let floating = mode == "picture-in-picture"
        note("mini player video: \(mode)")
        if floating {
            if mini?.floating != true { mini?.floating = true }
            return
        }
        guard mini?.floating == true else { return }
        mini?.floating = false
        let byButton = miniPipByButton
        miniPipByButton = false
        if expandAfterPip {
            expandAfterPip = false
            expandMini()
            return
        }
        // The floating window's "back to the app" button: the video comes back full size, like the
        // YouTube app. Its X pauses the video: then the mini player just shows again.
        guard byButton, UIApplication.shared.applicationState == .active,
              Date().timeIntervalSince(ownInlineAt) > 1.5 else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self, let view = self.miniView, self.mini?.floating == false else { return }
            self.evaluate("window.__detox && window.__detox.isPlaying ? window.__detox.isPlaying() : 'no'", in: view) { [weak self] playing in
                guard let self, playing == "yes", self.mini != nil else { return }
                self.note("PiP window sent the video back: expanding the mini player")
                self.expandMini()
            }
        }
    }

    /// The last page in a video page's history that isn't a video (where you came from).
    private static func browseURL(before webView: WKWebView) -> URL? {
        for item in webView.backForwardList.backList.reversed() {
            let url = item.url
            guard Site.owner(of: url.host ?? "") == .youtube else { continue }
            if url.path.hasPrefix("/watch") || url.path.hasPrefix("/shorts") { continue }
            return url
        }
        return nil
    }

    /// Fallback when the video page is already navigating away: start the video again in a
    /// separate mini player page.
    private func startMini(id: String, time: Double) {
        guard prefs.miniPlayer, !id.isEmpty, mini?.videoID != id else { return }
        let seconds = max(0, Int(time))
        guard let url = URL(string: "https://m.youtube.com/watch?v=\(id)&t=\(seconds)s") else { return }
        let view: WKWebView
        if let existing = miniView, mini?.swapped != true {
            view = existing
        } else {
            if mini != nil { closeMini() }
            view = makeMiniView()
            miniView = view
            viewGeneration += 1
        }
        view.load(URLRequest(url: url))
        withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) { mini = MiniPlayer(videoID: id) }
        syncMiniVideoID()
    }

    func expandMini() {
        guard let current = mini else { return }
        if current.floating, miniView != nil {
            // back from the floating window first; it continues when the video is in the page
            expandAfterPip = true
            inlineMini()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
                guard let self, self.expandAfterPip else { return }
                self.expandAfterPip = false
                self.mini?.floating = false
                self.expandMini()
            }
            return
        }
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);", in: views[.youtube])
        if current.swapped, let player = miniView {
            // the video page comes back full size, exactly where it was
            run("window.__detox && window.__detox.exitMini && window.__detox.exitMini(); window.__detox && window.__detox.inline && window.__detox.inline();", in: player)
            if let browse = views[.youtube] {
                browse.scrollView.scrollsToTop = false
                parkedView = browse
            }
            player.isUserInteractionEnabled = true
            player.scrollView.scrollsToTop = activeSite == .youtube
            views[.youtube] = player
            miniView = nil
            viewGeneration += 1
            withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { mini = nil }
            return
        }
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
        guard let current = mini else { return }
        miniPipByButton = false
        expandAfterPip = false
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);", in: views[.youtube])
        if current.swapped, let player = miniView {
            miniView = nil
            discard(player)
            viewGeneration += 1
        } else {
            miniView?.load(URLRequest(url: URL(string: "about:blank")!))
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { mini = nil }
    }

    private func releaseParked() {
        guard let parked = parkedView else { return }
        parkedView = nil
        discard(parked)
    }

    func toggleMiniPlayback() {
        evaluate("window.__detox ? window.__detox.miniToggle() : 'none'", in: miniView) { [weak self] state in
            self?.mini?.paused = (state == "paused")
        }
    }

    // MARK: - Background, fresh starts and blank pages

    // Notification Center / Control Center only make the app "inactive": the video keeps playing.
    // Leaving with a YouTube video playing: it goes fullscreen right away, because iOS floats a
    // fullscreen video in Picture in Picture by itself (never one playing inside a page).
    @objc private func appWillResignActive() {
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.backgrounding && window.__detox.backgrounding();", in: webView)
        }
        note("leaving the app (site: \(activeSite?.rawValue ?? "chooser"), mini player: \(mini == nil ? "no" : mini!.swapped ? "yes" : "separate"))")
        if prefs.pip, activeSite == .youtube {
            let playing = mini != nil ? miniView : views[.youtube]
            evaluate("window.__detox && window.__detox.leaveForPip ? window.__detox.leaveForPip() : 'no script'", in: playing) { [weak self] result in
                self?.note("float the video: \(result)")
            }
        }
    }

    // Really leaving the app: iOS pauses web video, so restart it and the sound carries on.
    @objc private func appDidEnterBackground() {
        wentToBackground = true
        backgroundedAt = Date()
        note("app in background")
        guard prefs.pip else { return }
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();", in: webView)
        }
    }

    @objc private func appDidBecomeActive() {
        refreshPageStyle()
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.foregrounded && window.__detox.foregrounded();", in: webView)
        }
        // Coming back from Notification Center leaves a PiP window alone; coming back to the
        // app after really leaving it brings the video back in.
        let returning = wentToBackground
        wentToBackground = false
        let awayFor = backgroundedAt.map { Date().timeIntervalSince($0) } ?? 0
        backgroundedAt = nil
        note(returning ? "back in the app after \(Int(awayFor)) s" : "active again (Control Center / Notification Center)")
        if returning, activeSite == .youtube {
            run("window.__detox && window.__detox.inline();", in: views[.youtube])
            inlineMini()
        }
        // the fullscreen used for leaving goes back into the page (or the mini player); after
        // Control Center / Notification Center that happens straight away
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.undoAutoFullscreen && window.__detox.undoAutoFullscreen();", in: webView)
        }
        guard returning else { return }
        if awayFor >= Self.freshAfter {
            // a moment's wait: a link or quick action that opened the app arrives just after this
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.startFresh() }
        } else {
            checkAlive(activeSite)
        }
    }

    /// Back after a long time away: like opening the app new. A YouTube video still playing
    /// (in the background or the mini player) is left alone.
    private func startFresh() {
        if let opened = externalOpenAt, Date().timeIntervalSince(opened) < 10 { return }
        let keepCurrent = QuickActions.shared.actedRecently
        anyPlaying([views[.youtube], miniView].compactMap { $0 }) { [weak self] playing in
            guard let self else { return }
            for site in Site.allCases where self.loaded.contains(site) {
                if site == .youtube && playing { continue }
                self.views[site]?.load(URLRequest(url: site.homeURL))
            }
            if !playing {
                self.closeMini()
                self.releaseParked()
            }
            self.closeDock()
            if !keepCurrent && !(playing && self.activeSite == .youtube) {
                self.activeSite = nil
                self.freshStart += 1
            }
        }
    }

    private func anyPlaying(_ list: [WKWebView], done: @escaping (Bool) -> Void) {
        guard !list.isEmpty else { done(false); return }
        var remaining = list.count
        var playing = false
        for webView in list {
            evaluate("window.__detox && window.__detox.isPlaying ? window.__detox.isPlaying() : 'no'", in: webView) { result in
                if result == "yes" { playing = true }
                remaining -= 1
                if remaining == 0 { done(playing) }
            }
        }
    }

    /// A few seconds after a site is opened (or the app comes back), make sure its page isn't
    /// blank. If it is: first undo the filters' hiding, then start that site over at home.
    func checkAlive(_ site: Site?) {
        guard let site, loaded.contains(site) else { return }
        if let last = aliveChecks[site], Date().timeIntervalSince(last) < 20 { return }
        aliveChecks[site] = Date()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.probe(site, attempt: 0) }
    }

    private static let blankProbe = """
    (function () {
      if (!document.body) return document.readyState === 'complete' ? 'blank' : 'loading';
      var w = innerWidth, h = innerHeight, hits = 0;
      [[.5, .5], [.5, .3], [.5, .7], [.25, .5], [.75, .5]].forEach(function (p) {
        var el = document.elementFromPoint(w * p[0], h * p[1]);
        if (el && el !== document.body && el !== document.documentElement) hits++;
      });
      if (hits === 0) return document.readyState === 'complete' ? 'blank' : 'loading';
      if ((document.body.innerText || '').trim().length > 0) return 'ok';
      var media = document.querySelectorAll('img, video, svg, canvas, picture');
      for (var i = 0; i < media.length && i < 80; i++) if (media[i].getClientRects().length) return 'ok';
      return document.readyState === 'complete' ? 'blank' : 'loading';
    })()
    """

    private func probe(_ site: Site, attempt: Int) {
        guard let webView = views[site], activeSite == site else { return }
        if webView.url == nil || webView.url?.scheme == "about" {
            webView.load(URLRequest(url: site.homeURL))
            return
        }
        if webView.isLoading {
            if attempt < 4 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.probe(site, attempt: attempt + 1) }
            }
            return
        }
        evaluate(Self.blankProbe, in: webView) { [weak self] state in
            guard let self, self.views[site] === webView else { return }
            switch state {
            case "ok":
                return
            case "loading":
                if attempt < 4 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.probe(site, attempt: attempt + 1) }
                }
            case "blank" where attempt < 5:
                self.run("window.__detox && window.__detox.unhideAll && window.__detox.unhideAll();", in: webView)
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.probe(site, attempt: 5) }
            default:
                // still blank, or the page's process is gone
                webView.load(URLRequest(url: site.homeURL))
            }
        }
    }

    /// Floating Picture-in-Picture window for the mini player's video (works outside the app too).
    func miniPictureInPicture() {
        miniPipByButton = true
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

    // MARK: - Site icons

    /// Saves the site's own home-screen icon (refreshed weekly) for the chooser and the dock.
    private func fetchIcon(_ href: String, for site: Site) {
        guard !iconRequests.contains(site), let url = URL(string: href), url.scheme == "https",
              let host = url.host, site.allows(host: host) else { return }
        let file = Self.iconURL(site)
        if icons[site] != nil,
           let date = (try? file.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate,
           Date().timeIntervalSince(date) < 7 * 24 * 3600 { return }
        iconRequests.insert(site)
        Task { [weak self] in
            guard let result = try? await URLSession.shared.data(from: url) else { return }
            let (data, response) = result
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  let image = UIImage(data: data), image.size.width >= 32 else { return }
            try? data.write(to: file, options: .atomic)
            self?.icons[site] = image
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
        for entry in allViews {
            let controller = entry.view.configuration.userContentController
            controller.removeAllUserScripts()
            for script in filters.userScripts(site: entry.site, prefsJSON: prefs.json, extraJSON: extras(for: entry.site), mini: entry.mini) {
                controller.addUserScript(script)
            }
            if !entry.mini && entry.view !== miniView {
                run("window.__detox && window.__detox.update && window.__detox.update(\(filters.rulesJSON), \(prefs.json));", in: entry.view)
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

    /// Everything that happened around YouTube video lately (app and pages), for the clipboard.
    func copyVideoLog() async {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        var parts = ["Socials video log, build \(build), PiP setting \(prefs.pip ? "on" : "off")", "", "App:"] + videoEvents
        for (label, view) in [("YouTube page", views[.youtube]), ("Mini player", miniView)] {
            guard let view else { continue }
            let text: String = await withCheckedContinuation { cont in
                evaluate("window.__detox && window.__detox.videoLog ? window.__detox.videoLog() : 'no log'", in: view) { cont.resume(returning: $0) }
            }
            parts += ["", "\(label):", text]
        }
        UIPasteboard.general.string = parts.joined(separator: "\n")
    }

    /// Copies the page outline and says what was copied (or what went wrong), for Settings.
    func copyOutline(_ site: Site) async -> String {
        let js = "(function(){ try { return window.__detox && window.__detox.outline ? String(window.__detox.outline()) : 'filters not running on this page (' + location.pathname + ')'; } catch (e) { return 'outline failed: ' + e + ' (' + location.pathname + ')'; } })()"
        let text: String = await withCheckedContinuation { cont in
            evaluate(js, in: views[site]) { cont.resume(returning: $0) }
        }
        let body = text.isEmpty ? "(empty outline from \(views[site]?.url?.path ?? "?"))" : text
        UIPasteboard.general.string = body
        let lines = body.split(separator: "\n", omittingEmptySubsequences: false).count
        let first = body.split(separator: "\n").first.map(String.init) ?? ""
        if lines < 3 { return "\(site.title): \(first)" }
        return "\(site.title) page outline copied (\(lines) lines, \(views[site]?.url?.path ?? "?")). Paste it to Claude."
    }

    /// Keeps the pages in the phone's own light/dark mode even while the app switches its status
    /// bar the other way (see ContentView: a dark header in light mode gets a white clock).
    func refreshPageStyle() {
        let style = systemStyle
        for entry in allViews where entry.view.overrideUserInterfaceStyle != style {
            entry.view.overrideUserInterfaceStyle = style
        }
    }

    func followSystemStyle(of scene: UIWindowScene) {
        windowScene = scene
        refreshPageStyle()
        objectWillChange.send()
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

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let webView = gestureRecognizer.view as? WKWebView else { return true }
        let page = pages[ObjectIdentifier(webView)] ?? ""
        let site = site(of: webView)
        let watch = site == .youtube && page == "watch"
        if gestureRecognizer is MinimizeEdgePan {
            return watch && webView === views[.youtube] && !inPlayerArea(gestureRecognizer, of: webView)
        }
        if gestureRecognizer is DockEdgePan {
            // swiping through stories shouldn't pull out the dock; neither should scrubbing a video
            if site != .youtube && page == "stories" { return false }
            if watch && inPlayerArea(gestureRecognizer, of: webView) { return false }
        }
        return true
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
            if type == "pip" { miniPipChanged(mode: body["mode"] as? String ?? "inline") }
            return
        }
        if webView === parkedView {
            if type == "page" { pages[ObjectIdentifier(webView)] = body["page"] as? String ?? "" }
            return
        }
        guard let site = site(of: webView) else { return }
        switch type {
        case "edges":
            refreshPageStyle()
            let colors = EdgeColors(top: UIColor(css: body["top"] as? String ?? ""),
                                    bottom: UIColor(css: body["bottom"] as? String ?? ""))
            if edges[site] != colors { edges[site] = colors }
        case "fullscreen":
            note("page video fullscreen: \(body["on"] as? Bool ?? false)")
            setVideoFullscreen(body["on"] as? Bool ?? false)
        case "minimize":
            let id = body["id"] as? String ?? ""
            if body["swap"] as? Bool == true, webView === views[.youtube] {
                swapToMini(id: id, paused: body["paused"] as? Bool ?? false)
            } else {
                startMini(id: id, time: body["time"] as? Double ?? 0)
            }
        case "watching":
            let id = body["id"] as? String ?? ""
            if let current = mini, current.swapped, current.videoID == id, webView === views[.youtube] {
                // the video in the mini player, opened again from the page (e.g. its feed preview):
                // the mini player's copy comes back instead of the video starting over
                note("same video opened from the page: expanding the mini player instead")
                let quiet = "window.__detox && window.__detox.leave && window.__detox.leave(false);"
                run(quiet + " if (history.length > 1) history.back();", in: webView)
                expandMini()
                for delay in [0.7, 1.6, 3.0] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak webView] in
                        guard let self, let webView, webView === self.parkedView else { return }
                        self.run(quiet, in: webView)
                    }
                }
            } else {
                closeMini()   // a new video opened full size replaces the mini player
            }
        case "expandMini":
            if mini != nil {
                note("mini player's video tapped on the page: expanding")
                expandMini()
            }
        case "page":
            let page = body["page"] as? String ?? ""
            pages[ObjectIdentifier(webView)] = page
            applyPageBehaviour(webView, site: site, page: page)
            // left the video page you came back to: the page parked behind it is no longer needed
            if site == .youtube, page != "watch", webView === views[.youtube] { releaseParked() }
        case "icon":
            fetchIcon(body["href"] as? String ?? "", for: site)
        case "unread":
            guard site.inboxURL != nil else { break }   // Facebook: Messenger isn't part of the app
            let count = max(0, body["count"] as? Int ?? 0)
            if unread[site] != count { unread[site] = count }
        case "layout":
            let fit = body["fit"] as? Bool ?? false
            if fit != fitSafeArea.contains(site) {
                if fit { fitSafeArea.insert(site) } else { fitSafeArea.remove(site) }
            }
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
        if webView === miniView || webView === parkedView {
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
        if webView !== miniView, webView !== parkedView, let site = site(of: webView) { markReady(site) }
        if webView === views[.youtube], mini != nil { syncMiniVideoID() }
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
        if webView === miniView { closeMini(); return }          // the video went with its page
        if webView === parkedView { releaseParked(); return }
        guard let site = site(of: webView) else { return }
        // A YouTube video page reloaded by itself would start playing again: go home instead.
        if webView.url == nil || webView.url?.scheme == "about" ||
            (site == .youtube && webView.url?.path.hasPrefix("/watch") == true) {
            webView.load(URLRequest(url: site.homeURL))
        } else {
            webView.reload()
        }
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
