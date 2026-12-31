import SwiftUI
import WebKit

/// Swipe in from the right edge → the app dock.
final class DockEdgePan: UIScreenEdgePanGestureRecognizer {}
/// Swipe in from the left edge on a YouTube video → shrink it into the mini player (or go back).
final class MinimizeEdgePan: UIScreenEdgePanGestureRecognizer {}

/// Page loads, for the loading bar under the clock and the loading cover over a page with nothing
/// drawn yet (ContentView's PageLoadingView). Its
/// own object, so a load's progress redraws only those, not the whole screen. Since 611.
@MainActor
final class PageLoading: ObservableObject {
    /// how far a site's page load has got (0–1), while a load that has taken more than a moment runs
    @Published private(set) var progress: [Site: Double] = [:]
    /// sites whose page is loading (or has just loaded) with nothing drawn on it yet
    @Published private(set) var blank: Set<Site> = []

    /// The bar only moves forward within a load.
    func show(_ site: Site, _ value: Double) {
        let v = min(1, max(0.1, value))
        if let old = progress[site], old >= v { return }
        progress[site] = v
    }

    func hide(_ site: Site) {
        if progress[site] != nil { progress[site] = nil }
    }

    func setBlank(_ site: Site, _ on: Bool) {
        if on, !blank.contains(site) { blank.insert(site) }
        if !on, blank.contains(site) { blank.remove(site) }
    }
}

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
    /// Page loads: the bar under the clock and the cover over a blank page (since 611).
    let loading = PageLoading()
    /// when each site's latest page load started (kept after it ends), and which are loading now
    private var loadStart: [Site: Date] = [:]
    private var loadEnd: [Site: Date] = [:]
    private var loadRunning: Set<Site> = []
    /// bumped to call off a bar's delayed show or hide, and a blank-page watch on its way
    private var loadToken: [Site: Int] = [:]
    private var blankToken: [Site: Int] = [:]
    /// for the diagnostics: loads that showed the bar, and that showed the cover
    private var loadsShown = 0
    private var coversShown = 0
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
    /// A short message shown at the top for a moment (e.g. "Diagnostics copied").
    @Published private(set) var toast: String?
    private var toastToken = 0
    @Published var prefs: Prefs = Prefs.load() {
        didSet {
            guard prefs != oldValue else { return }
            prefs.save()
            reinstallScripts()
            applyAdBlocking()
        }
    }

    let filters = FilterEngine()
    /// The filters as Settings shows them: version, when they were last checked, and why the latest
    /// check failed (nil when it didn't).
    struct FilterStatus: Equatable {
        var version = 0
        var checked: Date?
        var problem: String?
    }
    @Published private(set) var filterStatus = FilterStatus()
    /// The ad list in use: when it was made (nil: not known, a build from before that was written down).
    struct AdList: Equatable {
        var ready = false
        var date: Date?
        static let old: TimeInterval = 30 * 24 * 3600
        var isOld: Bool { ready && (date.map { Date().timeIntervalSince($0) > Self.old } ?? false) }
    }
    @Published private(set) var adList = AdList()
    /// What the pages said about their main filters, over days (see FilterHealth).
    @Published private var health = HealthBook.load()
    var filterWarnings: [HealthBook.Warning] {
        health.warnings(version: filters.version)
    }
    /// "Translate to English" under YouTube comments (see CommentTranslator).
    private let translator = CommentTranslator()
    /// Instagram and Facebook while you're on another site: out of the window, where WebKit
    /// suspends a page (no timers, animation frames or video) until it's shown again (build 451).
    /// They were all kept in the window, invisible, and WebKit only rests a page that isn't in one
    /// (its "inactive scheduling" applies to "a web view that's not in a window"), so the sites you
    /// weren't using ran at full speed. YouTube stays: its sound and the mini player carry on.
    @Published private(set) var resting: Set<Site> = []
    /// Bumped to call off a rest that's on its way (like the toast's token).
    private var restToken: [Site: Int] = [:]
    /// Instagram's comments in a sheet over the feed (since 541): the feed stays as it is under it,
    /// so a video keeps playing above the sheet.
    struct CommentsSheet: Identifiable, Equatable {
        let id = UUID()
        let url: URL
        /// how much of the screen the sheet covers at first: the post's photo or video stays above it
        let fraction: CGFloat
    }
    @Published var comments: CommentsSheet?
    /// the sheet's own web view (Instagram's comments page), there only while the sheet is
    private(set) var commentsView: WKWebView?
    /// the feed page the sheet was opened from (told where the sheet's top is, and when it closes)
    private weak var commentsPage: WKWebView?
    /// what the sheet's page reported (the share sheet: button tapped, window open, …), for the
    /// diagnostics: Copy diagnostics can't reach the sheet itself (since 581)
    private var sheetNotes: [String] = []
    private var sheetTopSent: CGFloat = -1000
    static let restAfter: TimeInterval = 20
    private var views: [Site: WKWebView] = [:]
    private var miniView: WKWebView?
    /// YouTube's pages under the one showing, the one right under it last. A video opens in a page of
    /// its own over the page you tapped it on, which stays as it was: pulling the video down, or back,
    /// shows it again with nothing reloaded. Since 731; before that, only
    /// the page behind a video made big again was kept.
    private var underViews: [WKWebView] = []
    /// pages under the top whose process iOS ended meanwhile: loaded again when they show
    private var deadPages: Set<ObjectIdentifier> = []
    /// A YouTube web view ready for the next video, so opening one doesn't wait for a new process.
    private var spareView: WKWebView?
    private var spareToken = 0
    private static let sparePath = "/detox-spare"
    /// A video on its way up over the page: its picture and title show until its page does.
    struct VideoOpening: Equatable {
        let videoID: String
        let title: String
        let image: URL?
    }
    @Published private(set) var opening: VideoOpening?
    private var openingToken = 0
    /// a video's page on its first load: no loading bar over it (the picture is there instead)
    private weak var quietLoad: WKWebView?
    /// The page the opening video slides up over: still the one drawn until the video's page has
    /// something to show. That one loads right behind it (in the window, so it really runs).
    private var slidingOver: WKWebView?
    /// Each YouTube page's own colours and layout: a page only reports them when they change, so
    /// they're put back when it shows again.
    private struct PageLook {
        var edges = EdgeColors()
        var fit = false
    }
    private var looks: [ObjectIdentifier: PageLook] = [:]
    /// for the diagnostics
    private var openedOver = 0
    private var loaded: Set<Site> = []
    private var observations: [ObjectIdentifier: [NSKeyValueObservation]] = [:]
    private var refreshControls: [ObjectIdentifier: UIRefreshControl] = [:]
    private var pages: [ObjectIdentifier: String] = [:]
    private var lastNativeRedirect: (url: URL, time: Date)?
    private let selection = UISelectionFeedbackGenerator()
    private(set) var activeSite: Site?
    /// This launch's name, for the pages: Instagram's and Facebook's sound starts off in each launch
    /// and stays as you set it until the next one (detox.js, `SND`). Since 721.
    private(set) var launchID = UUID().uuidString
    private var videoFullscreen = false
    /// the page whose video is fullscreen, and the window WebKit shows it in, once it's been seen
    private weak var fullscreenView: WKWebView?
    private weak var fullscreenWindow: UIWindow?
    private var fullscreenWindowSeen = false
    private var fullscreenToken = 0
    private var adRules: WKContentRuleList?
    private var adSetupDone = false
    private var preloadRequested = false
    /// The site loaded first at launch (the one you'll most likely open); the others follow.
    private var preloadFirst: Site?
    private var preloadedRest = false
    private var wentToBackground = false
    private var backgroundedAt: Date?
    private var externalOpenAt: Date?
    private var aliveChecks: [Site: Date] = [:]
    private var iconRequests: Set<Site> = []
    private var unmuteAfterLoad = false
    /// What the app did around YouTube video (Settings → Copy YouTube video log).
    private var videoEvents: [String] = []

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
        center.addObserver(self, selector: #selector(memoryShort), name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        for name in [UIResponder.keyboardWillShowNotification, UIResponder.keyboardWillChangeFrameNotification, UIResponder.keyboardWillHideNotification] {
            center.addObserver(self, selector: #selector(keyboardMoves(_:)), name: name, object: nil)
        }
        MessageAlerts.shared.store = self
        filterStatus = FilterStatus(version: filters.version, checked: filters.lastGood)
        setUpAdBlocking()
        Task { await self.refreshFilters(force: true) }
    }

    // MARK: - Web views

    private func makeConfiguration(site: Site, mini: Bool, sheet: Bool = false, share: Bool = false) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        // No Picture in Picture (build 231): a floating video isn't detox. Sound can still carry on
        // in the background (Settings).
        config.allowsPictureInPictureMediaPlayback = false
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        // Identify as Safari so the sites (and Google sign-in) treat this like the browser.
        let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
        config.applicationNameForUserAgent = "Version/\(major).0 Mobile/15E148 Safari/604.1"
        let controller = WKUserContentController()
        for script in filters.userScripts(site: site, prefsJSON: prefs.json, extraJSON: extras(for: site, sheet: sheet, share: share), mini: mini) {
            controller.addUserScript(script)
        }
        controller.add(self, name: "detox")
        if let adRules, prefs.blockAds { controller.add(adRules) }
        config.userContentController = controller
        return config
    }

    /// Extra values for the page script: the home-indicator height in the page's CSS pixels.
    private func extras(for site: Site, sheet: Bool = false, share: Bool = false) -> String {
        let zoom = site == .facebook ? Self.facebookZoom : 1
        let bottom = Self.bottomInset / zoom
        return "{\"insetBottom\": \(Int(bottom.rounded())), \"sheet\": \(sheet), \"share\": \(share), \"openOver\": true, \"launch\": \"\(launchID)\"}"
    }

    /// iOS had closed the app by itself in the background and you came back: for you that's no new
    /// launch, so the pages get the earlier one's name. Called before any page loads.
    func continueLaunch(_ id: String) {
        guard !id.isEmpty, id != launchID else { return }
        launchID = id
        for entry in allViews { installScripts(in: entry) }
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
            },
            webView.observe(\.isLoading, options: [.new]) { [weak self] _, _ in
                Task { @MainActor in self?.loadingChanged(site) }
            }
        ]
        return webView
    }

    /// Lets go of a web view for good (a closed mini player, a parked page no longer needed).
    private func discard(_ webView: WKWebView) {
        let id = ObjectIdentifier(webView)
        run("window.__detox && (window.__detox.close ? window.__detox.close() : window.__detox.leave(false));", in: webView)
        // WebKit's own hold too: nothing in this web view plays again, whatever its page does. Once, a
        // mini player thrown down went on sounding with nothing left to stop it: the
        // page was only paused and emptied, and until it was empty it could start its video again.
        webView.setAllMediaPlaybackSuspended(true, completionHandler: nil)
        observations[id]?.forEach { $0.invalidate() }
        observations[id] = nil
        refreshControls[id] = nil
        pages[id] = nil
        looks[id] = nil
        deadPages.remove(id)
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "detox")
        webView.navigationDelegate = nil
        webView.uiDelegate = nil
        webView.removeFromSuperview()
        webView.load(URLRequest(url: URL(string: "about:blank")!))   // stops any video right away
        discarded.add(webView)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self, weak webView] in
            guard let self, let webView else { return }              // gone, as it should be
            self.evaluate("location.protocol", in: webView) { [weak self, weak webView] answer in
                guard answer.hasPrefix("http"), let webView else { return }
                self?.note("a closed video page was still there 2 s later: emptied again")
                webView.load(URLRequest(url: URL(string: "about:blank")!))
            }
        }
    }

    /// Web views let go of that something still holds on to (none, normally). For the diagnostics.
    private let discarded = NSHashTable<WKWebView>.weakObjects()

    // MARK: - Comments sheet

    /// Opens a post's comments (Instagram's comments page, in a web view of its own with the same
    /// sign-in, filters and ad blocking) in a sheet over the feed. The feed's web view stays where
    /// it is, active, so the video goes on playing above the sheet. mediaBottom: where the post's
    /// photo or video ends in the feed page (CSS px from the top of the page view); the sheet
    /// starts just under it (between 42% and 70% of the screen).
    /// share: the post's own page, whose share button the page taps by itself, showing only
    /// Instagram's share window (since 581).
    private func openComments(_ url: URL, mediaBottom: CGFloat?, from page: WKWebView, share: Bool = false) {
        closeComments(tellPage: false)
        commentsPage = page
        sheetTopSent = -1000
        let webView = AppWebView(frame: .zero, configuration: makeConfiguration(site: .instagram, mini: false, sheet: true, share: share))
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        let background = page.underPageBackgroundColor ?? .systemBackground
        webView.backgroundColor = background
        webView.scrollView.backgroundColor = background
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        webView.scrollView.keyboardDismissMode = .interactive
        webView.scrollView.showsHorizontalScrollIndicator = false
        webView.hideFormAccessoryBar()
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false
        if #available(iOS 16.4, *) { webView.isInspectable = true }
        webView.setAllMediaPlaybackSuspended(true, completionHandler: nil)
        webView.load(URLRequest(url: url))
        commentsView = webView
        var fraction: CGFloat = 0.55
        if let mediaBottom, let window = page.window, window.bounds.height > 0 {
            let top = page.convert(CGPoint.zero, to: nil).y
            let height = window.bounds.height
            fraction = min(0.7, max(0.42, (height - (top + mediaBottom)) / height))
        }
        comments = CommentsSheet(url: url, fraction: fraction)
    }

    /// The sheet went (dragged down, the comments page's back button, or scrolled past the post in
    /// the feed): its page goes too, and the feed page stops watching for it.
    func closeComments(tellPage: Bool = true) {
        if comments != nil { comments = nil }
        if let view = commentsView {
            commentsView = nil
            discard(view)
        }
        if tellPage, let page = commentsPage {
            run("window.__detox && __detox.csClosed && __detox.csClosed();", in: page)
        }
        commentsPage = nil
    }

    /// Where the sheet's top is (window points, from the sheet's own view as it moves): passed to
    /// the feed page in its own CSS px, so it can tell when the post has been scrolled out of the
    /// room above the sheet (since 561).
    func commentsSheetMoved(top: CGFloat) {
        guard comments != nil, let page = commentsPage, page.window != nil else { return }
        let inPage = (top - page.convert(CGPoint.zero, to: nil).y).rounded()
        guard abs(inPage - sheetTopSent) >= 6 else { return }
        sheetTopSent = inPage
        run("window.__detox && __detox.csSheet && __detox.csSheet(\(Int(inPage)));", in: page)
    }

    /// A page's sound stopped: every page puts its "ambient" audio type again (detox.js
    /// `audReassert`), three times in 2 s. WebKit's shared audio session takes its route policy
    /// from all pages together, and iOS refuses "ambient" with the long-form policy WebKit's own
    /// updates report, so the session stayed "playback" (not mixable) after Instagram's sound had
    /// been on once (before: Netflix and Instagram kept pausing each other). Since 571.
    private var audioToken = 0
    private func reassertQuietAudio() {
        audioToken += 1
        let token = audioToken
        for delay in [0.05, 0.7, 2.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, self.audioToken == token else { return }
                var pages = Array(self.views.values)
                pages += self.underViews
                for extra in [self.miniView, self.commentsView] {
                    if let extra { pages.append(extra) }
                }
                for page in pages {
                    self.run("window.__detox && __detox.audReassert && __detox.audReassert();", in: page)
                }
            }
        }
    }

    /// The web view drawn for a site (while a video opens, still the page it was tapped on).
    func webView(for site: Site) -> WKWebView {
        if site == .youtube, let slidingOver { return slidingOver }
        return views[site]!
    }

    /// The page of a video that's opening, loading behind the page still drawn.
    func webViewBehind(for site: Site) -> WKWebView? {
        site == .youtube && slidingOver != nil ? views[site] : nil
    }

    func background(for site: Site) -> Color {
        Color(uiColor: backgrounds[site] ?? .systemBackground)
    }

    private func updateBackground(_ site: Site) {
        guard let webView = views[site] else { return }
        let theme: UIColor? = webView.themeColor
        let under: UIColor? = webView.underPageBackgroundColor
        backgrounds[site] = theme ?? under ?? .systemBackground
        // behind the page, its own colour: a white site in dark mode had black showing at its edges
        // while loading (Facebook's splash)
        if let under, webView.backgroundColor != under {
            webView.backgroundColor = under
            webView.scrollView.backgroundColor = under
        }
    }

    /// Below the page (under a short page and its bottom bar, and when it bounces): the page's own
    /// bottom colour. WebKit's default there follows the phone's dark mode, which left a black
    /// strip under Facebook's white comment bar on a post.
    private func applyBottomColour(_ site: Site, webView: WKWebView) {
        guard webView === views[site], let bottom = edges[site]?.bottom else { return }
        if webView.underPageBackgroundColor != bottom { webView.underPageBackgroundColor = bottom }
    }

    private func progressChanged(_ site: Site) {
        guard let webView = views[site] else { return }
        if webView.estimatedProgress >= 0.7 { markReady(site) }
        loadingChanged(site)
    }

    // MARK: - Loading bar and cover (since 611)

    /// A site's page started or stopped loading, or its load moved on. Always read from the view
    /// now shown for the site (YouTube's views trade places: `loadViewSwapped`). The bar shows once
    /// a load has taken 0.3 s (a quick one shows nothing) and goes 0.35 s after it's done.
    private func loadingChanged(_ site: Site) {
        guard let webView = views[site] else { return }
        if webView.isLoading {
            if !loadRunning.contains(site) {
                loadRunning.insert(site)
                loadStart[site] = Date()
                loadToken[site, default: 0] += 1
                let token = loadToken[site, default: 0]
                loading.hide(site)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                    guard let self, self.loadToken[site, default: 0] == token,
                          let view = self.views[site], view.isLoading, view !== self.quietLoad else { return }
                    self.loadsShown += 1
                    self.loading.show(site, view.estimatedProgress)
                }
                watchBlank(site)
            } else if loading.progress[site] != nil {
                loading.show(site, webView.estimatedProgress)
            }
        } else if loadRunning.contains(site) {
            loadRunning.remove(site)
            loadEnd[site] = Date()
            loadToken[site, default: 0] += 1
            let token = loadToken[site, default: 0]
            guard loading.progress[site] != nil else { return }
            loading.show(site, 1)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in
                guard let self, self.loadToken[site, default: 0] == token else { return }
                self.loading.hide(site)
            }
        }
    }

    /// YouTube's views traded places (video ↔ mini player, the parked page): the bar and the cover
    /// follow the page now shown.
    private func loadViewSwapped(_ site: Site) {
        loadRunning.remove(site)
        loadToken[site, default: 0] += 1
        blankToken[site, default: 0] += 1
        loading.hide(site)
        loading.setBlank(site, false)
        loadingChanged(site)
    }

    /// While a page loads, and for a while after, every 0.35 s: is anything drawn on it? Once the
    /// load has taken 0.6 s with nothing drawn, the loading cover (the site's symbol and a spinner)
    /// goes over it instead of a white page; it lifts as soon as the page shows something, or 6 s
    /// after the load ended (a page that stays blank is `checkAlive`'s to deal with).
    private func watchBlank(_ site: Site) {
        blankToken[site, default: 0] += 1
        let token = blankToken[site, default: 0]
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.checkBlank(site, token: token) }
    }

    private func checkBlank(_ site: Site, token: Int) {
        guard blankToken[site, default: 0] == token, let webView = views[site] else { return }
        evaluate(Self.drawnProbe, in: webView) { [weak self] state in
            guard let self, self.blankToken[site, default: 0] == token else { return }
            guard self.views[site] === webView else { self.loading.setBlank(site, false); return }
            let now = Date()
            let sinceStart = self.loadStart[site].map { now.timeIntervalSince($0) } ?? 0
            // an end from before this load started: this one has only just ended (its end isn't in yet)
            var sinceEnd: TimeInterval = 0
            if let end = self.loadEnd[site], let start = self.loadStart[site], end >= start {
                sinceEnd = now.timeIntervalSince(end)
            }
            if state == "drawn" {
                self.loading.setBlank(site, false)
                if !webView.isLoading { return }   // loaded and showing: done
            } else if webView.isLoading || sinceEnd < 6 {
                // nothing drawn (or the page can't answer yet: no document, a new process)
                if sinceStart >= 0.6, !self.loading.blank.contains(site) {
                    self.coversShown += 1
                    self.loading.setBlank(site, true)
                }
            } else {
                self.loading.setBlank(site, false)
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in self?.checkBlank(site, token: token) }
        }
    }

    /// Is anything drawn on the page? "drawn": text, a loaded picture, an icon, a playing video or
    /// a coloured box smaller than most of the screen (YouTube's grey loading shapes, a header) on
    /// the screen; "empty": nothing but the page's plain background. Kept cheap: it stops at the
    /// first thing it finds, and runs only while a page loads or is blank.
    private static let drawnProbe = """
    (function () {
      var b = document.body, de = document.documentElement;
      if (!b) return 'empty';
      var w = innerWidth, h = innerHeight, area = w * h, hits = 0;
      function plain(c) { return !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)'; }
      var page = getComputedStyle(b).backgroundColor;
      if (plain(page)) page = getComputedStyle(de).backgroundColor;
      if (plain(page)) page = 'rgb(255, 255, 255)';
      function onScreen(r, min) { return r.width > min && r.height > min && r.bottom > 0 && r.top < h && r.right > 0 && r.left < w; }
      var pts = [[.5, .5], [.5, .3], [.5, .7], [.25, .5], [.75, .5]];
      for (var i = 0; i < pts.length; i++) {
        var el = document.elementFromPoint(w * pts[i][0], h * pts[i][1]);
        if (!el || el === b || el === de) continue;
        hits++;
        for (var e = el, k = 0; e && e !== b && e !== de && k < 8; e = e.parentElement, k++) {
          var r = e.getBoundingClientRect();
          if (r.width * r.height > area * 0.6) break;
          var bg = getComputedStyle(e).backgroundColor;
          if (!plain(bg) && bg !== page) return 'drawn';
        }
      }
      if (!hits) return 'empty';
      var media = document.querySelectorAll('img, svg, video, canvas');
      for (var j = 0; j < media.length && j < 120; j++) {
        var m = media[j];
        if (m.tagName === 'IMG' && !(m.complete && m.naturalWidth)) continue;
        if (m.tagName === 'VIDEO' && m.readyState < 2 && !m.poster) continue;
        if (onScreen(m.getBoundingClientRect(), 6)) return 'drawn';
      }
      var skip = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };
      var walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT), n, count = 0;
      while ((n = walk.nextNode()) && count++ < 3000) {
        if (!n.data.trim()) continue;
        var p = n.parentElement;
        if (!p || skip[p.tagName]) continue;
        if (onScreen(p.getBoundingClientRect(), 0)) return 'drawn';
      }
      return 'empty';
    })()
    """

    private func markReady(_ site: Site) {
        if !ready.contains(site) { ready.insert(site) }
        if site == preloadFirst { preloadRest() }
    }

    private func site(of webView: WKWebView) -> Site? {
        if webView === miniView || isUnder(webView) { return .youtube }
        return views.first { $0.value === webView }?.key
    }

    private func isUnder(_ webView: WKWebView) -> Bool { underViews.contains { $0 === webView } }

    /// Every live web view, and whether it runs the mini player page script.
    private var allViews: [(site: Site, view: WKWebView, mini: Bool)] {
        var all = views.map { (site: $0.key, view: $0.value, mini: false) }
        all += underViews.map { (site: .youtube, view: $0, mini: false) }
        if let spareView { all.append((site: .youtube, view: spareView, mini: false)) }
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

    /// Starts loading at launch, behind the chooser (once the ad blocker is ready, or after 1.5 s):
    /// first the site you'll most likely open (the last one you used, or the one a quick action
    /// asked for), then the others once it's showing or 2 s later, so the three heavy pages don't
    /// share the network and the processor while you wait for the first (build 451). Opening
    /// another site starts it at once.
    func preloadAll(first: Site?) {
        preloadRequested = true
        preloadFirst = first
        if adSetupDone {
            preloadNow()
        } else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.preloadNow() }
        }
    }

    private func preloadNow() {
        guard preloadRequested else { return }
        loadIfNeeded(preloadFirst ?? .instagram)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.preloadRest() }
    }

    private func preloadRest() {
        guard preloadRequested, !preloadedRest else { return }
        preloadedRest = true
        for site in Site.allCases { loadIfNeeded(site) }
    }

    /// A fresh launch always starts on each site's home page.
    private func loadIfNeeded(_ site: Site) {
        guard !loaded.contains(site), let webView = views[site] else { return }
        loaded.insert(site)
        webView.load(URLRequest(url: site.homeURL))
        // The page is shown after 4 s at most, even on a slow connection; while nothing is drawn on
        // it yet, the same cover stays over it (`watchBlank`, since 611).
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.markReady(site) }
    }

    // MARK: - Switching

    func activate(_ site: Site) {
        let previous = activeSite
        activeSite = site
        loadIfNeeded(site)
        wake(site)
        if let previous, previous != site { restLater(previous) }
        // A YouTube video you're watching plays on in another site of the app when "keep the sound
        // playing" is on, as it does when you leave the app; anything else pauses.
        let keep = prefs.pip ? "true" : "false"
        for (other, webView) in views {
            // Only one scroll view may claim "tap the status bar to scroll to top".
            webView.scrollView.scrollsToTop = (other == site)
            // another site's video pauses (its sound would play over this one); a resting site was
            // told when it was left (a message would only wake its page for nothing)
            if other != site, !resting.contains(other) {
                run("window.__detox && window.__detox.leave(\(other == .youtube ? keep : "false"));", in: webView)
            }
        }
        if site != .youtube, previous == .youtube, mini != nil {
            run("window.__detox && window.__detox.leave(\(keep));", in: miniView)
        }
        if site == .youtube {
            run("window.__detox && window.__detox.cameBack && window.__detox.cameBack();", in: views[.youtube])
            run("window.__detox && window.__detox.cameBack && window.__detox.cameBack();", in: miniView)
        } else {
            run("window.__detox && window.__detox.cameBack && window.__detox.cameBack();", in: views[site])
        }
        updateMediaHold()
        if site != .youtube, previous == .youtube { note("switched to \(site.title): \(prefs.pip ? "a playing video plays on" : "video paused")") }
        checkAlive(site)
        if site == .youtube { spareSoon(2) }
    }

    // MARK: - Resting (Instagram and Facebook out of the window while you're elsewhere)

    func isResting(_ site: Site) -> Bool { resting.contains(site) }

    /// The site you're opening: back in the window at once (WebKit resumes it where it was).
    private func wake(_ site: Site) {
        restToken[site, default: 0] += 1
        if resting.contains(site) { resting.remove(site) }
    }

    /// A site you're not on goes to rest a while later (a quick look elsewhere and back finds it
    /// exactly as it was, nothing to wake). Never while it's still loading, and never YouTube.
    private func restLater(_ site: Site) {
        guard site != .youtube, !resting.contains(site) else { return }
        restToken[site, default: 0] += 1
        let token = restToken[site, default: 0]
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.restAfter) { [weak self] in
            guard let self, self.restToken[site, default: 0] == token else { return }
            guard self.activeSite != site, self.loaded.contains(site), let view = self.views[site] else { return }
            if view.isLoading { self.restLater(site); return }
            self.resting.insert(site)
        }
    }

    func goHome(_ site: Site) {
        loaded.insert(site)
        if site == .youtube { endOpening(); releaseUnder() }   // a fresh home page, not the one underneath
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
        let isNew = loaded.insert(site).inserted
        // a YouTube video: over the page you're on there, as if you had tapped it on it
        if site == .youtube, !isNew, let id = Self.videoID(of: url), let page = views[site],
           pages[ObjectIdentifier(page)] != "watch", opening == nil {
            openVideo(url, id: id, title: "", image: Self.picture(of: id))
        } else {
            views[site]?.load(URLRequest(url: url))
        }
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
        run("window.__detox && window.__detox.minimize && window.__detox.minimize(\(canGoBack(webView)));", in: webView)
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

    // Launch never waits for the rule list (build 451). Up to 441 every launch read the whole
    // EasyList file (megabytes) on the main thread and counted its characters before even looking
    // for the compiled list; and the first launch of each new build compiled about 120k rules
    // while the pages waited (1.5 s, then loaded unfiltered). Now the compiled list is looked up
    // without reading the file; a new build uses the list compiled by the build before it at once
    // and compiles its own a little later, once the pages have loaded (the file read off the main
    // thread), then swaps it in.
    private func setUpAdBlocking() {
        Task { @MainActor in
            defer {
                adSetupDone = true
                if preloadRequested { preloadNow() }
            }
            guard let url = Bundle.main.url(forResource: "adblock", withExtension: "json"),
                  let store = WKContentRuleListStore.default() else { return }
            let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
            let identifier = "adblock-\(build)"
            if let list = await Self.lookUp(identifier, in: store) {
                adRules = list
                adList = AdList(ready: true, date: Self.bundledAdList?.date)
                applyAdBlocking()
                return
            }
            let ids: [String] = await withCheckedContinuation { cont in
                store.getAvailableContentRuleListIdentifiers { cont.resume(returning: $0 ?? []) }
            }
            let older = ids.filter { $0.hasPrefix("adblock-") && $0 != identifier }
                .max { (Int($0.dropFirst(8)) ?? 0) < (Int($1.dropFirst(8)) ?? 0) }
            if let older, let list = await Self.lookUp(older, in: store) {
                adRules = list
                adList = AdList(ready: true, date: UserDefaults.standard.object(forKey: "adlist.date") as? Date)
                applyAdBlocking()
                Task { @MainActor [weak self] in
                    try? await Task.sleep(nanoseconds: 10_000_000_000)
                    await self?.compileAdRules(identifier, from: url, in: store)
                }
                return
            }
            await compileAdRules(identifier, from: url, in: store)   // the very first launch
        }
    }

    /// When the list inside this build was made, and its size (ci/build_adblock.py).
    private static let bundledAdList: AdListInfo? = Bundle.main.url(forResource: "adblock-info", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }
        .flatMap { try? JSONDecoder().decode(AdListInfo.self, from: $0) }

    private static func lookUp(_ identifier: String, in store: WKContentRuleListStore) async -> WKContentRuleList? {
        await withCheckedContinuation { cont in
            store.lookUpContentRuleList(forIdentifier: identifier) { found, _ in cont.resume(returning: found) }
        }
    }

    private func compileAdRules(_ identifier: String, from url: URL, in store: WKContentRuleListStore) async {
        let json: String? = await Task.detached(priority: .utility) { () -> String? in
            guard let text = try? String(contentsOf: url, encoding: .utf8), text.utf8.count > 10 else { return nil }
            return text
        }.value
        guard let json else { return }
        let compiled: WKContentRuleList? = await withCheckedContinuation { cont in
            store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: json) { list, _ in
                cont.resume(returning: list)
            }
        }
        guard let compiled else { return }
        // every page from its next request on (the list from before stays until then)
        let previous = adRules
        adRules = compiled
        // (written down for the next build, which goes on with this list until its own is compiled)
        let made = Self.bundledAdList?.date
        adList = AdList(ready: true, date: made)
        UserDefaults.standard.set(made, forKey: "adlist.date")
        for entry in allViews {
            let controller = entry.view.configuration.userContentController
            if let previous { controller.remove(previous) }
            if prefs.blockAds { controller.add(compiled) }
        }
        // drop lists compiled by older builds
        store.getAvailableContentRuleListIdentifiers { ids in
            for old in ids ?? [] where old != identifier {
                store.removeContentRuleList(forIdentifier: old) { _ in }
            }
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
        Self.fitToMini(webView)
        webView.isUserInteractionEnabled = false     // taps go to the native mini player controls
        return webView
    }

    /// In the mini player a page gets no insets and no scroll: its video (fixed to the top left,
    /// filling the page) then fills the player. With the full-size page's insets carried along, the
    /// video sat about 50 pt down, cut off at the bottom.
    private static func fitToMini(_ webView: WKWebView) {
        let sv = webView.scrollView
        sv.contentInsetAdjustmentBehavior = .never
        sv.contentInset = .zero
        sv.setContentOffset(.zero, animated: false)
    }

    /// The web view showing in the mini player right now, if any.
    var miniDisplayView: WKWebView? { miniView }

    /// Pulling a video down: this very page moves into the mini player and the page you came
    /// from takes its place. Nothing reloads, so the video never stops, and the page is as you left
    /// it. `started`: false for a video still loading.
    private func swapToMini(id: String, paused: Bool, started: Bool = true) {
        guard let player = views[.youtube] else { return }
        endOpening()
        if mini != nil { closeMini() }
        let browse: WKWebView
        let kept = underViews.popLast()
        if let kept {
            browse = kept
        } else {
            browse = makeWebView(site: .youtube)
            browse.load(URLRequest(url: Self.browseURL(before: player) ?? Site.youtube.homeURL))
        }
        player.isUserInteractionEnabled = false
        player.scrollView.scrollsToTop = false
        run("window.__detox && window.__detox.enterMini && window.__detox.enterMini();", in: player)
        Self.fitToMini(player)
        miniView = player
        views[.youtube] = browse
        surface(browse)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        note("video moved into the mini player, over \(kept == nil ? "a new page (nothing was under it)" : "the page it was opened from")")
        withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) {
            mini = MiniPlayer(videoID: id, paused: paused, started: started, swapped: true)
        }
        syncMiniVideoID()
        spareSoon(3)
    }

    // MARK: - YouTube videos over the page they were tapped on (since 731)

    /// Opens a video in a page of its own over the YouTube page showing, which stays as it is
    /// underneath. Its picture and title slide up at once and stay until its page has drawn
    /// (`VideoOpeningView`; "videoUp" from the page, or 9 s).
    private func openVideo(_ url: URL, id: String, title: String, image: URL?) {
        guard opening == nil, let browse = views[.youtube] else { return }
        closeMini("another video opened")
        let player = takeSpare(like: browse)
        browse.scrollView.scrollsToTop = false
        browse.isUserInteractionEnabled = false
        underViews.append(browse)
        // three pages at most under a video; the first one, home as a rule, always stays
        if underViews.count > 3 { discard(underViews.remove(at: 1)) }
        player.scrollView.scrollsToTop = activeSite == .youtube
        // the top bar in the phone's mode (`runTopBar` in detox.js); the rest as the page under it, until it reports
        let dark = browse.traitCollection.userInterfaceStyle == .dark
        looks[ObjectIdentifier(player)] = PageLook(
            edges: EdgeColors(top: dark ? UIColor(red: 15 / 255, green: 15 / 255, blue: 15 / 255, alpha: 1) : .white, bottom: edges[.youtube]?.bottom))
        slidingOver = browse
        quietLoad = player
        views[.youtube] = player
        player.load(URLRequest(url: url))
        loadViewSwapped(.youtube)
        openedOver += 1
        note("video \(id) opened over the \(pages[ObjectIdentifier(browse)] ?? "?") page")
        openingToken += 1
        let token = openingToken
        viewGeneration += 1
        withAnimation(.easeOut(duration: 0.26)) { opening = VideoOpening(videoID: id, title: title, image: image) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self, self.openingToken == token else { return }
            self.showLook(of: player)       // the strip behind the clock, as the picture gets there
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 9) { [weak self] in
            guard let self, self.openingToken == token, self.opening != nil else { return }
            self.note("the video's page took more than 9 s")
            self.endOpening()
        }
    }

    /// The video's page shows itself now (or the video was put away): the picture over it goes, and
    /// the page under it is no longer drawn.
    private func endOpening() {
        guard opening != nil || slidingOver != nil else { return }
        openingToken += 1
        slidingOver = nil
        viewGeneration += 1
        if let page = views[.youtube] { showLook(of: page) }
        withAnimation(.easeOut(duration: 0.18)) { opening = nil }
    }

    /// Pulled down while still loading: into the mini player, where it starts.
    func minimizeOpening() {
        guard let video = opening else { return }
        swapToMini(id: video.videoID, paused: false, started: false)
    }

    /// Back from a video that isn't playing: its page goes, the one under it is as you left it.
    func closeVideo(_ why: String = "back") {
        endOpening()
        guard let player = views[.youtube] else { return }
        guard let browse = underViews.popLast() else {
            player.load(URLRequest(url: Site.youtube.homeURL))
            return
        }
        note("video page closed (\(why))")
        views[.youtube] = browse
        discard(player)
        surface(browse)
        spareSoon(3)
    }

    /// The page showing went to YouTube's home (its Home tab, its logo) while your home page is still
    /// there underneath: that one shows, as you left it.
    private func returnHome() -> Bool {
        guard let home = underViews.first, pages[ObjectIdentifier(home)] == "home",
              !deadPages.contains(ObjectIdentifier(home)) else { return false }
        endOpening()
        let left = Array(underViews.dropFirst()) + [views[.youtube]].compactMap { $0 }
        underViews = []
        views[.youtube] = home
        left.forEach { discard($0) }
        surface(home)
        note("back on the home page that was underneath")
        return true
    }

    /// A page from underneath is the one showing again.
    private func surface(_ page: WKWebView) {
        page.isUserInteractionEnabled = true
        page.scrollView.scrollsToTop = activeSite == .youtube
        viewGeneration += 1
        loadViewSwapped(.youtube)
        showLook(of: page)
        updateBackground(.youtube)
        syncMiniVideoID()
        if deadPages.remove(ObjectIdentifier(page)) != nil {
            note("the page underneath had been closed by iOS: loading it again")
            page.reload()
        } else {
            run("window.__detox && window.__detox.edgesAgain && window.__detox.edgesAgain();", in: page)
        }
    }

    private func showLook(of page: WKWebView) {
        guard page === views[.youtube], let look = looks[ObjectIdentifier(page)] else { return }
        if edges[.youtube] != look.edges { edges[.youtube] = look.edges }
        if look.fit != fitSafeArea.contains(.youtube) {
            if look.fit { fitSafeArea.insert(.youtube) } else { fitSafeArea.remove(.youtube) }
        }
    }

    /// Something in this page's own history to go back to?
    private func canGoBack(_ webView: WKWebView) -> Bool {
        guard let item = webView.backForwardList.backItem else { return false }
        return item.url.scheme?.hasPrefix("http") == true && item.url.path != Self.sparePath
    }

    /// The web view for the next video: the spare one, or a new one. The size of the page it goes
    /// over from the start (YouTube sizes its player as the page loads).
    private func takeSpare(like page: WKWebView) -> WKWebView {
        let view = spareView ?? makeWebView(site: .youtube)
        spareView = nil
        spareToken += 1
        if page.bounds.width > 0 { view.frame = CGRect(origin: .zero, size: page.bounds.size) }
        return view
    }

    /// Gets the next video's web view ready a moment from now (an empty page at YouTube's address, so
    /// its process is up and belongs to YouTube), while YouTube is the site you're on.
    private func spareSoon(_ delay: TimeInterval) {
        spareToken += 1
        let token = spareToken
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.spareToken == token, self.spareView == nil, self.opening == nil,
                  self.activeSite == .youtube, !self.appInactive, let page = self.views[.youtube] else { return }
            // (not while you watch one: the videos under it open in its own page)
            if self.pages[ObjectIdentifier(page)] == "watch" { return }
            if page.isLoading { self.spareSoon(2); return }     // the page you're looking at comes first
            let view = self.makeWebView(site: .youtube)
            if page.bounds.width > 0 { view.frame = CGRect(origin: .zero, size: page.bounds.size) }
            view.loadHTMLString("<!DOCTYPE html><html><body></body></html>", baseURL: URL(string: "https://m.youtube.com\(Self.sparePath)"))
            self.spareView = view
        }
    }

    @objc private func memoryShort() {
        spareToken += 1
        if let spare = spareView {
            spareView = nil
            discard(spare)
        }
        note("iOS is short of memory")
    }

    /// The video a YouTube link opens (/watch?v=…, /shorts/…, /live/…, youtu.be/…), if any.
    private static func videoID(of url: URL) -> String? {
        guard Site.owner(of: url.host ?? "") == .youtube else { return nil }
        let parts = url.path.split(separator: "/").map(String.init)
        var id: String?
        if url.host?.lowercased().hasSuffix("youtu.be") == true {
            id = parts.first
        } else if parts.first == "watch" {
            id = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "v" }?.value
        } else if parts.count > 1, ["shorts", "live"].contains(parts[0]) {
            id = parts[1]
        }
        guard let id, (5...20).contains(id.count),
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        return id
    }

    private static func picture(of id: String) -> URL? { URL(string: "https://i.ytimg.com/vi/\(id)/mqdefault.jpg") }

    /// The page you browse knows which video sits in the mini player: tapping that same video
    /// there makes the mini player big again instead of starting the video over.
    private func syncMiniVideoID() {
        let id = (mini?.videoID ?? "").filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        let arg = id.isEmpty ? "null" : "'\(id)'"
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(\(arg));", in: views[.youtube])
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
        guard !id.isEmpty, mini?.videoID != id else { return }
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
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);", in: views[.youtube])
        if current.swapped, let player = miniView {
            // the video page comes back full size, exactly where it was
            run("window.__detox && window.__detox.exitMini && window.__detox.exitMini();", in: player)
            endOpening()
            if let browse = views[.youtube] {
                browse.scrollView.scrollsToTop = false
                underViews.append(browse)
                if underViews.count > 3 { discard(underViews.remove(at: 1)) }
            }
            player.isUserInteractionEnabled = true
            player.scrollView.scrollsToTop = activeSite == .youtube
            // full size again: the page's insets come back (before it moves, so the move keeps it at its top)
            player.scrollView.contentInsetAdjustmentBehavior = .automatic
            views[.youtube] = player
            miniView = nil
            viewGeneration += 1
            loadViewSwapped(.youtube)
            showLook(of: player)
            withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { mini = nil }
            // once it's full size again: out of mini mode for sure, re-measured, video fitted; and
            // really on screen (if it isn't, the site views are laid out again so it's put back)
            for delay in [0.35, 1.2] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self, weak player] in
                    guard let self, let player, player === self.views[.youtube] else { return }
                    if player.window == nil || player.bounds.width < 200 {
                        self.note("expanded video page not on screen (\(Int(player.bounds.width)) pt wide): putting it back")
                        self.viewGeneration += 1
                    }
                    // at the page's top, below the status bar (the mini player had it at 0 with no insets)
                    let sv = player.scrollView, top = -sv.adjustedContentInset.top
                    if sv.contentOffset.y > top + 0.5, sv.contentOffset.y < 1 {
                        sv.setContentOffset(CGPoint(x: sv.contentOffset.x, y: top), animated: false)
                    }
                    self.run("window.__detox && window.__detox.afterExpand && window.__detox.afterExpand();", in: player)
                }
            }
            return
        }
        evaluate("window.__detox ? window.__detox.miniTime() : '0'", in: miniView) { [weak self] value in
            guard let self else { return }
            let seconds = Int(Double(value) ?? 0)
            if let url = URL(string: "https://m.youtube.com/watch?v=\(current.videoID)&t=\(seconds)s") {
                if self.opening == nil {
                    self.openVideo(url, id: current.videoID, title: "", image: Self.picture(of: current.videoID))
                    return                                      // (it closes the mini player)
                }
                self.unmuteAfterLoad = true
                self.views[.youtube]?.load(URLRequest(url: url))
            }
            self.closeMini()
        }
    }

    func closeMini(_ why: String = "by the app") {
        guard mini != nil else { return }
        note("mini player closed (\(why))")
        run("window.__detox && window.__detox.setMiniVideo && window.__detox.setMiniVideo(null);", in: views[.youtube])
        if let player = miniView {
            miniView = nil
            discard(player)
            viewGeneration += 1
        }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) { mini = nil }
    }

    /// iOS took the finger away in the middle of dragging the mini player: it went back to its place.
    func miniDragCut() { note("mini player: a drag was cut short by iOS, put back") }

    private func releaseUnder() {
        let under = underViews
        underViews = []
        under.forEach { discard($0) }
    }

    func toggleMiniPlayback() {
        evaluate("window.__detox ? window.__detox.miniToggle() : 'none'", in: miniView) { [weak self] state in
            self?.mini?.paused = (state == "paused")
        }
    }

    // MARK: - Background, fresh starts and blank pages

    // Notification Center / Control Center only make the app "inactive": the video keeps playing.
    // Leaving: the page remembers a video you're watching that's playing.
    // MARK: - Sound from the other sites

    /// Instagram and Facebook can't play anything while you're somewhere else: another site in the
    /// app, or outside the app. Their own autoplay started a paused video again in the hidden page,
    /// with the sound on since build 381 (the app gives every video the sound you chose), so it played
    /// over YouTube, and YouTube's sound then didn't carry on when leaving the app. WebKit's own
    /// suspension holds every video and sound in that web view, new ones too,
    /// until it's lifted on coming back. YouTube is never held: its sound plays on by choice.
    private var appInactive = false
    private var mediaHeld: [Site: Bool] = [:]

    private func updateMediaHold() {
        for (site, webView) in views where site != .youtube {
            let hold = appInactive || site != activeSite
            if mediaHeld[site] == hold { continue }
            mediaHeld[site] = hold
            webView.setAllMediaPlaybackSuspended(hold, completionHandler: nil)
        }
    }

    // MARK: - Zooming a photo

    /// While two fingers are on one of Instagram's photos (detox.js, "pinch a photo to zoom") its page
    /// doesn't scroll, a carousel in it doesn't either, and no edge swipe starts. The page says so
    /// every second while it lasts; 2.5 s after the last word (a page that went away meanwhile)
    /// everything moves again by itself. Since 711.
    private var heldPans: [UIPanGestureRecognizer] = []
    private var holdToken = 0

    private func holdScroll(_ on: Bool, in webView: WKWebView) {
        holdToken += 1
        guard on else { letScroll(); return }
        if heldPans.isEmpty {
            var pans = (webView.gestureRecognizers ?? []).compactMap { $0 as? UIPanGestureRecognizer }
            var queue: [UIView] = [webView]
            while let view = queue.popLast() {
                if let scroll = view as? UIScrollView { pans.append(scroll.panGestureRecognizer) }
                queue.append(contentsOf: view.subviews)
            }
            heldPans = pans.filter { $0.isEnabled }
            heldPans.forEach { $0.isEnabled = false }   // one already under way is called off too
        }
        let token = holdToken
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            guard let self, self.holdToken == token else { return }
            self.letScroll()
        }
    }

    private func letScroll() {
        heldPans.forEach { $0.isEnabled = true }
        heldPans = []
    }

    /// The keyboard is about to come up, change or go: Instagram's page is told how much of it
    /// will be covered, in its own CSS px (a page only hears once the keyboard is there), so the
    /// reply bar of a story comes up with the keyboard and the story stays in view (detox.js,
    /// "replying to a story"). Since 651.
    @objc private func keyboardMoves(_ notification: Notification) {
        guard activeSite == .instagram, let page = views[.instagram], let window = page.window,
              let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let area = page.convert(page.bounds, to: window)
        var covered: CGFloat = 0
        if notification.name != UIResponder.keyboardWillHideNotification {
            let keys = window.convert(frame, from: window.screen.coordinateSpace)
            covered = keys.height > 0 ? min(area.height, max(0, area.maxY - keys.minY)) : 0
        }
        let zoom = page.pageZoom > 0 ? page.pageZoom : 1
        let up = Double(covered / zoom), height = Double(area.height / zoom)
        run("window.__detox && __detox.keyboard && __detox.keyboard(\(up), \(height));", in: page)
    }

    @objc private func appWillResignActive() {
        appInactive = true
        updateMediaHold()
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.backgrounding && window.__detox.backgrounding();", in: webView)
        }
        note("leaving the app (site: \(activeSite?.rawValue ?? "chooser"), mini player: \(mini == nil ? "no" : mini!.swapped ? "yes" : "separate"))")
    }

    // Really leaving the app: iOS pauses web video, so restart it and the sound carries on
    // (Settings → "Keep the sound playing when I leave the app").
    @objc private func appDidEnterBackground() {
        wentToBackground = true
        backgroundedAt = Date()
        note("app in background")
        endInstagramsConnection()
        guard prefs.pip else { return }
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();", in: webView)
        }
    }

    /// Instagram's page lets go of its live connection when you leave the app, or Instagram may go on
    /// counting you as there and send no notifications for a while (since 771; `LIVE` in detox.js).
    private func endInstagramsConnection() {
        guard prefs.messageAlerts, loaded.contains(.instagram), let page = views[.instagram] else { return }
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
        // a moment for what's still being sent
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            if let self, self.wentToBackground { self.run("window.__detox && window.__detox.live && window.__detox.live(false);", in: page) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { end() }
        }
    }

    @objc private func appDidBecomeActive() {
        appInactive = false
        if activeSite == .instagram { run("window.__detox && window.__detox.live && window.__detox.live(true);", in: views[.instagram]) }
        updateMediaHold()
        for webView in [views[.youtube], miniView] {
            run("window.__detox && window.__detox.foregrounded && window.__detox.foregrounded();", in: webView)
        }
        MessageAlerts.shared.looked()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { MessageAlerts.shared.sync("back in the app") }
        let returning = wentToBackground
        wentToBackground = false
        let awayFor = backgroundedAt.map { Date().timeIntervalSince($0) } ?? 0
        backgroundedAt = nil
        note(returning ? "back in the app after \(Int(awayFor)) s" : "active again (Control Center / Notification Center)")
        // a fullscreen video may have closed while you were away (twice: it can be closing right now)
        for delay in [0.3, 1.2] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, !self.appInactive else { return }
                self.checkFullscreen("back in the app") { [weak self] _ in self?.uprightIfNeeded() }
            }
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
            // the site you used last first, the others a moment later (they'd share the network)
            let last = UserDefaults.standard.string(forKey: "site").flatMap(Site.init(rawValue:))
            for site in Site.allCases where self.loaded.contains(site) {
                if site == .youtube && playing { continue }
                let delay: TimeInterval = (last == nil || site == last) ? 0 : 2
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.views[site]?.load(URLRequest(url: site.homeURL))
                }
            }
            if !playing {
                self.closeMini()
                self.endOpening()
                self.releaseUnder()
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
                if site == .youtube, !self.underViews.isEmpty { self.closeVideo("blank"); return }
                webView.load(URLRequest(url: site.homeURL))
            }
        }
    }

    /// Turning the phone sideways on a YouTube video goes fullscreen; turning it back exits.
    @objc private func deviceRotated() {
        let orientation = UIDevice.current.orientation
        guard let site = activeSite, let webView = views[site] else { return }
        if orientation.isLandscape {
            guard videoFullscreen else {
                if site == .youtube { goFullscreen(webView) }
                return
            }
            // Asked first whether it still is: a fullscreen that had ended without the app hearing of
            // it left the page itself turning sideways (after listening in the background).
            checkFullscreen("turned sideways") { [weak self] on in
                guard let self, UIDevice.current.orientation.isLandscape else { return }
                if on {
                    OrientationLock.set(.allButUpsideDown, prefer: OrientationLock.interfaceMask(for: UIDevice.current.orientation))
                } else if site == .youtube, self.activeSite == site, let current = self.views[site] {
                    self.goFullscreen(current)
                }
            }
        } else if orientation == .portrait, videoFullscreen {
            run("window.__detox && window.__detox.exitFullscreen();", in: webView)
        }
    }

    /// Opens the page's video fullscreen. `again`: the page asked for another try (WebKit hadn't
    /// finished leaving fullscreen); `tap`: that began with a tap, not with turning the phone.
    private func goFullscreen(_ webView: WKWebView, again: Bool = false, tap: Bool = false) {
        let js = "window.__detox && window.__detox.autoFullscreen ? String(window.__detox.autoFullscreen(\(again), \(tap))) : 'engine not running'"
        evaluate(js, in: webView) { [weak self] result in
            guard let self, result != "not a video page" else { return }
            self.note("\(again ? "fullscreen again" : "turned sideways"): \(result)")
        }
    }

    private func setVideoFullscreen(_ on: Bool, in webView: WKWebView? = nil) {
        if on {
            if !videoFullscreen || fullscreenView !== webView {
                fullscreenWindow = nil
                fullscreenWindowSeen = false
            }
            videoFullscreen = true
            fullscreenView = webView
            OrientationLock.set(.allButUpsideDown, prefer: OrientationLock.interfaceMask(for: UIDevice.current.orientation))
            fullscreenToken += 1
            let token = fullscreenToken
            for delay in [0.4, 1.2, 3.0] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    guard let self, self.fullscreenToken == token else { return }
                    self.findFullscreenWindow()
                }
            }
        } else {
            guard videoFullscreen else { return }
            videoFullscreen = false
            fullscreenView = nil
            fullscreenWindow = nil
            fullscreenWindowSeen = false
            fullscreenToken += 1
            OrientationLock.set(.portrait)
        }
    }

    /// WebKit shows a fullscreen video in a plain window of its own over the app's. Remembered once
    /// seen: when that window goes, the video isn't fullscreen any more, whatever the page says.
    private func findFullscreenWindow() {
        guard videoFullscreen, !fullscreenWindowSeen,
              let main = fullscreenView?.window, let scene = main.windowScene else { return }
        let found = scene.windows.last { window in
            window !== main && !window.isHidden && type(of: window) == UIWindow.self && window.bounds.size == main.bounds.size
        }
        guard let found else { return }
        fullscreenWindow = found
        fullscreenWindowSeen = true
    }

    /// Is the video still fullscreen? Asks its page; if it isn't, the app is upright again.
    private func checkFullscreen(_ why: String, then: ((Bool) -> Void)? = nil) {
        guard videoFullscreen else { then?(false); return }
        let gone = fullscreenWindowSeen && (fullscreenWindow?.isHidden ?? true)
        let token = fullscreenToken
        let js = "window.__detox && window.__detox.fullscreenState ? String(window.__detox.fullscreenState(\(gone))) : 'engine not running'"
        evaluate(js, in: fullscreenView) { [weak self] state in
            guard let self else { return }
            // (a page that just told the app itself has been heard by now: nothing left to do)
            if state != "on", self.videoFullscreen, self.fullscreenToken == token {
                self.note("video no longer fullscreen (\(why)\(gone ? ", its window had closed" : "")): \(state.isEmpty ? "its page is gone" : state)")
                self.setVideoFullscreen(false)
            }
            then?(self.videoFullscreen)
        }
    }

    /// Upright again, if the app was left sideways without a fullscreen video.
    private func uprightIfNeeded() {
        guard !videoFullscreen,
              let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              scene.effectiveGeometry.interfaceOrientation.isLandscape else { return }
        OrientationLock.set(.portrait)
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
        let result = await filters.refresh()
        var status = FilterStatus(version: filters.version, checked: filters.lastGood)
        if case .failed(let why) = result { status.problem = why }
        filterStatus = status
        switch result {
        case .updated:
            reinstallScripts()
            MessageAlerts.shared.sync("new filters")   // the relay's address may have come with them
            return "Updated to filters v\(filters.version)"
        case .current:
            return "Filters are up to date (v\(filters.version))"
        case .failed(let why):
            return "Couldn't check: \(why). Still on filters v\(filters.version)."
        }
    }

    private func installScripts(in entry: (site: Site, view: WKWebView, mini: Bool)) {
        let controller = entry.view.configuration.userContentController
        controller.removeAllUserScripts()
        for script in filters.userScripts(site: entry.site, prefsJSON: prefs.json, extraJSON: extras(for: entry.site), mini: entry.mini) {
            controller.addUserScript(script)
        }
    }

    private func reinstallScripts() {
        for entry in allViews {
            installScripts(in: entry)
            if !entry.mini && entry.view !== miniView {
                run("window.__detox && window.__detox.update && window.__detox.update(\(filters.rulesJSON), \(prefs.json));", in: entry.view)
            } else {
                // the mini player's page: just the settings (autoplay next video, since 621)
                run("window.__detox && window.__detox.setPrefs && window.__detox.setPrefs(\(prefs.json));", in: entry.view)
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
        var parts = ["Socials video log, build \(build), background sound \(prefs.pip ? "on" : "off")", "", "App:"] + videoEvents
        for (label, view) in [("YouTube page", views[.youtube]), ("Mini player", miniView)] {
            guard let view else { continue }
            let text: String = await withCheckedContinuation { cont in
                evaluate("window.__detox && window.__detox.videoLog ? window.__detox.videoLog() : 'no log'", in: view) { cont.resume(returning: $0) }
            }
            parts += ["", "\(label):", text]
        }
        UIPasteboard.general.string = parts.joined(separator: "\n")
    }

    // MARK: - Diagnostics (the dock's ladybug)

    func showToast(_ text: String) {
        toastToken += 1
        let token = toastToken
        withAnimation(.easeOut(duration: 0.2)) { toast = text }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) { [weak self] in
            guard let self, self.toastToken == token else { return }
            withAnimation(.easeIn(duration: 0.25)) { self.toast = nil }
        }
    }

    /// Everything about the screen you're on, from the app and from the page, copied for pasting to
    /// Claude: sizes, insets, colours, the mini player, the feed end. No crash data and no post texts.
    func copyDiagnostics(current: Site?) async -> String {
        let info = Bundle.main.infoDictionary ?? [:]
        let build = info["CFBundleVersion"] as? String ?? "?"
        var lines: [String] = ["Socials diagnostics, build \(build), iOS \(UIDevice.current.systemVersion), \(Self.deviceModel())",
                               "time: \(Date().formatted(date: .abbreviated, time: .standard))"]
        if let window = Self.keyWindow {
            let dark = window.traitCollection.userInterfaceStyle == .dark
            lines.append("window: \(Self.text(window.bounds.size)), safe area \(Self.text(window.safeAreaInsets)), scale \(Self.num(window.traitCollection.displayScale)), \(dark ? "dark" : "light") mode")
        }
        lines.append("settings: \(prefs.json)")
        lines.append("filters: v\(filters.version) (\(filters.source))")
        lines += filterLines()
        if let site = current {
            let e = edges[site]
            lines.append("showing: \(site.title), ready \(ready.contains(site)), inside the safe area \(fitSafeArea.contains(site)), edge-to-edge \(prefs.edgeToEdge), page top \(Self.text(e?.top)), page bottom \(Self.text(e?.bottom)), background \(Self.text(backgrounds[site]))")
            if let view = views[site] {
                let now = view.isLoading ? "loading, \(Int((view.estimatedProgress * 100).rounded()))%" : "not loading"
                lines.append("page load: \(now), bar \(loading.progress[site] == nil ? "off" : "on"), loading cover \(loading.blank.contains(site) ? "on" : "off"); bar shown on \(loadsShown) loads, cover on \(coversShown)")
            }
        } else {
            lines.append("showing: the app chooser")
        }
        lines.append(fullscreenInfo())
        if let mini {
            lines.append("mini player: video \(mini.videoID), \(mini.swapped ? "the video page itself" : "a separate page"), started \(mini.started), paused \(mini.paused)")
        }
        if current == .youtube {
            let under = underViews.map { "\(pages[ObjectIdentifier($0)] ?? "?")\(deadPages.contains(ObjectIdentifier($0)) ? " (closed by iOS)" : "")" }
            lines.append("videos over the page: opened \(openedOver)x; under the page showing: \(under.isEmpty ? "nothing" : under.joined(separator: ", ")); opening now \(opening != nil), spare page \(spareView == nil ? "no" : "ready")")
        }
        let lingering = discarded.allObjects.count
        if lingering > 0 { lines.append("closed video pages still in memory: \(lingering)") }
        var targets: [(String, WKWebView)] = []
        if let site = current, let view = views[site] { targets.append(("\(site.title) page", view)) }
        if let view = miniView { targets.append(("Mini player page", view)) }
        let js = "(function(){ try { return window.__detox && window.__detox.diagnose ? String(window.__detox.diagnose()) : 'engine not running here (' + location.pathname + ')'; } catch (e) { return 'diagnose failed: ' + e; } })()"
        for (label, view) in targets {
            lines.append("")
            lines.append("==== \(label)")
            lines += Self.nativeInfo(view)
            let text: String = await withCheckedContinuation { cont in
                evaluate(js, in: view) { cont.resume(returning: $0) }
            }
            lines.append(text)
        }
        if !sheetNotes.isEmpty {
            lines.append("")
            lines.append("==== Instagram sheet (latest)")
            lines += sheetNotes
        }
        if current == .instagram || prefs.messageAlerts { lines += await MessageAlerts.shared.report() }
        if current == .youtube || mini != nil {
            lines.append("")
            lines.append("==== App video log (latest)")
            lines += videoEvents.suffix(25)
        }
        let report = lines.joined(separator: "\n")
        UIPasteboard.general.string = report
        let count = report.split(separator: "\n", omittingEmptySubsequences: false).count
        return "Diagnostics copied (\(count) lines)"
    }

    /// How up to date the filters are, and what the pages said about them over the days.
    private func filterLines() -> [String] {
        func ago(_ date: Date?) -> String {
            guard let date else { return "?" }
            return timeAgo(date)
        }
        var out = ["  last checked " + ago(filterStatus.checked)]
        if let problem = filterStatus.problem { out[0] += ", latest check failed: " + problem }
        let inBuild = Self.bundledAdList?.rules ?? 0
        out.append("  ad list " + (adList.ready ? "in use" : "not loaded") + ", made " + ago(adList.date) +
                   "; in this build: \(inBuild) rules, made " + ago(Self.bundledAdList?.date))
        let kept = health.lines()
        out.append("  main filters, over the days with v\(health.version): " + (kept.isEmpty ? "nothing yet" : ""))
        return out + kept
    }

    /// What the app believes about fullscreen, and the windows on the screen.
    private func fullscreenInfo() -> String {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let sideways = scene?.effectiveGeometry.interfaceOrientation.isLandscape == true
        let windows = (scene?.windows ?? []).map { window -> String in
            "\(type(of: window))\(window.isHidden ? " hidden" : "") \(Self.text(window.bounds.size)) level \(Self.num(window.windowLevel.rawValue))"
        }
        let player = !fullscreenWindowSeen ? "not seen" : (fullscreenWindow?.isHidden ?? true) ? "closed" : "open"
        return "video fullscreen: \(videoFullscreen), its window \(player), app \(sideways ? "sideways" : "upright"), windows: \(windows.joined(separator: " | "))"
    }

    private static func nativeInfo(_ view: WKWebView) -> [String] {
        let sv = view.scrollView
        var out: [String] = []
        let holder = view.superview.map { text($0.bounds.size) } ?? "nothing"
        out.append("view: bounds \(text(view.bounds.size)), scaled \(num(view.transform.a, 3)), on screen \(view.window != nil), holder \(holder), safe area \(text(view.safeAreaInsets)), touches \(view.isUserInteractionEnabled)")
        if let window = view.window {
            let r = view.convert(view.bounds, to: window)
            out.append("drawn at: \(num(r.minX)),\(num(r.minY)) \(num(r.width))x\(num(r.height)) on screen")
        }
        out.append("scroll: content \(text(sv.contentSize)), offset \(num(sv.contentOffset.x)),\(num(sv.contentOffset.y)), inset \(text(sv.contentInset)), adjusted \(text(sv.adjustedContentInset)), zoom \(num(sv.zoomScale, 3)) (\(num(sv.minimumZoomScale, 2))-\(num(sv.maximumZoomScale, 2))), inset rule \(sv.contentInsetAdjustmentBehavior.rawValue), scrolls \(sv.isScrollEnabled)")
        out.append("colours: view \(text(view.backgroundColor)), scroll \(text(sv.backgroundColor)), under page \(text(view.underPageBackgroundColor)), theme \(text(view.themeColor))")
        out.append("address: \(view.url?.host ?? "")\(view.url?.path ?? "")")
        return out
    }

    private static var keyWindow: UIWindow? {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }
            .first { $0.isKeyWindow }
    }

    private static func deviceModel() -> String {
        var info = utsname()
        uname(&info)
        let bytes = Mirror(reflecting: info.machine).children.compactMap { $0.value as? Int8 }
        return String(bytes.prefix { $0 != 0 }.map { Character(UnicodeScalar(UInt8(bitPattern: $0))) })
    }

    private static func num(_ value: CGFloat, _ digits: Int = 0) -> String {
        value.isFinite ? String(format: "%.\(digits)f", Double(value)) : "?"
    }

    private static func text(_ size: CGSize) -> String { "\(num(size.width))x\(num(size.height))" }

    private static func text(_ insets: UIEdgeInsets) -> String {
        "t\(num(insets.top)) l\(num(insets.left)) b\(num(insets.bottom)) r\(num(insets.right))"
    }

    private static func text(_ color: UIColor?) -> String {
        guard let color else { return "none" }
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return "\(color)" }
        return "rgb(\(num(r * 255)),\(num(g * 255)),\(num(b * 255)))" + (a < 0.99 ? " alpha \(num(a, 2))" : "")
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
        return "\(site.title) outline copied (\(lines) lines)"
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
        // a page's sound stopped (from any page, the mini player's and the sheet's too; since 571)
        if type == "audioQuiet" { reassertQuietAudio(); return }
        // two fingers on a photo: the page mustn't scroll under them (since 711)
        if type == "holdScroll" { holdScroll(body["on"] as? Bool ?? false, in: webView); return }
        // a fullscreen video closed, in whichever place its page is now
        if type == "fullscreen", body["on"] as? Bool != true, videoFullscreen,
           webView === fullscreenView || fullscreenView == nil {
            note("page video fullscreen: false")
            setVideoFullscreen(false)
            return
        }
        // YouTube's pages report their colours and layout only when they change: kept for each
        if type == "edges" || type == "layout", webView !== miniView, site(of: webView) == .youtube {
            var look = looks[ObjectIdentifier(webView)] ?? PageLook()
            if type == "layout" {
                look.fit = body["fit"] as? Bool ?? false
            } else if !webView.scrollView.isPastEdges {
                look.edges = EdgeColors(top: UIColor(css: body["top"] as? String ?? ""), bottom: UIColor(css: body["bottom"] as? String ?? ""))
            }
            looks[ObjectIdentifier(webView)] = look
        }
        if webView === miniView {
            if type == "miniPlaying", mini != nil, mini?.started != true { mini?.started = true }
            // its video ended and stays there (autoplay next video off): the button shows "play"
            if type == "miniState", mini != nil { mini?.paused = body["paused"] as? Bool ?? false }
            return
        }
        if isUnder(webView) {
            if type == "page" { pages[ObjectIdentifier(webView)] = body["page"] as? String ?? "" }
            return
        }
        if webView === commentsView {
            // the comments page's back button, on the page the sheet opened with; the share
            // window closed (since 581)
            if type == "sheetClose" { closeComments() }
            if type == "sheetInfo", let text = body["text"] as? String {
                sheetNotes.append(text)
                if sheetNotes.count > 10 { sheetNotes.removeFirst(sheetNotes.count - 10) }
            }
            return
        }
        guard let site = site(of: webView) else { return }
        switch type {
        case "edges":
            // Seen while the page was pulled past its top or end (the rubber band): not the page's
            // own colours (build 441: the strip over Instagram turned black past the last post).
            // Set aside; the page looks again once it has settled back.
            if webView.scrollView.isPastEdges {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self, weak webView] in
                    self?.run("window.__detox && __detox.edgesAgain && __detox.edgesAgain();", in: webView)
                }
            } else {
                let colors = EdgeColors(top: UIColor(css: body["top"] as? String ?? ""),
                                        bottom: UIColor(css: body["bottom"] as? String ?? ""))
                if edges[site] != colors { edges[site] = colors }
                applyBottomColour(site, webView: webView)
            }
        case "fullscreen":
            // (closing is handled above)
            guard body["on"] as? Bool == true else { break }
            note("page video fullscreen: true")
            setVideoFullscreen(true, in: webView)
        case "fullscreenAgain":
            let tap = body["tap"] as? Bool ?? false
            if site == activeSite, !videoFullscreen, tap || UIDevice.current.orientation.isLandscape {
                goFullscreen(webView, again: true, tap: tap)
            }
        case "minimize":
            let id = body["id"] as? String ?? ""
            if body["swap"] as? Bool == true, webView === views[.youtube] {
                swapToMini(id: id, paused: body["paused"] as? Bool ?? false, started: body["loading"] as? Bool != true)
            } else {
                startMini(id: id, time: body["time"] as? Double ?? 0)
            }
        case "openVideo":
            // a video tapped on a YouTube page that isn't a video's: over it
            guard site == .youtube, webView === views[.youtube],
                  let link = body["url"] as? String, let url = URL(string: link), let id = Self.videoID(of: url) else { break }
            let image = (body["image"] as? String).flatMap { $0.isEmpty ? nil : URL(string: $0) } ?? Self.picture(of: id)
            openVideo(url, id: id, title: body["title"] as? String ?? "", image: image)
        case "videoUp":
            if site == .youtube, webView === views[.youtube], opening != nil {
                blankToken[.youtube, default: 0] += 1       // it's up: no blank-page cover either
                loading.setBlank(.youtube, false)
                endOpening()
            }
        case "closeVideo":
            if site == .youtube, webView === views[.youtube] { closeVideo() }
        case "watching":
            // a new video opened full size replaces the mini player (tapping the mini player's own
            // video on the page is caught before it opens: the "expandMini" message)
            closeMini()
        case "expandMini":
            if mini != nil {
                note("mini player's video tapped on the page: expanding")
                expandMini()
            }
        case "page":
            let page = body["page"] as? String ?? ""
            pages[ObjectIdentifier(webView)] = page
            applyPageBehaviour(webView, site: site, page: page)
            // YouTube's Home, from a page over your home page: that one, as you left it
            if site == .youtube, page == "home", webView === views[.youtube] { _ = returnHome() }
            if site == .instagram { MessageAlerts.shared.looked() }
        case "commentLangs":
            // which YouTube comments get "Translate to English"
            let langs = translator.languages(of: body["items"] as? [[String: Any]] ?? [])
            if let data = try? JSONSerialization.data(withJSONObject: langs), let json = String(data: data, encoding: .utf8) {
                run("window.__detox && __detox.trOffer && __detox.trOffer(\(json));", in: webView)
            }
        case "translateComment":
            let id = body["id"] as? String ?? ""
            let text = body["text"] as? String ?? ""
            let lang = body["lang"] as? String ?? ""
            Task { @MainActor [weak self, weak webView] in
                guard let self else { return }
                let result = await self.translator.translate(text, from: lang)
                var args: [Any] = [id]
                if let result { args.append(result) } else { args.append(NSNull()) }
                guard let webView, let data = try? JSONSerialization.data(withJSONObject: args),
                      let json = String(data: data, encoding: .utf8) else { return }
                self.run("window.__detox && __detox.trDone && __detox.trDone.apply(null, \(json));", in: webView)
            }
        case "setPref":
            // YouTube's own autoplay switch, tapped in its player: Settings follows
            if site == .youtube, body["name"] as? String == "autoplayNext", let on = body["on"] as? Bool { prefs.autoplayNext = on }
        case "haptic":
            // a profile picture opened big (press and hold, like Instagram's app)
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "openComments":
            // a post's comment button on Instagram: its comments in a sheet over the feed
            guard site == .instagram, let link = body["url"] as? String, let url = URL(string: link) else { break }
            openComments(url, mediaBottom: (body["mediaBottom"] as? Double).map { CGFloat($0) }, from: webView,
                         share: (body["kind"] as? String) == "share")
        case "revealField":
            // a story's reply bar couldn't be moved above the keyboard: the page goes to its end,
            // where the bar is, as you'd drag it (since 651)
            let scroll = webView.scrollView
            let end = scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom
            if end > scroll.contentOffset.y {
                scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: end), animated: true)
            }
        case "closeComments":
            // the feed scrolled on past the post whose comments are open (since 561)
            guard webView === commentsPage else { break }
            closeComments(tellPage: false)
        case "health":
            // whether a main filter found what it looks for on this page (Settings has a note
            // after several that didn't)
            guard let id = body["id"] as? String, let state = body["state"] as? String else { break }
            var book = health
            book.report(site: site.rawValue, id: id, name: body["name"] as? String ?? id, state: state, version: filters.version)
            if book != health {
                health = book
                book.save()
            }
        case "icon":
            fetchIcon(body["href"] as? String ?? "", for: site)
        case "unread":
            guard site.inboxURL != nil else { break }   // Facebook: Messenger isn't part of the app
            let count = max(0, body["count"] as? Int ?? 0)
            if unread[site] != count {
                let before = unread[site]
                unread[site] = count
                if site == .instagram { MessageAlerts.shared.unread(from: before, to: count) }
            }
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
        if webView === commentsView, let url = navigationAction.request.url {
            // the comments sheet: Instagram's pages stay in it (a profile tapped there opens in the
            // sheet; the feed under it stays as it is); anything else closes it and goes where
            // links to it go
            let scheme = url.scheme?.lowercased() ?? ""
            if ["about", "blob", "data", "javascript"].contains(scheme) { return .allow }
            guard navigationAction.targetFrame?.isMainFrame ?? true else { return .allow }
            let host = url.host?.lowercased() ?? ""
            if (scheme == "http" || scheme == "https"), Site.instagram.allows(host: host) { return .allow }
            DispatchQueue.main.async { [weak self] in
                self?.closeComments()
                if let other = Site.owner(of: host) {
                    self?.open(url, in: other)
                } else if scheme == "http" || scheme == "https" {
                    UIApplication.shared.open(url, options: [:], completionHandler: nil)
                }
            }
            return .cancel
        }
        guard let site = site(of: webView), let url = navigationAction.request.url else { return .allow }
        guard navigationAction.targetFrame?.isMainFrame ?? true else { return .allow }

        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data", "javascript"].contains(scheme) { return .allow }
        // Never hand off to the real apps (instagram://, vnd.youtube://, fb://, ...).
        guard scheme == "http" || scheme == "https" else { return .cancel }

        let host = url.host?.lowercased() ?? ""
        if webView === miniView || isUnder(webView) {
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

    /// A video's page has only now arrived, and you've already gone on: into the mini player, to
    /// another site, or out of the app. What its page was told then, the page before it heard.
    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === miniView, mini?.swapped == true {
            run("window.__detox && window.__detox.enterMini && window.__detox.enterMini();", in: webView)
        }
        guard webView === miniView || (webView === views[.youtube] && !underViews.isEmpty) else { return }
        if activeSite != .youtube, !prefs.pip { run("window.__detox && window.__detox.leave && window.__detox.leave(false);", in: webView) }
        if wentToBackground { run("window.__detox && window.__detox.enteredBackground && window.__detox.enteredBackground();", in: webView) }
    }

    /// A video's page that couldn't load at all (no connection): back to the page it was tapped on.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let problem = error as NSError
        guard webView === quietLoad, problem.domain == NSURLErrorDomain, problem.code != NSURLErrorCancelled else { return }
        if webView === miniView {
            closeMini("its page didn't load")
        } else if webView === views[.youtube], !underViews.isEmpty {
            closeVideo("its page didn't load")
        } else {
            return
        }
        showToast("Couldn't open the video")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.scrollView.pinchGestureRecognizer?.isEnabled = false   // no pinch-zoom, like an app
        if webView === commentsView {
            webView.setAllMediaPlaybackSuspended(true, completionHandler: nil)   // the video plays in the feed, not twice
            return
        }
        if webView === fullscreenView { checkFullscreen("a new page loaded") }
        if webView === quietLoad { quietLoad = nil }
        if webView !== miniView, !isUnder(webView), let site = site(of: webView) {
            markReady(site)
            if site != activeSite { restLater(site) }   // loaded behind the chooser or another site
            if site == .instagram {
                // Instagram is told again now and then where to send message notifications (741)
                DispatchQueue.main.asyncAfter(deadline: .now() + 4) { MessageAlerts.shared.sync("Instagram's page loaded") }
            }
        }
        if webView === views[.youtube] {
            if mini != nil { syncMiniVideoID() }
            spareSoon(3)
        }
        if unmuteAfterLoad, webView === views[.youtube] {
            unmuteAfterLoad = false
            run("window.__detox && window.__detox.unmuteSoon && window.__detox.unmuteSoon();", in: webView)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Links that want a new window (target=_blank) open in the same view or in Safari.
        guard webView !== miniView, let url = navigationAction.request.url,
              let site = site(of: webView) ?? (webView === commentsView ? Site.instagram : nil) else { return nil }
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
        if webView === fullscreenView { setVideoFullscreen(false) }
        if webView === commentsView { closeComments(); return }
        if webView === miniView { closeMini(); return }          // the video went with its page
        if webView === spareView { spareView = nil; discard(webView); return }
        if isUnder(webView) { deadPages.insert(ObjectIdentifier(webView)); return }     // again when it shows
        guard let site = site(of: webView) else { return }
        if site == .youtube, !underViews.isEmpty, webView.url?.path.hasPrefix("/watch") == true { closeVideo("its page ended"); return }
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
