import SwiftUI
import WebKit

struct ContentView: View {
    @EnvironmentObject private var store: WebViewStore
    @ObservedObject private var quick = QuickActions.shared
    @ObservedObject private var push = PushCenter.shared
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage("site") private var lastSiteRaw: String = Site.instagram.rawValue
    @State private var current: Site?          // nil = chooser (only at a fresh launch)
    /// The launch's name, kept by iOS with the window: still there when iOS closed the app by itself
    /// in the background, gone once you close it in the app switcher (then sound starts off again).
    @SceneStorage("launch") private var launchName = ""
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
                    // A site resting (Instagram or Facebook, a while after you left it) is out of the
                    // window: WebKit suspends it until it's opened again (build 451).
                    let owner = store
                    WebViewContainer(webView: store.webView(for: s), behind: store.webViewBehind(for: s), resting: store.isResting(s), owns: { [weak owner] view in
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

                // the loading cover until a site's first page is in, and over any page that's
                // loading with nothing drawn yet; the loading bar under the clock (since 611)
                // (not while a video opens: its picture is up, over the page you were on)
                if let s = current, s != .youtube || store.opening == nil {
                    PageLoadingView(loading: store.loading, site: s, ready: store.ready.contains(s))
                }

                // a tapped YouTube video on its way up over the page (since 731)
                if current == .youtube, let video = store.opening {
                    VideoOpeningView(video: video)
                        .transition(.asymmetric(insertion: .move(edge: .bottom), removal: .opacity))
                        .zIndex(1)
                }

                if current == .youtube, store.mini != nil {
                    MiniPlayerView()
                        .transition(.scale(scale: 0.6, anchor: .bottomTrailing).combined(with: .opacity))
                        .zIndex(2)
                }

                if current == nil {
                    ChooserView(lastSite: lastSite, onChoose: open, onSettings: { showSettings = true })
                        .transition(.opacity)
                        .zIndex(3)
                }
            }
            // Instagram's comments over the feed (since 541): the video above keeps playing
            // (only when no sheet replaced it: another post's comments opened in its place)
            .sheet(item: $store.comments, onDismiss: { if store.comments == nil { store.closeComments() } }) { sheet in
                CommentsSheetView(sheet: sheet).environmentObject(store)
            }
        }
        .overlay {
            if store.dock.progress > 0 {
                DockOverlay(current: current)
            }
        }
        .overlay(alignment: .top) {
            if let message = store.toast {
                Text(message)
                    .font(.subheadline.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.regularMaterial, in: Capsule())
                    .shadow(color: .black.opacity(0.2), radius: 10, y: 3)
                    .padding(.top, 8)
                    .padding(.horizontal, 20)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .allowsHitTesting(false)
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
            // before any page loads: is this the launch you left, or a new one?
            if launchName.isEmpty { launchName = store.launchID } else { store.continueLaunch(launchName) }
            // the site you'll most likely open loads first (a quick action's, or the last one used)
            store.preloadAll(first: quick.requested ?? (push.link == nil ? lastSite : .instagram))
            takeQuickAction()
            takeNotification()
        }
        .onChange(of: quick.requested) { takeQuickAction() }
        .onChange(of: push.link) { takeNotification() }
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
            // the site under the sheet, for Settings → Diagnostics → Copy diagnostics
            SettingsSheet(current: current).environmentObject(store)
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

    /// A notification you tapped: its chat, in Instagram.
    private func takeNotification() {
        guard let url = push.link else { return }
        push.link = nil
        showSettings = false
        if store.comments != nil { store.closeComments() }
        store.openExternal(MessageAlerts.shared.address(for: url, push.hint))
    }

    private func takeQuickAction() {
        if let site = quick.requested {
            quick.requested = nil
            open(site)
        }
    }
}

/// Instagram's comments in a sheet over the feed (since 541, Yali: "keep watching videos ... while
/// opening the comments ... the comment window opening above the video"). It starts just under the
/// post's photo or video (which stays in view and keeps playing) and can be dragged up to the whole
/// screen or down to close it. At its first height the feed above isn't dimmed and still takes
/// touches (pause, sound).
struct CommentsSheetView: View {
    @EnvironmentObject private var store: WebViewStore
    let sheet: WebViewStore.CommentsSheet
    @State private var detent: PresentationDetent

    init(sheet: WebViewStore.CommentsSheet) {
        self.sheet = sheet
        _detent = State(initialValue: .fraction(sheet.fraction))
    }

