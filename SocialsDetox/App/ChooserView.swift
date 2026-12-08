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

                Text("Anywhere in Socials, swipe in from the right edge\nto switch apps or open Settings.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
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
                // just the name (Yali: no explanations needed)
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

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("Home: only people I follow", isOn: $store.prefs.followingOnly)
                    Toggle("Reels from people I follow", isOn: $store.prefs.followedReels)
                    Toggle("Explore grid", isOn: $store.prefs.exploreGrid)
                } header: {
                    Text("Instagram")
                } footer: {
                    Text("Home is Instagram's normal feed with stories, ending when you're caught up. \"Only people I follow\" opens the Following feed instead (newest first, no stories row: a Stories button opens them).")
                }

                Section {
                    Toggle("Shorts from my subscriptions", isOn: $store.prefs.subscriptionShorts)
                    Toggle("Keep the sound playing when I leave the app", isOn: $store.prefs.pip)
                } header: {
                    Text("YouTube")
                } footer: {
                    Text("Sound only, for music and the like: no floating video. Opening another site in Socials pauses it.")
                }

                Section {
                    Toggle("Block ads", isOn: $store.prefs.blockAds)
                    Toggle("Edge-to-edge pages", isOn: $store.prefs.edgeToEdge)
                } header: {
                    Text("All apps")
                } footer: {
                    Text("Ad blocking uses EasyList and EasyPrivacy, the lists behind AdBlock, plus YouTube video-ad skipping. Edge-to-edge runs pages under the home bar, stretching each site's bottom bar to the screen edge; turn it off to get a plain coloured strip instead. Pages never go under the clock: that strip takes the page's own top colour.")
                }

                Section {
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
                    Text("Filters v\(store.filters.version) (\(store.filters.source))."
                         + (note.map { "\n\n\($0)" } ?? ""))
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
}

/// Settings → Diagnostics: every report for pasting to Claude when something's off (the dock's
/// ladybug moved here in build 331).
struct DiagnosticsView: View {
    @EnvironmentObject private var store: WebViewStore
    let current: Site?
    @State private var reportNote: String?
    @State private var note: String?

    private var reportTitle: String {
        if let site = current { return "Copy diagnostics: \(site.title)" }
        return "Copy diagnostics"
    }

    var body: some View {
        Form {
            Section {
                Button {
                    let site = current
                    Task { reportNote = await store.copyDiagnostics(current: site) }
                } label: {
                    Label(reportTitle, systemImage: "ladybug")
                }
            } footer: {
                Text("A report on the screen under Settings: sizes, colours, the feed end, the mini player. Open Settings from the dock on the screen that's off, then copy."
                     + (reportNote.map { "\n\n\($0)" } ?? ""))
            }

            Section {
                Button {
                    Task {
                        await store.copyVideoLog()
                        note = "YouTube video log copied. Paste it to Claude."
                    }
                } label: {
                    Label("Copy YouTube video log", systemImage: "play.rectangle.on.rectangle")
                }
                Button {
                    if let report = CrashReports.shared.lastReport {
                        UIPasteboard.general.string = report
                        note = "Crash report copied. Paste it to Claude."
                    } else {
                        note = "No crash report yet. iOS hands one over the next time Socials opens after a crash."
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
                Text("If something isn't filtered, open that page, come back here, copy its outline and paste it to Claude."
                     + (note.map { "\n\n\($0)" } ?? ""))
            }
        }
        .navigationTitle("Diagnostics")
        .navigationBarTitleDisplayMode(.inline)
    }
}
