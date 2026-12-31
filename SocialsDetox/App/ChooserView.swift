import SwiftUI

extension Site {
    /// Each app's own colours.
    var gradient: [Color] {
        switch self {
        case .instagram:
            return [Color(red: 0.47, green: 0.21, blue: 0.75), Color(red: 0.86, green: 0.18, blue: 0.47),
                    Color(red: 0.98, green: 0.55, blue: 0.22)]
        case .youtube:
            return [Color(red: 0.70, green: 0.04, blue: 0.06), Color(red: 0.94, green: 0.17, blue: 0.14)]
        case .facebook:
            return [Color(red: 0.03, green: 0.36, blue: 0.88), Color(red: 0.16, green: 0.53, blue: 0.98)]
        }
    }
}

/// The site's own home-screen icon (loaded from the site), or a plain symbol until it's in.
struct SiteIcon: View {
    let site: Site
    let image: UIImage?
    var size: CGFloat = 64
    var onCard = true

    var body: some View {
        if let image {
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: size * 0.25, style: .continuous))
        } else {
            Image(systemName: site.symbol)
                .font(.system(size: size * 0.44, weight: .semibold))
                .frame(width: size, height: size)
                .background(Color.white.opacity(onCard ? 0.18 : 0.07),
                            in: RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
        }
    }
}

struct ChooserView: View {
    @EnvironmentObject private var store: WebViewStore
    let lastSite: Site
    let onChoose: (Site) -> Void
    let onSettings: () -> Void

    var body: some View {
        ZStack {
            VStack {
                HStack {
                    Text("Socials")
                        .font(.largeTitle.bold())
                    Spacer()
                    Button(action: onSettings) {
                        Image(systemName: "gearshape")
                            .font(.title3)
                            .frame(width: 44, height: 44)
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Settings")
                }
                .padding(.top, 8)

                Spacer(minLength: 0)
            }

            // the three apps in the middle of the screen
            VStack(spacing: 16) {
                ForEach(Site.allCases) { site in
                    SiteCard(site: site, icon: store.icons[site], unread: store.unread[site] ?? 0, highlighted: site == lastSite) {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        onChoose(site)
                    }
                    .contextMenu {
                        Button {
                            store.goHome(site)
                            onChoose(site)
                        } label: {
                            Label("Open home page", systemImage: "house")
                        }
                        Button {
                            store.reload(site)
                            onChoose(site)
                        } label: {
                            Label("Reload and open", systemImage: "arrow.clockwise")
                        }
                    }
                }
            }
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color("LaunchBackground").ignoresSafeArea())
    }
}

struct SiteCard: View {
    let site: Site
    let icon: UIImage?
    var unread = 0
    let highlighted: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 18) {
                SiteIcon(site: site, image: icon)
                    .shadow(color: .black.opacity(0.18), radius: 6, y: 3)
                    .overlay(alignment: .topTrailing) {
                        if unread > 0 {
                            Text(unread > 99 ? "99+" : "\(unread)")
                                .font(.caption.weight(.bold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 6)
                                .frame(minWidth: 22, minHeight: 22)
                                .background(Color.red, in: Capsule())
                                .overlay(Capsule().strokeBorder(Color.white, lineWidth: 1.5))
                                .offset(x: 8, y: -8)
                        }
                    }
                // just the name
                Text(site.title)
                    .font(.title2.weight(.semibold))
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.headline)
                    .opacity(0.6)
            }
            .foregroundStyle(.white)
            .padding(20)
            .frame(maxWidth: .infinity, minHeight: 120)
            .background(
                LinearGradient(colors: site.gradient, startPoint: .topLeading, endPoint: .bottomTrailing),
                in: RoundedRectangle(cornerRadius: 28, style: .continuous)
            )
        }
        .buttonStyle(PressableStyle())
    }
}

struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.7), value: configuration.isPressed)
    }
}

/// Shown only if a site is still loading when you pick it (instead of a blank white page).
struct LoadingCover: View {
    let site: Site

    var body: some View {
        ZStack {
            Color(uiColor: .systemBackground).ignoresSafeArea()
            VStack(spacing: 14) {
                Image(systemName: site.symbol)
                    .font(.system(size: 34, weight: .semibold))
                    .foregroundStyle(.secondary)
                ProgressView()
            }
        }
    }
}