    var body: some View {
        let owner = store
        Group {
            if let view = store.commentsView {
                WebViewContainer(webView: view, owns: { [weak owner] v in owner?.commentsView === v })
                    .ignoresSafeArea(.container, edges: .bottom)
            } else {
                Color.clear
            }
        }
        // where the sheet's top is, as it opens, moves and is dragged: the feed page closes the
        // sheet once the post is scrolled out of the room above it (since 561)
        .background(
            GeometryReader { geo in
                Color.clear.onChange(of: geo.frame(in: .global).minY, initial: true) { _, top in
                    store.commentsSheetMoved(top: top)
                }
            }
        )
        .presentationDetents([.fraction(sheet.fraction), .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .presentationBackgroundInteraction(.enabled(upThrough: .fraction(sheet.fraction)))
        .presentationCornerRadius(18)
    }
}

/// While a page has nothing to show: the loading cover (the site's symbol and a spinner) instead of
/// a white page, until a site's first page is in and whenever a page loads with nothing drawn yet
/// (Yali on 601: on a slow connection a page was "just white"). A thin bar in the site's colours
/// under the clock shows how far a page load has got, like Safari's. Over a page that's already up,
/// neither takes touches (pull to refresh and the dock still work). Since 611.
struct PageLoadingView: View {
    @ObservedObject var loading: PageLoading
    let site: Site
    let ready: Bool

    var body: some View {
        let covered = !ready || loading.blank.contains(site)
        ZStack(alignment: .top) {
            if covered {
                LoadingCover(site: site)
                    .transition(.opacity)
            }
            if let progress = loading.progress[site] {
                LoadingBar(site: site, progress: progress)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .allowsHitTesting(!ready)
        .animation(.easeOut(duration: 0.22), value: covered)
        .animation(.easeOut(duration: 0.25), value: loading.progress[site])
    }
}

/// A YouTube video you tapped, sliding up over the page it was on, as in YouTube's app: its picture
/// and title where its page will have them, until that page has drawn (a second or two). It follows
/// a finger pulling it down: let go past 70 pt and it goes to the mini player, where the video
/// starts. A swipe in from the left edge closes it. Since 731.
struct VideoOpeningView: View {
    @EnvironmentObject private var store: WebViewStore
    @Environment(\.colorScheme) private var colorScheme
    let video: WebViewStore.VideoOpening
    @State private var pull: CGFloat = 0

    private static let dark = Color(red: 15 / 255, green: 15 / 255, blue: 15 / 255)

    var body: some View {
        GeometryReader { geo in
            VStack(alignment: .leading, spacing: 0) {
                Self.dark.frame(height: 48)          // YouTube's top bar
                ZStack {
                    Color.black
                    if let image = video.image {
                        AsyncImage(url: image) { picture in
                            picture.resizable().scaledToFill()
                        } placeholder: {
                            Color.black
                        }
                    }
                    ProgressView()
                        .controlSize(.large)
                        .tint(.white)
                        .shadow(color: .black.opacity(0.5), radius: 6)
                }
                .frame(width: geo.size.width, height: geo.size.width * 9 / 16)
                .clipped()
                if !video.title.isEmpty {
                    Text(video.title)
                        .font(.system(size: 18, weight: .bold))
                        .lineLimit(2)
                        .padding(.horizontal, 12)
                        .padding(.top, 12)
                }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(colorScheme == .dark ? Self.dark : Color.white)
            .contentShape(Rectangle())
            .offset(y: pull)
            .gesture(
                DragGesture(minimumDistance: 8, coordinateSpace: .global)
                    .onChanged { value in
                        pull = value.startLocation.x < 24 ? 0 : max(0, value.translation.height)
                    }
                    .onEnded { value in
                        let across = value.translation.width, down = value.translation.height
                        if value.startLocation.x < 24, across > 60, across > abs(down) {
                            store.closeVideo("while it was loading")
                        } else if down > 70, down > abs(across) {
                            store.minimizeOpening()
                        } else {
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) { pull = 0 }
                        }
                    }
            )
        }
        .ignoresSafeArea(.container, edges: .bottom)
    }
}

private struct LoadingBar: View {
    let site: Site
    let progress: Double

    var body: some View {
        GeometryReader { geo in
            LinearGradient(colors: site.gradient, startPoint: .leading, endPoint: .trailing)
                .frame(width: max(0, geo.size.width * progress), height: 2.5)
                .clipShape(Capsule())
        }
        .frame(height: 2.5)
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
    /// A YouTube video's page, loading behind the page it was tapped on (since 731).
    var behind: WKWebView? = nil
    /// Set for the mini player: the page keeps a phone-wide layout and is drawn scaled down.
    var designWidth: CGFloat? = nil
    /// Out of the window for now: a site you're not using, put to rest (WebKit suspends a web view
    /// that isn't in a window). It keeps its page and its place, and comes back as it was.
    var resting = false
    let owns: (WKWebView) -> Bool

    func makeUIView(context: Context) -> WebHostView {
        let host = WebHostView()
        host.backgroundColor = .clear
        host.designWidth = designWidth
        if !resting, owns(webView) { host.attach(webView, behind: behind) }
        return host
    }

    func updateUIView(_ host: WebHostView, context: Context) {
        if host.designWidth != designWidth {
            host.designWidth = designWidth
            host.setNeedsLayout()
        }
        if resting {
            if webView.superview === host { webView.removeFromSuperview() }
        } else if webView.superview !== host || host.behind !== behind, owns(webView) {
            host.attach(webView, behind: behind)
        }
    }
}

/// The view a web view sits in. Normally the web view simply fills it. With a design width (the
/// mini player), the web view keeps that width, a normal phone's, with the holder's shape, and is
/// drawn scaled down to fit: the page never lays itself out at the mini player's tiny size. (Up to
/// build 291 the page was resized to about 190 x 107 points, and the video never filled it: a black
/// band at the top, through four tries at fixing it from inside the page.)
final class WebHostView: UIView {
    var designWidth: CGFloat?
    private(set) weak var behind: WKWebView?

    func attach(_ webView: WKWebView, behind: WKWebView? = nil) {
        // a web view that moved elsewhere (YouTube video ↔ mini player) leaves this holder
        for old in subviews where old !== webView && old !== behind { old.removeFromSuperview() }
        self.behind = behind
        if let behind, behind.superview !== self {
            behind.removeFromSuperview()
            behind.transform = .identity
            insertSubview(behind, at: 0)
            place(behind)
        }
        if webView.superview !== self {
            webView.removeFromSuperview()
            webView.transform = .identity
            addSubview(webView)
        }
        bringSubviewToFront(webView)
        place(webView)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for case let web as WKWebView in subviews { place(web) }
    }

    private func place(_ web: WKWebView) {
        guard bounds.width > 0, bounds.height > 0 else { return }
        if let width = designWidth, width > bounds.width {
            let scale = bounds.width / width
            let size = CGSize(width: width, height: bounds.height / scale)
            web.autoresizingMask = []
            if web.bounds.size != size { web.bounds = CGRect(origin: .zero, size: size) }
            web.center = CGPoint(x: bounds.midX, y: bounds.midY)
            let transform = CGAffineTransform(scaleX: scale, y: scale)
            if web.transform != transform { web.transform = transform }
        } else {
            if web.transform != .identity { web.transform = .identity }
            if web.frame != bounds { web.frame = bounds }
            web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        }
    }
}

/// Floating YouTube mini player: drag to move, tap to make it big again, X to close.
struct MiniPlayerView: View {
    @EnvironmentObject private var store: WebViewStore
    @AppStorage("miniOnLeft") private var onLeft = false
    @AppStorage("miniY") private var savedY: Double = -1
    @State private var drag: CGSize = .zero
    /// A finger is dragging the player. SwiftUI puts this back when the drag is over, also when iOS
    /// took the touch away: then onEnded isn't called (dragOpen is still true), and up to build 651
    /// the player stayed where the finger had got to, maybe off the screen, still playing.
    @GestureState private var dragging = false
    @State private var dragOpen = false

    /// Off the bottom of the screen, then closed.
    private func throwOut(to end: CGSize, _ why: String) {
        withAnimation(.easeIn(duration: 0.18)) { drag = end }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18) {
            store.closeMini(why)
            drag = .zero
        }
    }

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
                    // the page is laid out at the screen's width and drawn scaled down (see WebHostView)
                    WebViewContainer(webView: view, designWidth: max(geo.size.width, 320), owns: { [weak owner] view in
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
                    MiniButton(symbol: "xmark") { store.closeMini("its X") }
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
                        .updating($dragging) { _, state, _ in state = true }
                        .onChanged { value in
                            if !dragOpen { dragOpen = true }
                            drag = value.translation
                        }
                        .onEnded { value in
                            dragOpen = false
                            // Thrown down from the bottom third of the screen, or dragged past the bottom
                            // edge: the mini player closes. Thrown down from higher up, it lands at the
                            // bottom (Yali, Dec 8).
                            let landing = baseY + value.predictedEndTranslation.height
                            let down = value.translation.height, across = abs(value.translation.width)
                            let speed = value.velocity.height
                            let flicked = down > 24 && speed > 600 && speed > abs(value.velocity.width) * 1.2 && down > across * 0.6
                            let fromLow = baseY > geo.size.height * 2 / 3
                            // past the edge: from the bottom third, where it would land; from higher up,
                            // only if your finger took it right down to the edge (a throw lands it at the bottom)
                            let pastEdge = down > 20 && down > across * 0.6 &&
                                (fromLow ? landing - height / 2 > geo.size.height - 24 : baseY + down > geo.size.height - 40)
                            if (flicked && fromLow) || pastEdge {
                                throwOut(to: CGSize(width: value.translation.width, height: geo.size.height - baseY + height), "thrown down")
                                return
                            }
                            if flicked {
                                // to the bottom, on the side it was thrown towards
                                let left = baseX + value.predictedEndTranslation.width < geo.size.width / 2
                                withAnimation(.spring(response: 0.38, dampingFraction: 0.82)) {
                                    onLeft = left
                                    savedY = Double(defaultY)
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
                .onChange(of: dragging) { _, now in
                    guard !now else { return }
                    // after onEnded, if there is one
                    DispatchQueue.main.async {
                        guard dragOpen else { return }
                        dragOpen = false
                        if drag.height > 20, baseY + drag.height > geo.size.height - 40 {
                            // it had got to the bottom edge: closed, as when let go there
                            throwOut(to: CGSize(width: drag.width, height: geo.size.height - baseY + height), "thrown down, the touch was cut short")
                        } else {
                            store.miniDragCut()
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { drag = .zero }
                        }
                    }
                }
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
