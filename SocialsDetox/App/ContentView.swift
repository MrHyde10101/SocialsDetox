import SwiftUI
import WebKit

struct ContentView: View {
    @EnvironmentObject private var store: WebViewStore
    @ObservedObject private var quick = QuickActions.shared
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("site") private var lastSiteRaw: String = Site.instagram.rawValue
    @State private var current: Site?          // nil = chooser
    @State private var backgroundedAt: Date?
    @State private var showSettings = false

    /// Coming back after this long shows the chooser; quicker returns resume where you were.
    private static let chooserAfter: TimeInterval = 60

    private var lastSite: Site { Site(rawValue: lastSiteRaw) ?? .instagram }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                // Both sites stay alive. The current one sits on screen; the other waits just
                // off the right edge and slides in when you swipe from that edge.
                ForEach(Site.allCases) { s in
                    WebViewContainer(webView: store.webView(for: s))
                        .offset(x: offset(for: s, width: geo.size.width))
                        .opacity(isVisible(s) ? 1 : 0)
                        .allowsHitTesting(current == s && store.switchDrag == 0)
                }
                if let s = current, !store.ready.contains(s) {
                    LoadingCover(site: s)
                        .transition(.opacity)
                }
                if current == nil {
                    ChooserView(lastSite: lastSite, onChoose: open, onSettings: { showSettings = true })
                        .transition(.move(edge: .leading).combined(with: .opacity))
                }
            }
        }
        .animation(.easeOut(duration: 0.25), value: current)
        .animation(.easeOut(duration: 0.22), value: store.ready)
        .background(bands.ignoresSafeArea())
        .ignoresSafeArea(.keyboard)
        .onAppear {
            store.preloadAll()
            takeQuickAction()
        }
        .onChange(of: quick.requested) { takeQuickAction() }
        .onChange(of: store.requestedSite) {
            if let site = store.requestedSite {
                store.requestedSite = nil
                open(site)
            }
        }
        .onChange(of: store.switchCommits) { finishSwitch() }
        .onChange(of: store.chooserRequests) { showChooser() }
        .onChange(of: scenePhase) { handlePhase() }
        .sheet(isPresented: $showSettings) {
            SettingsSheet().environmentObject(store)
        }
    }

    // MARK: Layout

    private func offset(for site: Site, width: CGFloat) -> CGFloat {
        guard let c = current else { return 0 }
        return site == c ? store.switchDrag : width + store.switchDrag
    }

    private func isVisible(_ site: Site) -> Bool {
        guard let c = current else { return false }
        if site == c { return store.ready.contains(site) }
        return store.switchDrag != 0
    }

    /// Status-bar and home-indicator areas painted with the page's own top and bottom colours.
    private var bands: some View {
        let launch = Color("LaunchBackground")
        var top = launch
        var bottom = launch
        if let s = current, store.ready.contains(s) {
            let fallback = store.background(for: s)
            let edges = store.edges[s]
            top = edges?.top.map { Color(uiColor: $0) } ?? fallback
            bottom = edges?.bottom.map { Color(uiColor: $0) } ?? fallback
        }
        return VStack(spacing: 0) {
            top
            bottom
        }
    }

    // MARK: Actions

    private func open(_ site: Site) {
        lastSiteRaw = site.rawValue
        store.activate(site)
        current = site
    }

    private func finishSwitch() {
        guard let c = current else { return }
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            open(c.other)
            store.switchDrag = 0
        }
    }

    private func showChooser() {
        store.pauseAll()
        current = nil
    }

    private func takeQuickAction() {
        if let site = quick.requested {
            quick.requested = nil
            open(site)
        }
    }

    private func handlePhase() {
        switch scenePhase {
        case .background:
            backgroundedAt = Date()
        case .active:
            Task { await store.refreshFilters() }
            if let since = backgroundedAt, Date().timeIntervalSince(since) > Self.chooserAfter, !quick.actedRecently {
                showChooser()
            }
            backgroundedAt = nil
        default:
            break
        }
    }
}

/// Hosts a long-lived WKWebView owned by the store.
struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .clear
        attach(to: container)
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        if webView.superview !== uiView { attach(to: uiView) }
    }

    private func attach(to container: UIView) {
        webView.removeFromSuperview()
        webView.frame = container.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(webView)
    }
}
