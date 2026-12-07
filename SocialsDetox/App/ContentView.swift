import SwiftUI
import WebKit

struct ContentView: View {
    @EnvironmentObject private var store: WebViewStore
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("site") private var siteRaw: String = Site.instagram.rawValue
    @AppStorage("switcherY") private var switcherY: Double = 0.55
    @State private var showSheet = false
    @State private var dragY: CGFloat?

    private var site: Site { Site(rawValue: siteRaw) ?? .instagram }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                ForEach(Site.allCases) { s in
                    WebViewContainer(webView: store.webView(for: s))
                        .opacity(s == site ? 1 : 0)
                        .allowsHitTesting(s == site)
                }
                switcher(in: geo.size)
            }
            .coordinateSpace(.named("root"))
        }
        .background(store.background(for: site).ignoresSafeArea())
        .ignoresSafeArea(.keyboard)
        .onAppear { store.activate(site) }
        .onChange(of: siteRaw) { store.activate(site) }
        .onChange(of: store.requestedSite) {
            if let requested = store.requestedSite {
                siteRaw = requested.rawValue
                store.requestedSite = nil
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active { Task { await store.refreshFilters() } }
        }
        .sheet(isPresented: $showSheet) {
            DetoxSheet(site: site).environmentObject(store)
        }
    }

    /// Small floating button: tap = switch app, long-press = menu, drag = move it up/down.
    private func switcher(in size: CGSize) -> some View {
        let y = dragY ?? CGFloat(switcherY) * size.height
        return Image(systemName: site.other.symbol)
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(.primary)
            .frame(width: 44, height: 44)
            .background(.ultraThinMaterial, in: Circle())
            .overlay(Circle().strokeBorder(Color.white.opacity(0.25), lineWidth: 0.5))
            .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
            .opacity(0.9)
            .contentShape(Circle())
            .onTapGesture { switchSite() }
            .onLongPressGesture(minimumDuration: 0.45) {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                showSheet = true
            }
            .simultaneousGesture(
                DragGesture(minimumDistance: 12, coordinateSpace: .named("root"))
                    .onChanged { value in
                        dragY = min(max(value.location.y, 70), size.height - 70)
                    }
                    .onEnded { _ in
                        if let d = dragY, size.height > 0 { switcherY = Double(d / size.height) }
                        dragY = nil
                    }
            )
            .position(x: size.width - 30, y: y)
    }

    private func switchSite() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        siteRaw = site.other.rawValue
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

struct DetoxSheet: View {
    @EnvironmentObject private var store: WebViewStore
    @Environment(\.dismiss) private var dismiss
    let site: Site
    @State private var note: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button {
                        store.goHome(site)
                        dismiss()
                    } label: {
                        Label("\(site.title) home", systemImage: "house")
                    }
                    Button {
                        store.reload(site)
                        dismiss()
                    } label: {
                        Label("Reload page", systemImage: "arrow.clockwise")
                    }
                }

                Section("Instagram") {
                    Toggle("Reels from people I follow", isOn: $store.prefs.followedReels)
                    Toggle("Explore grid", isOn: $store.prefs.exploreGrid)
                }

                Section("YouTube") {
                    Toggle("Shorts from my subscriptions", isOn: $store.prefs.subscriptionShorts)
                }

                Section {
                    Button {
                        Task { note = await store.refreshFilters(force: true) }
                    } label: {
                        Label("Check for filter updates", systemImage: "arrow.down.circle")
                    }
                    Button {
                        Task { note = await store.filterStatus(site) }
                    } label: {
                        Label("Filter status on this page", systemImage: "info.circle")
                    }
                    Button {
                        Task {
                            await store.copyOutline(site)
                            note = "Page outline copied. Paste it to Claude if something isn't filtered right."
                        }
                    } label: {
                        Label("Copy page outline for Claude", systemImage: "doc.on.clipboard")
                    }
                } header: {
                    Text("Filters")
                } footer: {
                    Text("Filters v\(store.filters.version) (\(store.filters.source))" + (note.map { "\n\($0)" } ?? ""))
                }
            }
            .navigationTitle("Socials Detox")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
