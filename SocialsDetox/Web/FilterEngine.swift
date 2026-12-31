import Foundation
import WebKit

/// Loads the filter rules (downloaded copy, or the one built into the app) and
/// turns them into user scripts. Rules are data only; the engine is detox.js.
@MainActor
final class FilterEngine {
    static let remoteURL = URL(string: "https://raw.githubusercontent.com/MrHyde10101/SocialsDetox/main/filters/filters.json")!

    private(set) var rulesJSON = "{}"
    private(set) var version = 0
    private(set) var source = "none"
    private(set) var lastCheck: Date?
    /// the last time the filters on GitHub were really seen (kept between launches)
    private(set) var lastGood: Date? = UserDefaults.standard.object(forKey: "filters.lastGood") as? Date
    let engineJS: String

    struct Redirect {
        let regex: NSRegularExpression
        let to: String
        let unlessPref: String?
        let ifPref: String?
        /// Not when the address's query matches this (e.g. Instagram's stories page, ?detox=stories).
        let exceptQuery: NSRegularExpression?
    }

    private var redirectCache: [Site: [Redirect]] = [:]

    private static var cacheURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("filters.json")
    }

    init() {
        engineJS = Bundle.main.url(forResource: "detox", withExtension: "js")
            .flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
        let bundled = Bundle.main.url(forResource: "filters", withExtension: "json").flatMap { try? Data(contentsOf: $0) }
        let cached = try? Data(contentsOf: Self.cacheURL)
        let bundledVersion = bundled.flatMap(Self.version(of:)) ?? -1
        let cachedVersion = cached.flatMap(Self.version(of:)) ?? -1
        if let cached, cachedVersion > bundledVersion {
            apply(cached, source: "downloaded")
        } else if let bundled, bundledVersion >= 0 {
            apply(bundled, source: "built-in")
        }
    }

    static func version(of data: Data) -> Int? {
        guard let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              obj["instagram"] is [String: Any], obj["youtube"] is [String: Any] else { return nil }
        return obj["version"] as? Int
    }

    private func apply(_ data: Data, source: String) {
        guard let v = Self.version(of: data), let text = String(data: data, encoding: .utf8) else { return }
        rulesJSON = text
        version = v
        self.source = source
        redirectCache = [:]
    }

    enum Check: Equatable {
        case updated
        case current
        /// why it couldn't be checked, for Settings
        case failed(String)
    }

    /// Downloads the latest rules, and installs them if they're newer. Up to 801 a download that
    /// failed looked the same as "nothing new".
    func refresh() async -> Check {
        let result = await download()
        if case .failed = result {
            lastCheck = nil     // tried again the next time the app opens, not 10 minutes later
        } else {
            let now = Date()
            lastGood = now
            UserDefaults.standard.set(now, forKey: "filters.lastGood")
        }
        return result
    }

    private func download() async -> Check {
        var request = URLRequest(url: Self.remoteURL, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 15)
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        lastCheck = Date()
        let result: (Data, URLResponse)
        do {
            result = try await URLSession.shared.data(for: request)
        } catch {
            let code = (error as? URLError)?.code
            return .failed(code == .notConnectedToInternet || code == .dataNotAllowed ? "no internet connection" : "GitHub didn't answer")
        }
        let (data, response) = result
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { return .failed("GitHub answered \(status)") }
        guard let v = Self.version(of: data) else { return .failed("the filters on GitHub can't be read") }
        guard v > version else { return .current }
        try? data.write(to: Self.cacheURL, options: .atomic)
        apply(data, source: "downloaded")
        return .updated
    }

    func userScripts(site: Site, prefsJSON: String, extraJSON: String = "{}", mini: Bool = false) -> [WKUserScript] {
        let config = "window.__detoxConfig = Object.assign({site: \"\(site.rawValue)\", rules: \(rulesJSON), prefs: \(prefsJSON), mini: \(mini)}, \(extraJSON));"
        return [WKUserScript(source: config + "\n" + engineJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)]
    }

    // MARK: Native redirects (full page loads, e.g. a Shorts link opened from elsewhere)

    private func redirects(for site: Site) -> [Redirect] {
        if let cached = redirectCache[site] { return cached }
        var out: [Redirect] = []
        if let data = rulesJSON.data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let siteObj = obj[site.rawValue] as? [String: Any],
           let items = siteObj["redirects"] as? [[String: Any]] {
            for item in items {
                guard let pattern = item["match"] as? String, let to = item["to"] as? String,
                      let regex = try? NSRegularExpression(pattern: pattern) else { continue }
                out.append(Redirect(regex: regex, to: to,
                                    unlessPref: item["unlessPref"] as? String,
                                    ifPref: item["ifPref"] as? String,
                                    exceptQuery: (item["exceptQuery"] as? String).flatMap { try? NSRegularExpression(pattern: $0) }))
            }
        }
        redirectCache[site] = out
        return out
    }

    func redirect(for url: URL, site: Site, prefs: [String: Bool]) -> URL? {
        guard let comps = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let path = comps.path.isEmpty ? "/" : comps.path
        let current = path + (comps.query.map { "?" + $0 } ?? "")
        let ns = path as NSString
        for rule in redirects(for: site) {
            if let p = rule.unlessPref, prefs[p] == true { continue }
            if let p = rule.ifPref, prefs[p] != true { continue }
            guard let match = rule.regex.firstMatch(in: path, range: NSRange(location: 0, length: ns.length)) else { continue }
            if let except = rule.exceptQuery {
                let query = comps.query.map { "?" + $0 } ?? ""
                if except.firstMatch(in: query, range: NSRange(location: 0, length: (query as NSString).length)) != nil { continue }
            }
            var to = rule.to
            if match.numberOfRanges > 1 {
                for i in stride(from: min(match.numberOfRanges - 1, 9), through: 1, by: -1) {
                    let range = match.range(at: i)
                    to = to.replacingOccurrences(of: "$\(i)", with: range.location == NSNotFound ? "" : ns.substring(with: range))
                }
            }
            if to == path || to == current { continue }
            return URL(string: to, relativeTo: url)?.absoluteURL
        }
        return nil
    }
}
