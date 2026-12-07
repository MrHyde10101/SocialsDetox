import Foundation

/// User-adjustable filter switches. Passed to the filter engine as JSON.
struct Prefs: Codable, Equatable {
    /// Keep reels from accounts you follow in the Instagram home feed.
    var followedReels = true
    /// Show Instagram's Explore grid (strangers' posts). Search works either way.
    var exploreGrid = false
    /// Keep the Shorts shelf on YouTube's Subscriptions feed and channel pages.
    var subscriptionShorts = true

    private static let key = "prefs.v1"

    static func load() -> Prefs {
        guard let data = UserDefaults.standard.data(forKey: key),
              let prefs = try? JSONDecoder().decode(Prefs.self, from: data) else { return Prefs() }
        return prefs
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(data, forKey: Prefs.key)
        }
    }

    var json: String {
        (try? JSONEncoder().encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    var dict: [String: Bool] {
        ["followedReels": followedReels, "exploreGrid": exploreGrid, "subscriptionShorts": subscriptionShorts]
    }
}