struct SettingsSheet: View {
    @EnvironmentObject private var store: WebViewStore
    @Environment(\.dismiss) private var dismiss
    /// The site under the sheet (nil on the app chooser), for the diagnostics report.
    let current: Site?
    @State private var note: String?
    /// what's in the way of message notifications, if something is
    @State private var alertsNote: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("Home: only people I follow", isOn: $store.prefs.followingOnly)
                    Picker("Home: at most", selection: $store.prefs.feedMax) {
                        Text("No limit").tag(0)
                        Text("20 posts").tag(20)
                        Text("50 posts").tag(50)
                        Text("100 posts").tag(100)
                    }
                    Toggle("Reels from people I follow", isOn: $store.prefs.followedReels)
                    Toggle("Explore grid", isOn: $store.prefs.exploreGrid)
                    Toggle("Message notifications", isOn: Binding(
                        get: { store.prefs.messageAlerts },
                        set: { on in
                            alertsNote = on ? "Telling Instagram… (up to a minute)" : nil
                            Task { alertsNote = await MessageAlerts.shared.set(on) }
                        }))
                } header: {
                    Text("Instagram")
                } footer: {
                    if let alertsNote { Text(alertsNote) }
                }

                Section {
                    Toggle("Autoplay next video", isOn: $store.prefs.autoplayNext)
                    Toggle("Shorts from my subscriptions", isOn: $store.prefs.subscriptionShorts)
                    Toggle("Keep the sound playing when I leave the app", isOn: $store.prefs.pip)
                } header: {
                    Text("YouTube")
                }

                Section {
                    Picker("Home: at most", selection: $store.prefs.fbFeedMax) {
                        Text("No limit").tag(0)
                        Text("20 posts").tag(20)
                        Text("50 posts").tag(50)
                        Text("100 posts").tag(100)
                    }
                } header: {
                    Text("Facebook")
                }

                Section {
                    Toggle("Block ads", isOn: $store.prefs.blockAds)
                    Toggle("Edge-to-edge pages", isOn: $store.prefs.edgeToEdge)
                } header: {
                    Text("All apps")
                }

                Section {
                    ForEach(store.filterWarnings) { warning in
                        NavigationLink {
                            DiagnosticsView(current: current)
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(Site(rawValue: warning.site)?.title ?? warning.site): \(warning.name)")
                                    Text(warning.leak ? "May be getting through" : "May have stopped working")
                                        .font(.footnote)
                                        .foregroundStyle(.secondary)
                                }
                            } icon: {
                                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                            }
                        }
                    }
                    LabeledContent("Filters v\(String(store.filterStatus.version))") {
                        if let problem = store.filterStatus.problem {
                            Text("Check failed: \(problem)").foregroundStyle(.orange)
                        } else {
                            Text(store.filterStatus.checked.map { "Checked \(timeAgo($0))" } ?? "Not checked yet")
                        }
                    }
                    LabeledContent("Ad list") {
                        Text(adListText).foregroundStyle(store.prefs.blockAds && (store.adList.isOld || !store.adList.ready) ? Color.orange : Color.secondary)
                    }
                    Button {
                        Task { note = await store.refreshFilters(force: true) }
                    } label: {
                        Label("Check for filter updates", systemImage: "arrow.down.circle")
                    }
                    NavigationLink {
                        DiagnosticsView(current: current)
                    } label: {
                        Label("Diagnostics", systemImage: "ladybug")
                    }
                } header: {
                    Text("Filters")
                } footer: {
                    if let note { Text(note) }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    /// The ad list comes with each build: its age says whether Socials itself needs an update.
    private var adListText: String {
        if !store.prefs.blockAds { return "Off" }
        if !store.adList.ready { return "Not loaded" }
        guard let date = store.adList.date else { return "From an older build" }
        let days = Int(max(0, Date().timeIntervalSince(date)) / (24 * 3600))
        if days == 0 { return "From today" }
        let age = days == 1 ? "1 day old" : "\(days) days old"
        return store.adList.isOld ? age + ": update in TestFlight" : age
    }
}

/// Settings → Diagnostics: the reports to paste to Claude (the dock's ladybug moved here in
/// build 331). The diagnostics report is about the site under the sheet.
struct DiagnosticsView: View {
    @EnvironmentObject private var store: WebViewStore
    let current: Site?
    @State private var note: String?

    var body: some View {
        Form {
            Section {
                Button {
                    let site = current
                    Task { note = await store.copyDiagnostics(current: site) }
                } label: {
                    Label("Copy diagnostics", systemImage: "ladybug")
                }
                Button {
                    Task {
                        await store.copyVideoLog()
                        note = "Video log copied"
                    }
                } label: {
                    Label("Copy YouTube video log", systemImage: "play.rectangle.on.rectangle")
                }
                Button {
                    if let report = CrashReports.shared.lastReport {
                        UIPasteboard.general.string = report
                        note = "Crash report copied"
                    } else {
                        note = "No crash report yet"
                    }
                } label: {
                    Label("Copy last crash report", systemImage: "exclamationmark.triangle")
                }
                ForEach(Site.allCases) { site in
                    Button {
                        Task { note = await store.copyOutline(site) }
                    } label: {
                        Label("Copy \(site.title) page outline", systemImage: "doc.on.clipboard")
                    }
                }
            } footer: {
                if let note { Text(note) }
            }
        }
        .navigationTitle("Diagnostics")
        .navigationBarTitleDisplayMode(.inline)
    }
}
