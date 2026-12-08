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
                    // Pages never run under the clock and Dynamic Island: a site's bar pinned to the
                    // top (Instagram's search, YouTube's player) sat behind it (Yali, build 251). The
                    // strip there takes the page's top colour. At the bottom, edge-to-edge pages run
                    // under the home bar; app-like pages (Instagram messages) stay inside the safe area.
                    let owner = store
                    WebViewContainer(webView: store.webView(for: s), owns: { [weak owner] view in
                        owner?.webView(for: s) === view
                    })
                        .ignoresSafeArea(.container, edges: edgeToEdge && !store.fitSafeArea.contains(s) ? [.bottom] : [])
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
        // a dark header in light mode (YouTube's video page) would put a black clock on a dark strip:
        // the clock hides there instead. (Switching the app's light/dark mode to recolour the clock,
        // builds 191–201, could feed back into the pages' colours and froze the app.)
        .statusBarHidden(clockClashes)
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

    private var clockClashes: Bool {
        guard let s = current, edgeToEdge, !store.fitSafeArea.contains(s), let top = topColor else { return false }
        return (top.luminance < 0.5) != (colorScheme == .dark)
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

/// Hosts a long-lived WKWebView owned by the store.
/// A web view moves between places (the YouTube video page ↔ the mini player). A place takes it
/// only while the store still says it belongs there: the mini player, still animating away after
/// "make it big again", used to take the video page back and drop it when it vanished (the sound
/// went on over a white screen).
struct WebViewContainer: UIViewRepresentable {
    let webView: WKWebView
    let owns: (WKWebView) -> Bool

    func makeUIView(context: Context) -> UIView {
        let container = UIView()
        container.backgroundColor = .clear
        if owns(webView) { attach(to: container) }
        return container
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        if webView.superview !== uiView, owns(webView) { attach(to: uiView) }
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
                    let owner = store
                    WebViewContainer(webView: view, owns: { [weak owner] view in
                        owner?.miniDisplayView === view
                    })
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
                .shadow(color: .black.opacity(0.35), radius: 12, y: 6)
                .contentShape(Rectangle())
                .onTapGesture { store.expandMini() }
                .gesture(
                    // measured on the screen, not on the player itself (which moves with the finger:
                    // that made it jump around)
                    DragGesture(minimumDistance: 6, coordinateSpace: .global)
                        .onChanged { drag = $0.translation }
                        .onEnded { value in
                            // thrown down: the mini player closes. A quick enough flick downwards does it from
                            // anywhere on the screen; a slow drag has to take it past the bottom edge.
                            let landing = baseY + value.predictedEndTranslation.height
                            let down = value.translation.height, across = abs(value.translation.width)
                            let speed = value.velocity.height
                            let flicked = down > 24 && speed > 600 && speed > abs(value.velocity.width) * 1.2
                            let pastEdge = down > 20 && landing - height / 2 > geo.size.height - 24
                            if (flicked || pastEdge) && down > across * 0.6 {
                                withAnimation(.easeIn(duration: 0.18)) {
                                    drag = CGSize(width: value.translation.width, height: geo.size.height - baseY + height)
                                }
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
                                    store.closeMini()
                                    drag = .zero
                                }
                                return
                            }
                            let endX = baseX + value.translation.width
                            onLeft = endX < geo.size.width / 2
                            savedY = Double(baseY + value.translation.height)
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { drag = .zero }
                        }
                )
                .position(x: baseX + drag.width, y: baseY + drag.height)
        }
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
