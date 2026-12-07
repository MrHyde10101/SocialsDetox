import SwiftUI

extension Site {
    var subtitle: String {
        switch self {
        case .instagram: return "Feed, stories and messages"
        case .youtube: return "Videos and subscriptions"
        case .facebook: return "Friends, groups and messages"
        }
    }

    /// The app's own palette (no brand colours).
    var gradient: [Color] {
        switch self {
        case .instagram:
            return [Color(red: 0.10, green: 0.19, blue: 0.28), Color(red: 0.20, green: 0.42, blue: 0.45)]
        case .youtube:
            return [Color(red: 0.16, green: 0.33, blue: 0.33), Color(red: 0.27, green: 0.52, blue: 0.43)]
        case .facebook:
            return [Color(red: 0.20, green: 0.20, blue: 0.36), Color(red: 0.34, green: 0.36, blue: 0.56)]
        }
    }
}

struct ChooserView: View {
    @EnvironmentObject private var store: WebViewStore
    let lastSite: Site
    let onChoose: (Site) -> Void
    let onSettings: () -> Void

    var body: some View {
        VStack(spacing: 16) {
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

            ForEach(Site.allCases) { site in
                SiteCard(site: site, highlighted: site == lastSite) {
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

            Spacer(minLength: 0)

            Text("Anywhere in Socials, swipe in from the right edge\nto switch apps or open Settings.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color("LaunchBackground").ignoresSafeArea())
    }
}

struct SiteCard: View {
    let site: Site
    let highlighted: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 18) {
                Image(systemName: site.symbol)
                    .font(.system(size: 28, weight: .semibold))
                    .frame(width: 64, height: 64)
                    .background(Color.white.opacity(0.16), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                VStack(alignment: .leading, spacing: 4) {
                    Text(site.title)
                        .font(.title2.weight(.semibold))
                    Text(site.subtitle)
                        .font(.subheadline)
                        .opacity(0.8)
                }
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
            .overlay(
                RoundedRectangle(cornerRadius: 28, style: .continuous)
                    .strokeBorder(Color.white.opacity(highlighted ? 0.5 : 0), lineWidth: 2)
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
    @State private var note: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Instagram") {
                    Toggle("Reels from people I follow", isOn: $store.prefs.followedReels)
                    Toggle("Explore grid", isOn: $store.prefs.exploreGrid)
                }

                Section("YouTube") {
                    Toggle("Shorts from my subscriptions", isOn: $store.prefs.subscriptionShorts)
                    Toggle("Mini player when I leave a video", isOn: $store.prefs.miniPlayer)
                    Toggle("Picture in Picture outside the app", isOn: $store.prefs.pip)
                }

                Section {
                    Toggle("Block ads", isOn: $store.prefs.blockAds)
                    Toggle("Edge-to-edge pages", isOn: $store.prefs.edgeToEdge)
                } header: {
                    Text("All apps")
                } footer: {
                    Text("Ad blocking uses EasyList and EasyPrivacy, the lists behind AdBlock, plus YouTube video-ad skipping. Edge-to-edge lets pages run under the status bar; turn it off to get coloured bars instead.")
                }

                Section {
                    Button {
                        Task { note = await store.refreshFilters(force: true) }
                    } label: {
                        Label("Check for filter updates", systemImage: "arrow.down.circle")
                    }
                    ForEach(Site.allCases) { site in
                        Button {
                            Task {
                                await store.copyOutline(site)
                                note = "\(site.title) page outline copied. Paste it to Claude."
                            }
                        } label: {
                            Label("Copy \(site.title) page outline", systemImage: "doc.on.clipboard")
                        }
                    }
                } header: {
                    Text("Filters")
                } footer: {
                    Text("Filters v\(store.filters.version) (\(store.filters.source)). If something isn't filtered, open that page, come back here, copy its outline and paste it to Claude."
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
