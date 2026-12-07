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
        ZStack {
            // Both sites stay alive behind the chooser, so they're already loaded when you pick one.
            ForEach(Site.allCases) { s in
                WebViewContainer(webView: store.webView(for: s))
                    .opacity(current == s && store.ready.contains(s) ? 1 : 0)
                    .allowsHitTesting(current == s)
            }
            if let s = current, !store.ready.contains(s) {
                LoadingCover(site: s, progress: store.progress[s] ?? 0)
                    .transition(.opacity)
            }
            if current == nil {
                ChooserView(lastSite: lastSite, onChoose: open, onSettings: { showSettings = true })
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.18), value: current)
        .animation(.easeOut(duration: 0.22), value: store.ready)
        .background(background.ignoresSafeArea())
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
        .onChange(of: store.chooserRequests) { showChooser() }
        .onChange(of: scenePhase) { handlePhase() }
        .sheet(isPresented: $showSettings) {
            SettingsSheet().environmentObject(store)
        }
    }

    private var background: Color {
        if let s = current, store.ready.contains(s) { return store.background(for: s) }
        return Color("LaunchBackground")
    }

    private func open(_ site: Site) {
        lastSiteRaw = site.rawValue
        store.activate(site)
        current = site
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
