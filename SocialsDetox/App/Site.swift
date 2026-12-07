import Foundation

enum Site: String, CaseIterable, Identifiable {
    case instagram
    case youtube

    var id: String { rawValue }

    var title: String {
        switch self {
        case .instagram: return "Instagram"
        case .youtube: return "YouTube"
        }
    }

    var homeURL: URL {
        switch self {
        case .instagram: return URL(string: "https://www.instagram.com/")!
        case .youtube: return URL(string: "https://m.youtube.com/")!
        }
    }

    /// Generic SF Symbol shown on the switch button (no brand logos).
    var symbol: String {
        switch self {
        case .instagram: return "camera"
        case .youtube: return "play.rectangle"
        }
    }

    var other: Site { self == .instagram ? .youtube : .instagram }

    /// Which site a host belongs to, if any.
    static func owner(of host: String) -> Site? {
        let h = host.lowercased()
        if matches(h, ["instagram.com", "cdninstagram.com"]) { return .instagram }
        if matches(h, ["youtube.com", "youtu.be", "youtube-nocookie.com"]) { return .youtube }
        return nil
    }

    /// Hosts allowed to load inside this site's web view (the site itself plus login flows).
    func allows(host: String) -> Bool {
        let h = host.lowercased()
        if Site.owner(of: h) == self { return true }
        switch self {
        case .instagram:
            return Site.matches(h, ["facebook.com", "fb.com", "facebook.net", "fbcdn.net", "meta.com"])
        case .youtube:
            if h.range(of: #"(^|\.)google\.[a-z.]+$"#, options: .regularExpression) != nil { return true }
            return Site.matches(h, ["gstatic.com", "googleusercontent.com", "ytimg.com", "googlevideo.com", "googleapis.com"])
        }
    }

    private static func matches(_ host: String, _ domains: [String]) -> Bool {
        domains.contains { host == $0 || host.hasSuffix("." + $0) }
    }
}
