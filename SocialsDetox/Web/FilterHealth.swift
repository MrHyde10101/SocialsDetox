import Foundation

/// Whether the filters are up to date and still work, for Settings (the first build after 801).
/// Only Foundation in here: CI runs it on the Mac with tests/health/main.swift before the build.

/// "just now", "5 min ago", "3 h ago", "yesterday", "12 days ago".
func timeAgo(_ date: Date, now: Date = Date()) -> String {
    let s = max(0, now.timeIntervalSince(date))
    if s < 90 { return "just now" }
    if s < 3600 { return "\(Int(s / 60)) min ago" }
    if s < 24 * 3600 { return "\(Int(s / 3600)) h ago" }
    let days = Int(s / (24 * 3600))
    return days == 1 ? "yesterday" : "\(days) days ago"
}

/// The ad list inside a build: how old it is and how many rules (ci/build_adblock.py writes it).
struct AdListInfo: Decodable, Equatable {
    var date: Date?
    var rules: Int

    private enum Key: String, CodingKey { case date, rules }

    init(date: Date?, rules: Int) {
        self.date = date
        self.rules = rules
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        rules = try c.decodeIfPresent(Int.self, forKey: .rules) ?? 0
        date = (try c.decodeIfPresent(String.self, forKey: .date)).flatMap { ISO8601DateFormatter().date(from: $0) }
    }
}

/// What the pages said about their main filters (the "health" checks in the filters), kept over days.
/// One page that shows nothing proves little: a note only comes after several, hours apart.
struct HealthBook: Codable, Equatable {
    struct Entry: Codable, Equatable {
        var name: String
        /// when it last found what it looks for
        var ok: Date?
        /// pages where it found nothing since then
        var misses: [Date] = []
        /// pages where what it hides was showing
        var leaks: [Date] = []
    }

    struct Warning: Identifiable, Equatable {
        let id: String
        let site: String
        let name: String
        let leak: Bool
    }

    static let apart: TimeInterval = 3600             // two within an hour count as one
    static let missesNeeded = 3
    static let leaksNeeded = 2
    static let missKept: TimeInterval = 30 * 24 * 3600
    static let leakKept: TimeInterval = 7 * 24 * 3600

    /// by "site.check"
    private(set) var entries: [String: Entry] = [:]
    /// the filters all this is about: new ones start the counting again
    private(set) var version = 0

    init() {}

    mutating func report(site: String, id: String, name: String, state: String, version: Int, now: Date = Date()) {
        if version != self.version {
            self.version = version
            for key in Array(entries.keys) {
                entries[key]?.misses = []
                entries[key]?.leaks = []
            }
        }
        let key = site + "." + id
        var entry = entries[key] ?? Entry(name: name)
        entry.name = name
        switch state {
        case "ok":
            entry.ok = now
            entry.misses = []
        case "miss":
            entry.misses = Self.adding(now, to: entry.misses, keeping: Self.missKept)
        case "leak":
            entry.ok = now          // it does find them
            entry.misses = []
            entry.leaks = Self.adding(now, to: entry.leaks, keeping: Self.leakKept)
        default:
            return
        }
        entries[key] = entry
    }

    private static func adding(_ now: Date, to dates: [Date], keeping: TimeInterval) -> [Date] {
        var out = dates.filter { now.timeIntervalSince($0) < keeping && $0 <= now }
        if let last = out.last, now.timeIntervalSince(last) < apart { return out }
        out.append(now)
        return Array(out.suffix(10))
    }

    /// Filters that seem to have stopped working. One that never found anything on this phone isn't
    /// here (the check itself may be wrong): the diagnostics have it.
    func warnings(version: Int, now: Date = Date()) -> [Warning] {
        guard version == self.version else { return [] }    // newer filters, not tried yet
        return entries.keys.sorted().compactMap { key in
            guard let entry = entries[key] else { return nil }
            let site = String(key.prefix { $0 != "." })
            let leaks = entry.leaks.filter { now.timeIntervalSince($0) < Self.leakKept }.count
            let misses = entry.misses.filter { now.timeIntervalSince($0) < Self.missKept }.count
            if leaks >= Self.leaksNeeded { return Warning(id: key, site: site, name: entry.name, leak: true) }
            if entry.ok != nil, misses >= Self.missesNeeded { return Warning(id: key, site: site, name: entry.name, leak: false) }
            return nil
        }
    }

    func lines(now: Date = Date()) -> [String] {
        entries.keys.sorted().compactMap { key in
            guard let entry = entries[key] else { return nil }
            return "  \(key) (\(entry.name)): found \(entry.ok.map { timeAgo($0, now: now) } ?? "never")" +
                ", nothing found since \(entry.misses.count)x, shown \(entry.leaks.count)x"
        }
    }

    // MARK: - Kept on the phone

    private static let key = "filters.health"

    static func load(_ defaults: UserDefaults = .standard) -> HealthBook {
        guard let data = defaults.data(forKey: key),
              let book = try? JSONDecoder().decode(HealthBook.self, from: data) else { return HealthBook() }
        return book
    }

    func save(_ defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }
}
