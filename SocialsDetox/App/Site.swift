import Foundation

enum Site: String, CaseIterable, Identifiable {
    case instagram
    case youtube
    case facebook

    var id: String { rawValue }

    var title: String {
        switch self {
        case .instagram: return "Instagram"
        case .youtube: return "YouTube"
        case .facebook: return "Facebook"
        }
    }

    var homeURL: URL {
        switch self {
        case .instagram: return URL(string: "https://www.instagram.com/")!
        case .youtube: return URL(string: "https://m.youtube.com/")!
        case .facebook: return URL(string: "https://m.facebook.com/")!
        }
    }

    /// The site's private messages, if the app shows them (Facebook's live in Messenger, which
    /// isn't part of the app, so it has no messages row or unread badge).
    var inboxURL: URL? {
        switch self {
        case .instagram: return URL(string: "https://www.instagram.com/direct/inbox/")
        case .youtube, .facebook: return nil
        }
    }

    /// Generic SF Symbols (no brand logos).
    var symbol: String {
        switch self {
        case .instagram: return "camera"
        case .youtube: return "play.rectangle"
        case .facebook: return "person.2"
        }
    }

    /// Which site a host belongs to, if any.
    static func owner(of host: String) -> Site? {
        let h = host.lowercased()
        if matches(h, ["instagram.com", "cdninstagram.com"]) { return .instagram }
        if matches(h, ["youtube.com", "youtu.be", "youtube-nocookie.com"]) { return .youtube }
        if matches(h, ["facebook.com", "fb.com", "fb.watch", "messenger.com"]) { return .facebook }
        return nil
    }

    /// Hosts allowed to load inside this site's web view (the site itself plus login flows and CDNs).
    func allows(host: String) -> Bool {
        let h = host.lowercased()
        if Site.owner(of: h) == self { return true }
        switch self {
        case .instagram:
            // "Continue with Facebook" sign-in runs inside Instagram's view
            return Site.matches(h, ["facebook.com", "fb.com", "facebook.net", "fbcdn.net", "meta.com"])
        case .youtube:
            if h.range(of: #"(^|\.)google\.[a-z.]+$"#, options: .regularExpression) != nil { return true }
            return Site.matches(h, ["gstatic.com", "googleusercontent.com", "ytimg.com", "googlevideo.com", "googleapis.com"])
        case .facebook:
            return Site.matches(h, ["fbcdn.net", "facebook.net", "fbsbx.com", "meta.com"])
        }
    }

    private static func matches(_ host: String, _ domains: [String]) -> Bool {
        domains.contains { host == $0 || host.hasSuffix("." + $0) }
    }
}
