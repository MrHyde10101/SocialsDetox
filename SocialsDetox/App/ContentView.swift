import SwiftUI
import WebKit

struct ContentView: View {
    @EnvironmentObject private var store: WebViewStore
    @ObservedObject private var quick = QuickActions.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("site") private var lastSiteRaw: String = Site.instagram.rawValue
    @State private var current: Site?          // nil = chooser (only at a fresh launch)
    @State private var showSettings = false

    private var lastSite: Site { Site(rawValue: lastSiteRaw) ?? .instagram }
    private var edgeToEdge: Bool { store.prefs.edgeToEdge }

    var body: some View {
        GeometryReader { _ in
            ZStack(alignment: .top) {
                // Every site stays alive in the background, so each keeps its place.
                ForEach(Site.allCases) { s in
                    // app-like pages (e.g. Instagram messages) stay inside the safe area
                    WebViewContainer(webView: store.webView(for: s))
                        .ignoresSafeArea(.container, edges: edgeToEdge && !store.fitSafeArea.contains(s) ? [.top, .bottom] : [])
                        .opacity(current == s && store.ready.contains(s) ? 1 : 0)
                        .allowsHitTesting(current == s)
                }

                // Behind the clock: the page's own header colour, so nothing scrolls under the
                // status bar (Facebook posts showed through) and a dark header (YouTube's video
                // page) has no white strip above it.
                if let s = current, edgeToEdge, !store.fitSafeArea.contains(s), let top = topColor {
                    StatusBarStrip(color: Color(uiColor: top))
                }

                if current == .youtube, store.mini != nil {
                    MiniPlayerView()
                        .transition(.scale(scale: 0.6, anchor: .bottomTrailing).combined(with: .opacity))
                }

                if let s = current, !store.ready.contains(s) {
                    LoadingCover(site: s)
                        .transition(.opacity)
                }
                if current == nil {
                    ChooserView(lastSite: lastSite, onChoose: open, onSettings: { showSettings = true })
                        .transition(.opacity)
                }
            }
        }
        .overlay {
            if store.dock.progress > 0 {
                DockOverlay(current: current)
            }
        }
        .animation(.easeOut(duration: 0.22), value: current)
        .animation(.easeOut(duration: 0.22), value: store.ready)
        .background(bands.ignoresSafeArea())
        // a dark header in light mode gets a white clock and battery (and the reverse); the pages
        // themselves stay in the phone's own mode
        .preferredColorScheme(statusScheme)
        .background(SceneFinder { scene in store.followSystemStyle(of: scene) })
        .onChange(of: colorScheme) { store.refreshPageStyle() }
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
        .onChange(of: store.dockPick) {
            guard let item = store.dockPick else { return }
            store.dockPick = nil
            switch item {
            case .site(let site): open(site)
            case .settings: showSettings = true
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active { Task { await store.refreshFilters() } }
        }
        // back after a long time away: start over at the chooser, like a fresh open
        .onChange(of: store.freshStart) {
            showSettings = false
            current = nil
        }
        // links handed to the app (socials://open?url=…) open in the right site
        .onOpenURL { url in
            store.openExternal(url)
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet().environmentObject(store)
        }
    }

    /// The page's colour at its very top (its header), for the strip behind the clock.
    private var topColor: UIColor? {
        guard let s = current, store.ready.contains(s) else { return nil }
        return store.edges[s]?.top
    }

    private var statusScheme: ColorScheme? {
        guard let top = topColor, store.systemStyle != .unspecified else { return nil }
        let darkTop = top.luminance < 0.5
        let systemDark = store.systemStyle == .dark
        if darkTop == systemDark { return nil }
        return darkTop ? .dark : .light
    }

    /// Colour behind the status bar / home indicator (used when edge-to-edge is off, and at the bottom).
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

    private func open(_ site: Site) {
        lastSiteRaw = site.rawValue
        store.activate(site)
        current = site
    }

    private func takeQuickAction() {
        if let site = quick.requested {
            quick.requested = nil
            open(site)
        }
    }
}

/// The strip of colour behind the status bar.
private struct StatusBarStrip: View {
    let color: Color

    var body: some View {
        GeometryReader { geo in
            color.frame(height: geo.safeAreaInsets.top)
        }
        .ignoresSafeArea(edges: .top)
        .allowsHitTesting(false)
    }
}

/// Hands over the window scene once the view is on screen (for following light/dark mode).
private struct SceneFinder: UIViewRepresentable {
    let found: @MainActor (UIWindowScene) -> Void

    func makeUIView(context: Context) -> FinderView {
        let view = FinderView()
        view.found = found
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ uiView: FinderView, context: Context) {}

    final class FinderView: UIView {
        var found: (@MainActor (UIWindowScene) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard let scene = window?.windowScene, let found else { return }
            self.found = nil
            Task { @MainActor in found(scene) }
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
        // a web view that moved elsewhere (YouTube video ↔ mini player) leaves this container
        for old in container.subviews where old !== webView { old.removeFromSuperview() }
        webView.removeFromSuperview()
        webView.frame = container.bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(webView)
    }
}

/// Floating YouTube mini player: drag to move, tap to make it big again, X to close.
struct MiniPlayerView: View {
    @EnvironmentObject private var store: WebViewStore
    @AppStorage("miniOnLeft") private var onLeft = false
    @AppStorage("miniY") private var savedY: Double = -1
    @State private var drag: CGSize = .zero

    var body: some View {
        GeometryReader { geo in
            let width = min(geo.size.width * 0.48, 240)
            let height = width * 9 / 16
            let defaultY = geo.size.height - height / 2 - 72
            let baseY = savedY < 0 ? defaultY : min(max(savedY, height / 2 + 8), geo.size.height - height / 2 - 8)
            let baseX = onLeft ? width / 2 + 12 : geo.size.width - width / 2 - 12

            Group {
                if let view = store.miniDisplayView {
                    WebViewContainer(webView: view)
                } else {
                    Color.black
                }
            }
                .frame(width: width, height: height)
                .background(Color.black)
                .overlay {
                    if store.mini?.started != true {
                        ZStack {
                            Color.black
                            ProgressView().tint(.white)
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(alignment: .topTrailing) {
                    MiniButton(symbol: "xmark") { store.closeMini() }
                }
                .overlay(alignment: .bottomLeading) {
                    MiniButton(symbol: store.mini?.paused == true ? "play.fill" : "pause.fill") {
                        store.toggleMiniPlayback()
                    }
                }
                .overlay(alignment: .topLeading) {
                    MiniButton(symbol: "pip.enter") { store.miniPictureInPicture() }
                }
                .shadow(color: .black.opacity(0.35), radius: 12, y: 6)
                .contentShape(Rectangle())
                .onTapGesture { store.expandMini() }
                .gesture(
                    // measured on the screen, not on the player itself (which moves with the finger:
                    // that made it jump around)
                    DragGesture(minimumDistance: 6, coordinateSpace: .global)
                        .onChanged { drag = $0.translation }
                        .onEnded { value in
                            let endX = baseX + value.translation.width
                            onLeft = endX < geo.size.width / 2
                            savedY = Double(baseY + value.translation.height)
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { drag = .zero }
                        }
                )
                .position(x: baseX + drag.width, y: baseY + drag.height)
        }
        // while its video floats in Picture in Picture, only the floating window shows
        .opacity(store.mini?.floating == true ? 0 : 1)
        .allowsHitTesting(store.mini?.floating != true)
    }
}

private struct MiniButton: View {
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 28, height: 28)
                .background(Color.black.opacity(0.55), in: Circle())
                .padding(6)
        }
        .buttonStyle(.plain)
    }
}
