import Foundation

/// User-adjustable switches. Passed to the filter engine as JSON.
struct Prefs: Codable, Equatable {
    /// Keep reels from accounts you follow in the Instagram home feed.
    var followedReels = true
    /// Show Instagram's Explore grid (strangers' posts). Search works either way.
    var exploreGrid = false
    /// Instagram's home opens its own Following feed instead of the normal home (which has the
    /// stories row): only accounts you follow, newest first. Off by default (Yali, Dec 8: home
    /// with stories). A new name, so the old "on" setting from builds 141–191 doesn't carry over.
    var followingOnly = false
    /// Keep the Shorts shelf on YouTube's Subscriptions feed and channel pages.
    var subscriptionShorts = true
    /// Block ads (EasyList/EasyPrivacy, YouTube video ads, Sponsored posts).
    var blockAds = true
    /// Keep a playing YouTube video's sound going when you leave the app (no Picture in Picture
    /// since build 231; the old name keeps the stored choice).
    var pip = true
    /// Shrink YouTube videos into the floating in-app mini player. Always on since build 331 (Yali
    /// removed the setting); still sent to the page script, and an old stored "off" is ignored.
    let miniPlayer = true
    /// Let pages run up under the status bar (with the system blur) instead of a coloured strip.
    var edgeToEdge = true
    /// Instagram's home feed: only posts from the last this many days (0 = any time). Yali, Dec 9:
    /// the feed never ended once suggestions were gone ("only showcase stuff from the last week").
    var feedDays = 7
    /// Instagram's home feed: at most this many posts (0 = no limit), then "You're all caught up".
    var feedMax = 0

    init() {}

    // Missing keys (from older versions) fall back to defaults instead of resetting everything.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = Prefs()
        followedReels = try c.decodeIfPresent(Bool.self, forKey: .followedReels) ?? d.followedReels
        exploreGrid = try c.decodeIfPresent(Bool.self, forKey: .exploreGrid) ?? d.exploreGrid
        followingOnly = try c.decodeIfPresent(Bool.self, forKey: .followingOnly) ?? d.followingOnly
        subscriptionShorts = try c.decodeIfPresent(Bool.self, forKey: .subscriptionShorts) ?? d.subscriptionShorts
        blockAds = try c.decodeIfPresent(Bool.self, forKey: .blockAds) ?? d.blockAds
        pip = try c.decodeIfPresent(Bool.self, forKey: .pip) ?? d.pip
        edgeToEdge = try c.decodeIfPresent(Bool.self, forKey: .edgeToEdge) ?? d.edgeToEdge
        feedDays = try c.decodeIfPresent(Int.self, forKey: .feedDays) ?? d.feedDays
        feedMax = try c.decodeIfPresent(Int.self, forKey: .feedMax) ?? d.feedMax
    }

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
        ["followedReels": followedReels, "exploreGrid": exploreGrid, "followingOnly": followingOnly,
         "subscriptionShorts": subscriptionShorts,
         "blockAds": blockAds, "pip": pip, "miniPlayer": miniPlayer, "edgeToEdge": edgeToEdge]
    }
}
