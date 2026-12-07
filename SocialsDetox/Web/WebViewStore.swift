import SwiftUI
import WebKit

/// Owns one long-lived web view per site, so switching keeps your place.
@MainActor
final class WebViewStore: NSObject, ObservableObject {
    @Published var requestedSite: Site?
    @Published var chooserRequests = 0
    @Published private(set) var ready: Set<Site> = []
    @Published private(set) var progress: [Site: Double] = [:]
    @Published private(set) var backgrounds: [Site: UIColor] = [:]
    @Published var prefs: Prefs = Prefs.load() {
        didSet {
            guard prefs != oldValue else { return }
            prefs.save()
            reinstallScripts()
        }
    }

    let filters = FilterEngine()
    private var views: [Site: WKWebView] = [:]
    private var loaded: Set<Site> = []
    private var observations: [NSKeyValueObservation] = []
    private var lastNativeRedirect: (url: URL, time: Date)?
    private let selection = UISelectionFeedbackGenerator()

    override init() {
        super.init()
        for site in Site.allCases {
            views[site] = makeWebView(for: site)
        }
        Task { await self.refreshFilters(force: true) }
    }

    // MARK: Web views

    private func makeWebView(for site: Site) -> WKWebView {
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
        for script in filters.userScripts(site: site, prefsJSON: prefs.json) {
            controller.addUserScript(script)
        }
        controller.add(self, name: "detox")
        config.userContentController = controller

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = false
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        webView.scrollView.backgroundColor = .systemBackground
        webView.scrollView.keyboardDismissMode = .interactive
        if #available(iOS 16.4, *) { webView.isInspectable = true }

        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak webView, weak refresh] _ in
            webView?.reload()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { refresh?.endRefreshing() }
        }, for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        // Two-finger double-tap anywhere → back to the chooser.
        let twoFinger = UITapGestureRecognizer(target: self, action: #selector(twoFingerDoubleTap))
        twoFinger.numberOfTouchesRequired = 2
        twoFinger.numberOfTapsRequired = 2
        twoFinger.cancelsTouchesInView = false
        twoFinger.delegate = self
        webView.addGestureRecognizer(twoFinger)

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
        progress[site] = webView.estimatedProgress
        if webView.estimatedProgress >= 0.7 { markReady(site) }
    }

    private func markReady(_ site: Site) {
        if !ready.contains(site) { ready.insert(site) }
    }

    private func site(of webView: WKWebView) -> Site? {
        views.first { $0.value === webView }?.key
    }

    @objc private func twoFingerDoubleTap() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        chooserRequests += 1
    }

    // MARK: Actions

    /// Starts loading both sites at launch, behind the chooser.
    func preloadAll() {
        for site in Site.allCases { loadIfNeeded(site) }
    }

    func activate(_ site: Site) {
        loadIfNeeded(site)
        for (other, webView) in views where other != site {
            pauseMedia(in: webView)
        }
    }

    func pauseAll() {
        for webView in views.values { pauseMedia(in: webView) }
    }

    private func loadIfNeeded(_ site: Site) {
        guard !loaded.contains(site), let webView = views[site] else { return }
        loaded.insert(site)
        webView.load(URLRequest(url: site.homeURL))
        // Never leave the loading cover up for long, even on a slow connection.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in self?.markReady(site) }
    }

    private func pauseMedia(in webView: WKWebView) {
        let js = "document.querySelectorAll('video,audio').forEach(function(v){ if (v.webkitPresentationMode !== 'picture-in-picture') { v.pause(); } }); 0;"
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    func goHome(_ site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: site.homeURL))
    }

    func reload(_ site: Site) {
        views[site]?.reload()
    }

    /// Opens a link that belongs to the other site in that site's view and switches to it.
    func open(_ url: URL, in site: Site) {
        loaded.insert(site)
        views[site]?.load(URLRequest(url: url))
        requestedSite = site
    }

    // MARK: Filters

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
        for (site, webView) in views {
            let controller = webView.configuration.userContentController
            controller.removeAllUserScripts()
            for script in filters.userScripts(site: site, prefsJSON: prefs.json) {
                controller.addUserScript(script)
            }
            let js = "window.__detox && window.__detox.update(\(filters.rulesJSON), \(prefs.json)); 0;"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    private func evaluate(_ js: String, in site: Site) async -> String {
        guard let webView = views[site] else { return "" }
        return await withCheckedContinuation { (cont: CheckedContinuation<String, Never>) in
            webView.evaluateJavaScript(js) { result, error in
                if let text = result as? String {
                    cont.resume(returning: text)
                } else {
                    cont.resume(returning: error.map { "error: \($0.localizedDescription)" } ?? "no result")
                }
            }
        }
    }

    func copyOutline(_ site: Site) async {
        let text = await evaluate("window.__detox ? window.__detox.outline() : 'filters not running on this page'", in: site)
        UIPasteboard.general.string = text
    }

    private func allowNativeRedirect(_ url: URL) -> Bool {
        let now = Date()
        defer { lastNativeRedirect = (url, now) }
        if let last = lastNativeRedirect, last.url == url, now.timeIntervalSince(last.time) < 5 { return false }
        return true
    }

    // MARK: Alerts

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

// MARK: - Gestures and messages

extension WebViewStore: UIGestureRecognizerDelegate, WKScriptMessageHandler {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        true
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? String) == "tab" {
            selection.selectionChanged()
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
        // Never hand off to the real Instagram/YouTube apps (instagram://, vnd.youtube://, ...).
        guard scheme == "http" || scheme == "https" else { return .cancel }

        let host = url.host?.lowercased() ?? ""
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
        if let site = site(of: webView) { markReady(site) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Links that want a new window (target=_blank) open in the same view or in Safari.
        guard let url = navigationAction.request.url, let site = site(of: webView) else { return nil }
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
